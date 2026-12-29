"""U03: fetch one ATS board and upsert its jobs without closing anything."""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import random
import time
import uuid
from concurrent.futures import ThreadPoolExecutor, wait
from datetime import datetime, timedelta, timezone
from typing import Any

from redis import Redis
from redis.exceptions import LockError
from sqlalchemy import case, or_, select, text, update

from app.connectors import NotModified, get_connector, reset_conditional_get, set_conditional_get
from app.config import get_settings
from app.database import SessionLocal
from app.models import AtsBoard, BoardPollRun, Company, Job, JobStatus
from app.services import record_job_lifecycle, refresh_feed_revision, upsert_job


VENDOR_BASE = {
    "greenhouse": "https://boards.greenhouse.io/{token}",
    "lever": "https://jobs.lever.co/{token}",
    "ashby": "https://jobs.ashbyhq.com/{token}",
    "teamtailor": "https://{token}.teamtailor.com/jobs",
    "recruitee": "https://{token}.recruitee.com/",
    "breezy": "https://{token}.breezy.hr/",
    "personio": "https://{token}.jobs.personio.de/",
    "workable": "https://apply.workable.com/{token}/",
    "pinpoint": "https://{token}.pinpointhq.com/",
    "rippling": "https://ats.rippling.com/{token}/jobs",
    "herp": "https://herp.careers/v1/{token}",
    "smartrecruiters": "https://jobs.smartrecruiters.com/{token}",
}

# X2-3 (E5): per-adapter instant kill-switch (comma-separated vendor names, e.g. "breezy").
BULK_DISABLED_VENDORS = frozenset(
    v.strip().lower() for v in os.getenv("BULK_DISABLED_VENDORS", "").split(",") if v.strip()
)

BULK_BOARDS_ENABLED = os.getenv("BULK_BOARDS_ENABLED", "false").lower() in {"1", "true", "yes", "on"}
BULK_BOARD_WRITE = os.getenv("BULK_BOARD_WRITE", "false").lower() in {"1", "true", "yes", "on"}

# Skipping the per-job upsert loop when a board's snapshot is byte-identical to
# the previous one. That loop re-derives every structured field with regexes and
# issues ~3 SELECTs per job, which costs 80-120 s on a 4 500-posting board even
# when nothing changed. A whole-snapshot signature costs ~30 ms instead.
# `BULK_SKIP_UNCHANGED=false` disables it without a code change.
BULK_SKIP_UNCHANGED = os.getenv("BULK_SKIP_UNCHANGED", "true").lower() in {"1", "true", "yes", "on"}

# Bumped whenever the extraction logic changes, so stale signatures are ignored
# and every board gets one full refresh after a deploy.
SIGNATURE_VERSION = "v2"

# U8-8: Safe auto-closing for bulk ATS postings that disappear from official
# boards. Protected by short-snapshot guard (<50% drop skips missing updates),
# consecutive missing streak threshold, and minimum unseen age window so brief
# ATS hiccups never false-close active postings.
# Kill-switch: BULK_CLOSE_MISSING_ENABLED=false disables auto-closing immediately.
BULK_CLOSE_MISSING_ENABLED = os.getenv("BULK_CLOSE_MISSING_ENABLED", "true").lower() in {"1", "true", "yes", "on"}
BULK_CLOSE_MISSING_STREAK = max(2, int(os.getenv("BULK_CLOSE_MISSING_STREAK", "") or 3))
BULK_CLOSE_MIN_AGE_HOURS = max(1, int(os.getenv("BULK_CLOSE_MIN_AGE_HOURS", "") or 12))

# Bound on how long a signature may be trusted. Guarantees a full refresh even
# when content is unchanged, which keeps last_seen_at fresh (the coverage
# dashboard flags jobs unseen for >24 h) and catches payload-only changes.
SIGNATURE_MAX_AGE = timedelta(hours=12)

# Greenhouse is the only vendor here that ships the job body separately: without
# ``?content=true`` its listing payload has titles and locations but no
# description. The bulk lane polls every vendor list-only, which on 2026-12-14
# left 211 207 ``ats_greenhouse`` rows with an empty JD (26% of the catalogue,
# and every AI-matching input built from them). Measured the same day:
# content=true costs 4.7-18.2 KB per job, so a 5 000-posting board is 24-53 MB
# and 1-13 s. To keep 12 concurrent polls from fitting several of those in RAM
# at once on a 4-core host, the body is requested only for boards at or under
# this size; bigger boards are hydrated by the sequential backfill script.
BULK_GREENHOUSE_CONTENT_MAX_JOBS = int(os.getenv("BULK_GREENHOUSE_CONTENT_MAX_JOBS", "") or 2500)

# X1-2 (O2): change-rate adaptive scheduling. Quiet boards that return repeated
# 304/unchanged snapshots stretch their poll interval progressively (bounded by
# tier caps and BULK_ADAPTIVE_MAX_INTERVAL_SECONDS), while any real job change
# immediately resets the board back to its base tier interval (1.0x).
# Kill-switch: BULK_ADAPTIVE_SCHEDULE=false restores fixed tier intervals.
BULK_ADAPTIVE_SCHEDULE = os.getenv("BULK_ADAPTIVE_SCHEDULE", "true").lower() in {"1", "true", "yes", "on"}
BULK_ADAPTIVE_MAX_INTERVAL_SECONDS = int(os.getenv("BULK_ADAPTIVE_MAX_INTERVAL_SECONDS", "") or 7200)
UNCHANGED_STREAK_TTL_SECONDS = 7 * 24 * 3600

# X1-2 (O3): Greenhouse big-board delta fetch. Instead of downloading 10-42 MB
# `?content=true` payloads for boards >= BULK_GH_DELTA_MIN_JOBS, fetch the tiny
# lightweight listing (saving 92-95% bandwidth), diff against ExistingJobIndex,
# and hydrate individual job details ONLY for new, updated, or body-missing IDs.
# Kill-switch: BULK_GH_DELTA_ENABLED=false restores the legacy listing mode.
BULK_GH_DELTA_ENABLED = os.getenv("BULK_GH_DELTA_ENABLED", "true").lower() in {"1", "true", "yes", "on"}
BULK_GH_DELTA_MIN_JOBS = int(os.getenv("BULK_GH_DELTA_MIN_JOBS", "") or 500)
BULK_GH_DELTA_MAX_DETAILS = int(os.getenv("BULK_GH_DELTA_MAX_DETAILS", "") or 60)
BULK_GH_DELTA_CONCURRENCY = int(os.getenv("BULK_GH_DELTA_CONCURRENCY", "") or 6)

# X2-3 (E5) & U8-2: list-only bulk vendors whose bodies are hydrated incrementally
# via per-posting official detail APIs/JSON-LD (bounded per tick).
BULK_BREEZY_DELTA_ENABLED = os.getenv("BULK_BREEZY_DELTA_ENABLED", "true").lower() in {"1", "true", "yes", "on"}
BULK_BREEZY_DELTA_MAX_DETAILS = int(os.getenv("BULK_BREEZY_DELTA_MAX_DETAILS", "") or 25)
BULK_BREEZY_DELTA_CONCURRENCY = int(os.getenv("BULK_BREEZY_DELTA_CONCURRENCY", "") or 4)

BULK_RIPPLING_DELTA_ENABLED = os.getenv("BULK_RIPPLING_DELTA_ENABLED", "true").lower() in {"1", "true", "yes", "on"}
BULK_RIPPLING_DELTA_MAX_DETAILS = int(os.getenv("BULK_RIPPLING_DELTA_MAX_DETAILS", "") or 30)
BULK_RIPPLING_DELTA_CONCURRENCY = int(os.getenv("BULK_RIPPLING_DELTA_CONCURRENCY", "") or 5)

BULK_HERP_DELTA_ENABLED = os.getenv("BULK_HERP_DELTA_ENABLED", "true").lower() in {"1", "true", "yes", "on"}
BULK_HERP_DELTA_MAX_DETAILS = int(os.getenv("BULK_HERP_DELTA_MAX_DETAILS", "") or 25)
BULK_HERP_DELTA_CONCURRENCY = int(os.getenv("BULK_HERP_DELTA_CONCURRENCY", "") or 4)

BULK_SR_DELTA_ENABLED = os.getenv("BULK_SR_DELTA_ENABLED", "true").lower() in {"1", "true", "yes", "on"}
BULK_SR_DELTA_MAX_DETAILS = int(os.getenv("BULK_SR_DELTA_MAX_DETAILS", "") or 35)
BULK_SR_DELTA_CONCURRENCY = int(os.getenv("BULK_SR_DELTA_CONCURRENCY", "") or 5)

# X1-1 (O1): per-vendor aggregate rate-limit protection across N concurrent shards.
# Empirically measured 2026-12-21 on 47.83.172.45: Greenhouse enforces ~500 req/min
# per IP (429 tripped at req #498 in 26.8s); Ashby (329/min) and Lever (207/min)
# had 0x429. Multiplying these aggregate intervals by shard_count caps Greenhouse
# to <=8 req/s (<=384/min across 3 shards) while unlocking >=800-1,100 boards/min
# across all vendors with 429 = 0.
VENDOR_AGGREGATE_SPACING = {
    "greenhouse": float(os.getenv("BULK_GH_AGGREGATE_SPACING", "") or 0.125),
    "ashby": float(os.getenv("BULK_ASHBY_AGGREGATE_SPACING", "") or 0.10),
    "lever": float(os.getenv("BULK_LEVER_AGGREGATE_SPACING", "") or 0.20),
    "teamtailor": float(os.getenv("BULK_TEAMTAILOR_AGGREGATE_SPACING", "") or 0.15),
    "recruitee": float(os.getenv("BULK_RECRUITEE_AGGREGATE_SPACING", "") or 0.50),
    "breezy": float(os.getenv("BULK_BREEZY_AGGREGATE_SPACING", "") or 0.25),
    "personio": float(os.getenv("BULK_PERSONIO_AGGREGATE_SPACING", "") or 0.25),
    "workable": float(os.getenv("BULK_WORKABLE_AGGREGATE_SPACING", "") or 2.50),
    "pinpoint": float(os.getenv("BULK_PINPOINT_AGGREGATE_SPACING", "") or 0.25),
    "rippling": float(os.getenv("BULK_RIPPLING_AGGREGATE_SPACING", "") or 0.25),
    "herp": float(os.getenv("BULK_HERP_AGGREGATE_SPACING", "") or 0.35),
    "smartrecruiters": float(os.getenv("BULK_SR_AGGREGATE_SPACING", "") or 0.25),
}


def vendor_start_spacing(vendor: str, shard_count: int = 1) -> float:
    """Return per-shard start spacing (seconds) for a vendor (X1-1 O1)."""
    n = max(1, int(shard_count or 1))
    if n <= 1:
        return VENDOR_SPACING.get(vendor, 0.5)
    agg = VENDOR_AGGREGATE_SPACING.get(vendor)
    if agg is not None:
        return agg * n
    return VENDOR_SPACING.get(vendor, 0.5) * 1.25


def _adaptive_interval_multiplier(
    tier: str | None,
    unchanged_streak: int,
    *,
    enabled: bool | None = None,
) -> float:
    """Return interval stretch multiplier for quiet boards (X1-2 O2)."""
    if enabled is None:
        enabled = BULK_ADAPTIVE_SCHEDULE
    if not enabled or unchanged_streak < 4:
        return 1.0
    t = str(tier or "C").upper()
    if t == "S":
        if unchanged_streak >= 16:
            return 1.25
        if unchanged_streak >= 8:
            return 1.15
        return 1.0
    if t == "A":
        if unchanged_streak >= 16:
            return 1.5
        if unchanged_streak >= 8:
            return 1.3
        return 1.15
    if t == "B":
        if unchanged_streak >= 16:
            return 2.0
        if unchanged_streak >= 8:
            return 1.6
        return 1.25
    # Tier C (or unknown)
    if unchanged_streak >= 16:
        return 2.5
    if unchanged_streak >= 8:
        return 2.0
    return 1.5


def _update_unchanged_streak(board_id: Any, has_changes: bool) -> int:
    """Update per-board consecutive unchanged poll streak in Redis (safe on Redis miss)."""
    key = f"bulk:unchanged:{board_id}"
    try:
        r = _etag_redis()
        if has_changes:
            r.delete(key)
            return 0
        streak = int(r.incr(key))
        if streak == 1:
            r.expire(key, UNCHANGED_STREAK_TTL_SECONDS)
        return streak
    except Exception:  # noqa: BLE001 - cache trouble must never fail a poll
        return 0


def _use_gh_delta(
    board: Any,
    explicit_fetch_content: bool,
    *,
    enabled: bool | None = None,
    min_jobs: int | None = None,
) -> bool:
    """Whether a Greenhouse board should use lightweight-list + per-job delta hydration."""
    if enabled is None:
        enabled = BULK_GH_DELTA_ENABLED
    if min_jobs is None:
        min_jobs = BULK_GH_DELTA_MIN_JOBS
    if not enabled or explicit_fetch_content:
        return False
    if getattr(board, "vendor", None) != "greenhouse":
        return False
    count = getattr(board, "posting_count", None)
    return count is not None and int(count) >= max(1, int(min_jobs))


_DELTA_TIMESTAMP_KEYS = (
    "updated_at",
    "published_date",
    "publishedAt",
    "published_at",
    "date_posted",
    "createdAt",
    "releasedDate",
)


def _needs_gh_detail(raw: Any, existing: Any) -> bool:
    """Return True if a delta-mode listing item requires detail hydration/upsert."""
    if existing is None:
        return True
    existing_desc = getattr(existing, "description", None)
    if not (isinstance(existing_desc, str) and existing_desc.strip()):
        return True
    if bool(getattr(existing, "is_list_only", False)):
        return True
    raw_payload = getattr(raw, "payload", None) or {}
    existing_payload = getattr(existing, "raw_payload", None) or {}
    for ts_key in _DELTA_TIMESTAMP_KEYS:
        raw_ts = raw_payload.get(ts_key)
        existing_ts = existing_payload.get(ts_key)
        if raw_ts and raw_ts != existing_ts:
            return True
    if getattr(raw, "title", None) and getattr(existing, "title", None) != getattr(raw, "title", None):
        return True
    raw_loc = getattr(raw, "location", None)
    if raw_loc and getattr(existing, "location", None) != raw_loc:
        return True
    return False


def _should_close_missing_bulk_job(
    job: Any,
    now: datetime,
    *,
    enabled: bool | None = None,
    min_streak: int | None = None,
    min_age_hours: int | None = None,
) -> bool:
    """Return True when a missing bulk-board OPEN posting is safe to auto-close (U8-8)."""
    if enabled is None:
        enabled = BULK_CLOSE_MISSING_ENABLED
    if not enabled:
        return False
    status = getattr(job, "status", None)
    if status != JobStatus.OPEN and str(status).upper() != "OPEN":
        return False
    streak_req = max(2, int(min_streak if min_streak is not None else BULK_CLOSE_MISSING_STREAK))
    if int(getattr(job, "missing_streak", 0) or 0) < streak_req:
        return False
    age_hours = max(1, int(min_age_hours if min_age_hours is not None else BULK_CLOSE_MIN_AGE_HOURS))
    last_seen = getattr(job, "last_seen_at", None)
    if last_seen is not None:
        if last_seen.tzinfo is None:
            last_seen = last_seen.replace(tzinfo=timezone.utc)
        if (now - last_seen) < timedelta(hours=age_hours):
            return False
    return True


def shard_lock_key(shard: int | None, shard_count: int = 1) -> str:
    """Return independent Redis scheduler lock key per shard (X1-1 O1)."""
    if shard is not None and int(shard_count or 1) > 1:
        return f"bulk:scheduler:{int(shard) % int(shard_count)}"
    return "bulk:scheduler"


def _snapshot_signature(jobs: list[Any]) -> str:
    """Cheap content fingerprint of one board snapshot.

    Covers every input `upsert_job` derives output rows from: identity, title,
    url, location, department, description and the vendor payload (structured
    fields are extracted from the payload, not only from the description). If
    the payload carries a volatile field the signature simply never matches,
    which degrades to today's behaviour instead of skipping a real change.
    """
    parts = []
    for job in jobs:
        try:
            payload = json.dumps(getattr(job, "payload", None) or {}, sort_keys=True, default=str)
        except (TypeError, ValueError):
            payload = ""
        parts.append("\x1f".join((
            str(getattr(job, "external_job_id", "") or ""),
            str(getattr(job, "title", "") or ""),
            str(getattr(job, "url", "") or ""),
            str(getattr(job, "location", "") or ""),
            str(getattr(job, "department", "") or ""),
            str(getattr(job, "description", "") or ""),
            payload,
        )))
    # Board ordering is not guaranteed stable; sort so a reshuffle alone cannot
    # invalidate the signature.
    parts.sort()
    body = SIGNATURE_VERSION + "\x1e" + "\x1e".join(parts)
    return hashlib.sha1(body.encode("utf-8", "replace")).hexdigest()


def _board_source(board: AtsBoard, fetch_content: bool = True) -> tuple[str, dict[str, Any]]:
    base = VENDOR_BASE.get(board.vendor)
    if not base:
        raise ValueError(f"unsupported vendor {board.vendor}")
    source_url = base.format(token=board.token)
    if board.vendor == "greenhouse":
        config = {"board_token": board.token, "fetch_content": fetch_content}
    elif board.vendor == "lever":
        config = {"site": board.token}
    elif board.vendor == "smartrecruiters":
        config = {"company_identifier": board.token}
    elif board.vendor in {"teamtailor", "recruitee", "breezy", "personio", "workable", "pinpoint", "rippling", "herp"}:
        config = {"slug": board.token}
    else:
        config = {"board_name": board.token}
    return source_url, config


def _use_breezy_delta(board: Any, *, enabled: bool | None = None) -> bool:
    if enabled is None:
        enabled = BULK_BREEZY_DELTA_ENABLED
    return bool(enabled) and getattr(board, "vendor", None) == "breezy"


def _detail_delta_params(board: Any) -> tuple[bool, int, int, str]:
    """Return (enabled, max_details, concurrency, etag_mode) for list-only bulk vendors."""
    vendor = getattr(board, "vendor", None)
    if vendor == "breezy" and BULK_BREEZY_DELTA_ENABLED:
        return True, max(1, BULK_BREEZY_DELTA_MAX_DETAILS), max(1, BULK_BREEZY_DELTA_CONCURRENCY), "breezy_delta"
    if vendor == "rippling" and BULK_RIPPLING_DELTA_ENABLED:
        return True, max(1, BULK_RIPPLING_DELTA_MAX_DETAILS), max(1, BULK_RIPPLING_DELTA_CONCURRENCY), "rippling_delta"
    if vendor == "herp" and BULK_HERP_DELTA_ENABLED:
        return True, max(1, BULK_HERP_DELTA_MAX_DETAILS), max(1, BULK_HERP_DELTA_CONCURRENCY), "herp_delta"
    if vendor == "smartrecruiters" and BULK_SR_DELTA_ENABLED:
        return True, max(1, BULK_SR_DELTA_MAX_DETAILS), max(1, BULK_SR_DELTA_CONCURRENCY), "sr_delta"
    return False, 0, 1, ""


def _wants_content(board: AtsBoard) -> bool:
    """Whether this board's listing request has to carry the job body.

    Only Greenhouse needs it (see ``BULK_GREENHOUSE_CONTENT_MAX_JOBS``).
    Lever/Ashby already return their bodies in the list payload.
    """

    if board.vendor != "greenhouse":
        return False
    limit = BULK_GREENHOUSE_CONTENT_MAX_JOBS
    if limit <= 0:
        return True
    count = board.posting_count
    return count is None or count <= limit


def _error_status(exc: Exception) -> int | None:
    response = getattr(exc, "response", None)
    return getattr(response, "status_code", None)


def poll_ats_board(board_id: str, fetch_content: bool = True) -> dict[str, Any]:
    board_uuid = uuid.UUID(str(board_id))
    started = time.monotonic()
    now = datetime.now(timezone.utc)

    with SessionLocal() as session:
        board = session.get(AtsBoard, board_uuid)
        if not board:
            return {"status": "not_found", "board_id": str(board_id)}
        run = BoardPollRun(
            id=uuid.uuid4(),
            board_id=board.id,
            started_at=now,
            status="running",
        )
        session.add(run)
        session.commit()
        run_id = run.id

    skip_upsert = False
    use_gh_delta = False
    delta_fetched = 0
    delta_remaining = 0
    unchanged_streak = 0
    adaptive_mult = 1.0
    try:
        with SessionLocal() as session:
            board = session.get(AtsBoard, board_uuid)
            if not board:
                raise ValueError("board disappeared")
            if not board.company_id:
                raise ValueError("board has no company_id")
            company = session.get(Company, board.company_id)
            if not company:
                raise ValueError("board company missing")
            # X1-2 (O3) & U8-2: big Greenhouse boards and list-only vendors
            # (Breezy, Rippling, HERP, SmartRecruiters) fetch lightweight list first
            # and hydrate only new/updated/missing-body postings via official detail APIs.
            use_gh_delta = _use_gh_delta(board, fetch_content)
            use_vendor_delta, vendor_delta_max, vendor_delta_conc, vendor_etag_mode = _detail_delta_params(board)
            if use_gh_delta:
                effective_fetch_content = False
                etag_mode = "delta"
            elif use_vendor_delta:
                effective_fetch_content = False
                etag_mode = vendor_etag_mode
            else:
                # The bulk lane calls this with fetch_content=False for every vendor,
                # but a list-only Greenhouse poll cannot produce a description at all.
                effective_fetch_content = fetch_content or _wants_content(board)
                etag_mode = "1" if effective_fetch_content else "0"
            source_url, config = _board_source(board, effective_fetch_content)
            connector = get_connector(board.vendor)
            # Revalidate instead of re-downloading when the vendor supports it.
            # Keyed by board and by listing/content/delta mode, because the URL differs.
            etag_key = f"bulk:etag:{board.id}:{etag_mode}"
            # The state is always armed so the bulk path can use a longer HTTP
            # timeout than the interactive 30 s: a few boards legitimately need it
            # (greenhouse/spacex returns 3 MB in 28 s), and timing them out on every
            # poll left them permanently stale.
            conditional: dict[str, Any] = {"timeout": BULK_HTTP_TIMEOUT}
            if board.vendor in ETAG_VENDORS:
                try:
                    _r = _etag_redis()
                    cached = _r.get(etag_key)
                    if isinstance(cached, bytes):
                        cached = cached.decode("utf-8", "replace")
                    polls = _r.incr(f"bulk:etagpoll:{board.id}:{etag_mode}")
                    if polls == 1:
                        _r.expire(f"bulk:etagpoll:{board.id}:{etag_mode}",
                                  ETAG_TTL_SECONDS)
                    if ETAG_FORCE_FULL_EVERY > 0 and polls % ETAG_FORCE_FULL_EVERY == 0:
                        cached = None  # forced revalidation with the full body
                    conditional.update({"if_none_match": cached or None, "etag": None,
                                        "not_modified": False})
                except Exception:  # noqa: BLE001 - cache trouble must not fail a poll
                    conditional.update({"if_none_match": None, "etag": None,
                                        "not_modified": False})
            conditional_token = set_conditional_get(conditional) if conditional else None
            try:
                raw_jobs = asyncio.run(connector.fetch(source_url, config))
            except NotModified:
                raw_jobs = []
            finally:
                if conditional_token is not None:
                    reset_conditional_get(conditional_token)
            not_modified = bool(conditional.get("not_modified"))
            snapshot_id = f"{board.vendor}:{board.token}:{now.strftime('%Y-%m-%dT%H:%M:%SZ')}"
            new_count = 0
            changed_count = 0
            missing_count = 0
            closed_count = 0

            # Skip the whole per-job pipeline when this snapshot is identical to
            # the last one we fully processed. Everything the pipeline writes is
            # derived from (external_job_id, title, url, location, department,
            # description), so an equal signature means an equal result.
            signature = _snapshot_signature(raw_jobs)
            skip_upsert = False
            if BULK_SKIP_UNCHANGED and raw_jobs and BULK_BOARD_WRITE:
                try:
                    prior = session.execute(
                        text(
                            "select payload_signature, payload_signature_at"
                            " from ats_boards where id = :board_id"
                        ),
                        {"board_id": board_uuid},
                    ).first()
                except Exception:  # noqa: BLE001 - never let bookkeeping break a poll
                    prior = None
                if (
                    prior is not None
                    and prior[0] == signature
                    and prior[1] is not None
                    and (now - prior[1]) < SIGNATURE_MAX_AGE
                ):
                    skip_upsert = True

            known: ExistingJobIndex | None = None
            jobs_to_write: list[Any] = []
            if not (skip_upsert or not_modified) and BULK_BOARD_WRITE and raw_jobs:
                known = ExistingJobIndex(session, f"{board.vendor}:{board.token}")
                if use_gh_delta and hasattr(connector, "fetch_job_details"):
                    delta_candidates: list[Any] = []
                    for raw in raw_jobs:
                        ext_id = str(raw.external_job_id) if raw.external_job_id else None
                        existing_item = known.find(None, ext_id, company.id) if ext_id else None
                        if _needs_gh_detail(raw, existing_item):
                            delta_candidates.append(raw)
                    max_details = max(1, BULK_GH_DELTA_MAX_DETAILS)
                    delta_batch = delta_candidates[:max_details]
                    delta_remaining = max(0, len(delta_candidates) - len(delta_batch))
                    if delta_batch:
                        batch_ids = [str(r.external_job_id) for r in delta_batch if r.external_job_id]
                        hydrated = asyncio.run(
                            connector.fetch_job_details(
                                board.token,
                                source_url,
                                batch_ids,
                                concurrency=BULK_GH_DELTA_CONCURRENCY,
                            )
                        )
                        delta_fetched = len(hydrated)
                        for raw in delta_batch:
                            ext_id = str(raw.external_job_id) if raw.external_job_id else None
                            detail_raw = hydrated.get(ext_id) if ext_id else None
                            if detail_raw is not None:
                                jobs_to_write.append(detail_raw)
                            else:
                                # Fallback if single-job detail transiently failed:
                                # never clobber an existing job's description with None.
                                existing_item = known.find(None, ext_id, company.id) if ext_id else None
                                if existing_item is None or not (existing_item.description and existing_item.description.strip()):
                                    jobs_to_write.append(raw)
                elif use_vendor_delta and hasattr(connector, "fetch_job_details"):
                    delta_candidates = []
                    for raw in raw_jobs:
                        ext_id = str(raw.external_job_id) if raw.external_job_id else None
                        existing_item = known.find(None, ext_id, company.id) if ext_id else None
                        if _needs_gh_detail(raw, existing_item):
                            delta_candidates.append(raw)
                    max_details = max(1, vendor_delta_max)
                    delta_batch = delta_candidates[:max_details]
                    delta_remaining = max(0, len(delta_candidates) - len(delta_batch))
                    if delta_batch:
                        hydrated = asyncio.run(
                            connector.fetch_job_details(
                                delta_batch,
                                concurrency=vendor_delta_conc,
                            )
                        )
                        delta_fetched = len(hydrated)
                        for raw in delta_batch:
                            ext_id = str(raw.external_job_id) if raw.external_job_id else None
                            detail_raw = hydrated.get(ext_id) if ext_id else None
                            if detail_raw is not None:
                                jobs_to_write.append(detail_raw)
                            else:
                                existing_item = known.find(None, ext_id, company.id) if ext_id else None
                                if existing_item is None or not (existing_item.description and existing_item.description.strip()):
                                    jobs_to_write.append(raw)
                else:
                    jobs_to_write = list(raw_jobs)

            for raw in jobs_to_write:
                existing = known.find(None, str(raw.external_job_id) if raw.external_job_id else None,
                                      company.id) if (known and raw.external_job_id) else None
                if existing is None and raw.external_job_id:
                    existing = session.scalar(
                        select(Job).where(
                            Job.company_id == company.id,
                            Job.external_job_id == str(raw.external_job_id),
                        )
                    )
                before = (
                    existing.title,
                    existing.description,
                    existing.source_url,
                    existing.location,
                    existing.department,
                ) if existing else None
                before_last_seen = existing.last_seen_at if existing else None
                before_updated = existing.updated_at if existing else None
                before_date_posted = existing.date_posted if existing else None
                before_feed_updated = existing.feed_updated_at if existing else None
                job, created = upsert_job(
                    session,
                    company,
                    raw,
                    source_type=f"ats_{board.vendor}",
                    known=known,
                )
                if not job:
                    continue
                job.source_key = f"{board.vendor}:{board.token}"
                job.last_snapshot_id = snapshot_id
                job.source_tier = board.tier
                # A list-only poll means "this batch carried no body". Once the
                # request does carry one (or delta hydrated it), the row is no
                # longer a shell, so the flag is recomputed rather than sticky.
                has_body = bool(raw.description and raw.description.strip())
                if board.vendor == "greenhouse":
                    job.is_list_only = (not (effective_fetch_content or use_gh_delta)) or not has_body
                else:
                    job.is_list_only = not has_body
                if created:
                    new_count += 1
                elif (
                    before != (
                        job.title,
                        job.description,
                        job.source_url,
                        job.location,
                        job.department,
                    )
                    or job.date_posted != before_date_posted
                    or job.feed_updated_at != before_feed_updated
                ):
                    changed_count += 1
                else:
                    # Same content: do not create a Feed revision or a heartbeat
                    # row for every poll.
                    job.updated_at = before_updated
                if not created and before_last_seen and before_last_seen.date() == now.date():
                    job.last_seen_at = before_last_seen

            # Track missing jobs against the full listing snapshot (works for both
            # standard and delta modes, where jobs_to_write is only the diff).
            if not (skip_upsert or not_modified) and BULK_BOARD_WRITE and raw_jobs:
                seen_ids = {str(raw.external_job_id) for raw in raw_jobs if raw.external_job_id}
                source_key = f"{board.vendor}:{board.token}"
                if seen_ids:
                    today_start = now.replace(hour=0, minute=0, second=0, microsecond=0)
                    session.execute(
                        update(Job)
                        .where(
                            Job.source_key == source_key,
                            Job.status == JobStatus.OPEN,
                            Job.external_job_id.in_(seen_ids),
                            or_(
                                Job.missing_streak > 0,
                                Job.last_seen_at.is_(None),
                                Job.last_seen_at < today_start,
                            ),
                        )
                        .values(missing_streak=0, last_seen_at=now)
                    )
                # Lifecycle Guard #1 (Q3-1): short-snapshot protection. If a board with >=20 jobs
                # suddenly returns <50% of its prior posting_count, do not advance missing_streak.
                prior_count = int(board.posting_count or 0)
                short_snapshot = prior_count >= 20 and len(seen_ids) < (prior_count * 0.5)
                if seen_ids and not short_snapshot:
                    missing = session.scalars(
                        select(Job).where(
                            Job.source_key == source_key,
                            Job.status == JobStatus.OPEN,
                            Job.external_job_id.notin_(seen_ids),
                        )
                    ).all()
                    for job in missing:
                        job.missing_streak = (job.missing_streak or 0) + 1
                        if _should_close_missing_bulk_job(job, now):
                            prev_sig = (job.raw_payload or {}).get("feed_content_signature")
                            job.status = JobStatus.CLOSED
                            job.closed_at = now
                            job.updated_at = now
                            closed_payload = dict(job.raw_payload or {})
                            closed_payload["closed_reason"] = "missing_from_bulk_board"
                            closed_payload["closed_checked_at"] = now.isoformat()
                            closed_payload["closed_missing_streak"] = job.missing_streak
                            job.raw_payload = closed_payload
                            record_job_lifecycle(
                                session,
                                job,
                                "closed",
                                now,
                                reason="missing_from_bulk_board",
                                source_type=job.source_type or f"ats_{board.vendor}",
                            )
                            refresh_feed_revision(job, prev_sig, now)
                            closed_count += 1
                    missing_count = len(missing)
            session.flush()
            board.consecutive_failures = 0
            board.last_ok_at = now
            board.last_error = None
            board.posting_count = board.posting_count if not_modified else len(raw_jobs)
            # X1-2 (O2): adaptive interval based on change-rate streak.
            # Keep interval at 1.0x when any change occurred OR delta hydration still has backlog.
            has_real_change = (
                (not not_modified and not skip_upsert and (new_count > 0 or changed_count > 0 or missing_count > 0 or closed_count > 0))
                or delta_remaining > 0
            )
            unchanged_streak = _update_unchanged_streak(board.id, has_real_change)
            adaptive_mult = _adaptive_interval_multiplier(board.tier, unchanged_streak)
            base_interval = max(board.poll_interval_seconds, 60)
            effective_interval = min(
                float(BULK_ADAPTIVE_MAX_INTERVAL_SECONDS),
                base_interval * adaptive_mult,
            )
            board.next_poll_at = now + timedelta(
                seconds=effective_interval * _interval_jitter())
            session.commit()
            if board.vendor in ETAG_VENDORS:
                try:
                    if delta_remaining > 0:
                        # Do not cache ETag while delta detail hydration still has backlog,
                        # otherwise a 304 on the next tick stalls draining remaining postings.
                        _etag_redis().delete(etag_key)
                    elif conditional.get("etag"):
                        _etag_redis().set(etag_key, conditional["etag"], ex=ETAG_TTL_SECONDS)
                except Exception:  # noqa: BLE001 - cache trouble must not fail a poll
                    pass
            if not skip_upsert and not not_modified and BULK_BOARD_WRITE and delta_remaining == 0:
                # Remember this snapshot so the next poll can skip the pipeline.
                # Only refreshed on a complete pass (delta_remaining == 0), so
                # partially-hydrated big boards continue draining on the next tick.
                try:
                    session.execute(
                        text(
                            "update ats_boards set payload_signature = :signature,"
                            " payload_signature_at = :signed_at where id = :board_id"
                        ),
                        {"signature": signature, "signed_at": now, "board_id": board_uuid},
                    )
                    session.commit()
                except Exception:  # noqa: BLE001 - bookkeeping must not fail a poll
                    session.rollback()
            if not_modified:
                status, http_status, error = "success", 304, None
            else:
                status, http_status, error = "success", 200 if raw_jobs else 204, None
            seen = len(raw_jobs)
    except Exception as exc:  # noqa: BLE001 - persisted below for the dashboard
        seen = new_count = changed_count = missing_count = closed_count = 0
        skip_upsert = False
        not_modified = False
        status, http_status, error = "failed", _error_status(exc), f"{type(exc).__name__}: {exc}"

    duration_ms = int((time.monotonic() - started) * 1000)
    with SessionLocal() as session:
        run = session.get(BoardPollRun, run_id)
        if run:
            run.finished_at = datetime.now(timezone.utc)
            run.status = status
            run.http_status = http_status
            run.jobs_seen = seen
            run.jobs_new = new_count
            run.jobs_changed = changed_count
            run.error = error
            run.duration_ms = duration_ms
        board = session.get(AtsBoard, board_uuid)
        if board and status == "failed":
            board.consecutive_failures = (board.consecutive_failures or 0) + 1
            board.last_error = error
            backoff = min(60 * (5 ** min(board.consecutive_failures, 4)), 6 * 3600)
            # jitter the retry too, so recovering boards do not all come back at once
            board.next_poll_at = datetime.now(timezone.utc) + timedelta(
                seconds=backoff * _interval_jitter())
            if board.consecutive_failures >= 5:
                board.status = "paused"
        session.commit()

    return {
        "status": status,
        "board_id": str(board_uuid),
        "seen": seen,
        "new": new_count,
        "changed": changed_count,
        "missing": missing_count,
        "closed": closed_count,
        "error": error,
        "duration_ms": duration_ms,
        "skipped_unchanged": skip_upsert,
        "not_modified": not_modified,
        "delta_mode": use_gh_delta,
        "delta_fetched": delta_fetched,
        "delta_remaining": delta_remaining,
        "unchanged_streak": unchanged_streak,
        "adaptive_multiplier": adaptive_mult,
    }


VENDOR_SPACING = {
    "greenhouse": 0.1,
    "ashby": 0.25,
    "lever": 0.5,
    "teamtailor": 0.25,
    "recruitee": 0.5,
    "breezy": 0.4,
    "personio": 0.3,
    "workable": 2.5,
    "pinpoint": 0.3,
    "rippling": 0.35,
    "herp": 0.45,
    "smartrecruiters": 0.35,
}

# A tick must finish inside its 60 s beat. One very large board used to hold the
# whole tick open: measured 2026-12-01, greenhouse/spacex (3,219 jobs) took 89.7 s,
# and 9 polls an hour exceeded 60 s. Every overrun made the next beat find the
# global lock taken and return "already_running" - a beat burnt doing nothing, so
# ~15% of beats were lost and the short intervals (S 300 s, A 450 s) ran late:
# measured actual gaps were S 361 s and A 501 s instead of 300 s and 450 s.
#
# The tick now stops *waiting* at this budget and lets stragglers finish in their
# own threads. They keep their per-board lock until they do, so the next tick
# skips them rather than polling them twice.
TICK_BUDGET_SECONDS = float(os.getenv("BULK_TICK_BUDGET", "") or 45)

# Every board used to be rescheduled at exactly now + interval, so the boards
# polled in one tick all came due together again one interval later. Measured
# 2026-12-01 14:47: tier C's due count peaked at 322 in a single minute while its
# average is 97, which meant a tick could not drain the burst, the leftovers slid
# a whole interval, and p95 freshness sat above target even though the tick no
# longer overran its beat. Jitter breaks the lockstep; the matching interval
# reduction in the tier table keeps the widened ceiling inside the SLA.
JITTER_FRACTION = float(os.getenv("BULK_INTERVAL_JITTER", "") or 0.08)

# Vendors whose board endpoint answers a conditional request with 304. Verified
# 2026-12-01 against live boards: greenhouse (listing and content=true), lever
# (3/3 sampled), ashby. A 304 costs one round-trip and zero bytes, versus 2.7-54 MB
# for the full board, so unchanged boards stop costing bandwidth.
ETAG_VENDORS = frozenset(
    os.getenv(
        "BULK_ETAG_VENDORS",
        "greenhouse,lever,ashby,teamtailor,recruitee,breezy,personio,pinpoint,smartrecruiters",
    ).split(",")
)
ETAG_TTL_SECONDS = 7 * 24 * 3600
# Safety net: every Nth poll for a board ignores the cached etag and downloads the
# whole payload again. A 304 is authoritative by protocol, but if a vendor ever
# served a stale etag we would go silently stale forever - this bounds that to a
# few hours while still removing ~95% of the traffic.
ETAG_FORCE_FULL_EVERY = int(os.getenv("BULK_ETAG_FORCE_FULL_EVERY", "") or 20)
# Bulk polls get a longer HTTP timeout than the interactive 30 s default. A handful
# of boards are legitimately slow - greenhouse/spacex returns 3.07 MB in ~28 s
# (~108 KB/s) - and the 30 s ceiling timed them out on every single poll, which left
# that board 10 hours stale and put it in a timeout/backoff loop forever.
BULK_HTTP_TIMEOUT = float(os.getenv("BULK_HTTP_TIMEOUT", "") or 120)
_etag_redis_client: Any = None


def _etag_redis() -> Any:
    """Lazily shared Redis client for etag storage (lost key = one extra GET)."""
    global _etag_redis_client
    if _etag_redis_client is None:
        from redis import Redis as _Redis

        _etag_redis_client = _Redis.from_url(get_settings().redis_url)
    return _etag_redis_client


def _interval_jitter() -> float:
    """Multiplier for next_poll_at, +/- JITTER_FRACTION."""
    return 1.0 + random.uniform(-JITTER_FRACTION, JITTER_FRACTION)


class ExistingJobIndex:
    """The jobs one board already has, loaded in a single query.

    Every job in a poll used to cost two lookups (one here, one inside
    upsert_job). Profiled 2026-12-01 on a 5,058-posting board, that was 10,116
    queries and 18.6 s of a 31.1 s write, i.e. 60%. Loading the board's rows once
    and answering from a dict removes almost all of it.

    A miss returns None and the caller falls back to the original queries, so a
    job that already exists under a different source key is still found.
    """

    def __init__(self, session: Any, source_key: str) -> None:
        rows = session.scalars(select(Job).where(Job.source_key == source_key)).all()
        self.by_url_hash = {job.url_hash: job for job in rows if job.url_hash}
        self.by_external: dict[tuple[Any, str], Job] = {}
        for job in rows:
            if job.external_job_id:
                self.by_external.setdefault((job.company_id, job.external_job_id), job)

    def find(self, url_hash: str, external_job_id: str | None,
             company_id: Any = None) -> Job | None:
        hit = self.by_url_hash.get(url_hash)
        if hit is None and external_job_id:
            hit = self.by_external.get((company_id, external_job_id))
        return hit


def _poll_locked(board_id: uuid.UUID, lock) -> dict[str, Any]:
    try:
        return poll_ats_board(str(board_id), fetch_content=False)
    finally:
        try:
            lock.release()
        except Exception:  # noqa: BLE001 - never override a committed poll result
            pass


def _env_int(name: str, default: int) -> int:
    try:
        return max(1, int(str(os.getenv(name, "")).strip() or default))
    except ValueError:
        return default


def poll_due_boards(
    limit: int = 200,
    max_workers: int | None = None,
    shard: int | None = None,
    shard_count: int = 1,
) -> dict[str, Any]:
    """Poll due boards with per-board Redis locks and per-vendor start spacing.

    X1-1 (O1): supports N disjoint shards (default N=3 via Celery beat) partitioned
    deterministically in PostgreSQL by ``mod(abs(hashtext(token)::bigint), shard_count)``,
    each guarded by its own ``bulk:scheduler:{shard}`` Redis lock. Setting
    ``shard=None`` or ``shard_count=1`` preserves the legacy single-scheduler lock.
    """
    if max_workers is None:
        max_workers = _env_int("BULK_POLL_WORKERS", 12)
    shard_count = max(1, int(shard_count or 1))
    is_sharded = shard is not None and shard_count > 1
    active_shard = (int(shard) % shard_count) if is_sharded else None
    redis = Redis.from_url(get_settings().redis_url)
    if not BULK_BOARDS_ENABLED:
        return {"status": "disabled", "scheduled": 0, "shard": active_shard, "shard_count": shard_count}
    # The tick lock only has to cover a single tick (TICK_BUDGET_SECONDS, 52 s by
    # default) plus slack. 90 s bounds a lost tick to one minute.
    GLOBAL_LOCK_SECONDS = max(60, int(TICK_BUDGET_SECONDS) + 38)
    lock_key = shard_lock_key(active_shard, shard_count)
    global_lock = redis.lock(lock_key, timeout=GLOBAL_LOCK_SECONDS)
    if not global_lock.acquire(blocking=False):
        return {
            "status": "already_running",
            "scheduled": 0,
            "shard": active_shard,
            "shard_count": shard_count,
        }

    scheduled: list[str] = []
    skipped: list[str] = []
    results: list[dict[str, Any]] = []
    try:
        with SessionLocal() as session:
            stmt = select(AtsBoard).where(
                AtsBoard.status == "active",
                AtsBoard.next_poll_at <= datetime.now(timezone.utc),
            )
            if BULK_DISABLED_VENDORS:
                stmt = stmt.where(AtsBoard.vendor.notin_(BULK_DISABLED_VENDORS))
            if is_sharded:
                stmt = stmt.where(
                    text("mod(abs(hashtext(ats_boards.token)::bigint), :shard_count) = :shard").bindparams(
                        shard_count=shard_count,
                        shard=active_shard,
                    )
                )
            due = list(
                session.scalars(
                    stmt.order_by(AtsBoard.next_poll_at).limit(max(1, min(limit, 500)))
                )
            )
        # Interleave vendors. Per-vendor sharded spacing caps Greenhouse below
        # its ~500 req/min per-IP ceiling while allowing Ashby/Lever/other
        # vendors to scale freely across N concurrent shards (429 = 0).
        shard_stagger = (active_shard or 0) * 0.15
        per_vendor_slot: dict[str, int] = {}
        schedule: list[tuple[float, Any]] = []
        for board in due:
            slot = per_vendor_slot.get(board.vendor, 0)
            per_vendor_slot[board.vendor] = slot + 1
            spacing = vendor_start_spacing(board.vendor, shard_count if is_sharded else 1)
            schedule.append((shard_stagger + slot * spacing, board))
        schedule.sort(key=lambda item: item[0])

        pool = ThreadPoolExecutor(max_workers=max(1, max_workers))
        futures = []
        pending: set[Any] = set()
        tick_started = time.monotonic()
        try:
            dispatch_deadline = tick_started + max(10.0, TICK_BUDGET_SECONDS - 4.0)
            for offset, board in schedule:
                now_mono = time.monotonic()
                if now_mono >= dispatch_deadline:
                    break
                delay = min(tick_started + offset, dispatch_deadline) - now_mono
                if delay > 0:
                    time.sleep(delay)
                    if time.monotonic() >= dispatch_deadline:
                        break
                # thread_local=False is REQUIRED: acquired on scheduler thread,
                # released inside ThreadPoolExecutor worker.
                lock = redis.lock(f"bulk:board:{board.id}", timeout=5 * 60, thread_local=False)
                if not lock.acquire(blocking=False):
                    skipped.append(str(board.id))
                    continue
                futures.append(pool.submit(_poll_locked, board.id, lock))
                scheduled.append(str(board.id))
            budget_left = TICK_BUDGET_SECONDS - (time.monotonic() - tick_started)
            done, pending = wait(futures, timeout=max(5.0, budget_left))
            for future in done:
                try:
                    results.append(future.result())
                except Exception as exc:  # noqa: BLE001 - scheduler stays alive
                    results.append({"status": "failed", "error": f"{type(exc).__name__}: {exc}"})
        finally:
            pool.shutdown(wait=False)
        elapsed_ms = int((time.monotonic() - tick_started) * 1000)
        return {
            "status": "ok",
            "shard": active_shard,
            "shard_count": shard_count,
            "elapsed_ms": elapsed_ms,
            "due": len(due),
            "scheduled": len(scheduled),
            "skipped": len(skipped),
            "deferred": len(pending),
            "succeeded": sum(1 for result in results if result.get("status") == "success"),
            "failed": sum(1 for result in results if result.get("status") != "success"),
            "errors": [result.get("error") for result in results if result.get("status") != "success"],
            "board_ids": scheduled,
        }
    finally:
        try:
            global_lock.release()
        except Exception:  # noqa: BLE001 - never fail a finished scheduler tick
            pass
