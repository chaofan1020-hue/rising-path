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
from sqlalchemy import case, select, text

from app.connectors import NotModified, get_connector, reset_conditional_get, set_conditional_get
from app.config import get_settings
from app.database import SessionLocal
from app.models import AtsBoard, BoardPollRun, Company, Job
from app.services import upsert_job


VENDOR_BASE = {
    "greenhouse": "https://boards.greenhouse.io/{token}",
    "lever": "https://jobs.lever.co/{token}",
    "ashby": "https://jobs.ashbyhq.com/{token}",
}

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
SIGNATURE_VERSION = "v1"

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
    else:
        config = {"board_name": board.token}
    return source_url, config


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
            # The bulk lane calls this with fetch_content=False for every vendor,
            # but a list-only Greenhouse poll cannot produce a description at all.
            fetch_content = fetch_content or _wants_content(board)
            source_url, config = _board_source(board, fetch_content)
            connector = get_connector(board.vendor)
            # Revalidate instead of re-downloading when the vendor supports it.
            # Keyed by board and by listing/content mode, because the URL differs.
            etag_key = f"bulk:etag:{board.id}:{1 if fetch_content else 0}"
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
                    polls = _r.incr(f"bulk:etagpoll:{board.id}:{1 if fetch_content else 0}")
                    if polls == 1:
                        _r.expire(f"bulk:etagpoll:{board.id}:{1 if fetch_content else 0}",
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

            jobs_to_write = [] if (skip_upsert or not_modified) else (raw_jobs if BULK_BOARD_WRITE else [])
            known = ExistingJobIndex(session, f"{board.vendor}:{board.token}") if jobs_to_write else None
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
                # request does carry one, the row is no longer a shell, so the
                # flag is recomputed rather than only ever set to True.
                has_body = bool(raw.description and raw.description.strip())
                job.is_list_only = (not fetch_content) or not has_body
                if created:
                    new_count += 1
                elif before != (
                    job.title,
                    job.description,
                    job.source_url,
                    job.location,
                    job.department,
                ):
                    changed_count += 1
                else:
                    # Same content: do not create a Feed revision or a heartbeat
                    # row for every poll.
                    job.updated_at = before_updated
                if not created and before_last_seen and before_last_seen.date() == now.date():
                    job.last_seen_at = before_last_seen
            if jobs_to_write:
                seen_ids = {str(raw.external_job_id) for raw in jobs_to_write if raw.external_job_id}
                # Lifecycle Guard #1 (Q3-1): short-snapshot protection. If a board with >=20 jobs
                # suddenly returns <50% of its prior posting_count, do not advance missing_streak.
                prior_count = int(board.posting_count or 0)
                short_snapshot = prior_count >= 20 and len(seen_ids) < (prior_count * 0.5)
                if seen_ids and not short_snapshot:
                    missing = session.scalars(
                        select(Job).where(
                            Job.source_key == f"{board.vendor}:{board.token}",
                            Job.external_job_id.notin_(seen_ids),
                        )
                    ).all()
                    for job in missing:
                        job.missing_streak = (job.missing_streak or 0) + 1
                    missing_count = len(missing)
            session.flush()
            board.consecutive_failures = 0
            board.last_ok_at = now
            board.last_error = None
            board.posting_count = board.posting_count if not_modified else len(raw_jobs)
            board.next_poll_at = now + timedelta(
                seconds=max(board.poll_interval_seconds, 60) * _interval_jitter())
            session.commit()
            if conditional.get("etag") and board.vendor in ETAG_VENDORS:
                try:
                    _etag_redis().set(etag_key, conditional["etag"], ex=ETAG_TTL_SECONDS)
                except Exception:  # noqa: BLE001 - cache trouble must not fail a poll
                    pass
            if not skip_upsert and not not_modified and BULK_BOARD_WRITE:
                # Remember this snapshot so the next poll can skip the pipeline.
                # Only refreshed on a full pass, so the trust window still ages
                # out and forces a periodic refresh.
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
        seen = new_count = changed_count = missing_count = 0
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
        "error": error,
        "duration_ms": duration_ms,
        "skipped_unchanged": skip_upsert,
        "not_modified": not_modified,
    }


VENDOR_SPACING = {"greenhouse": 0.1, "ashby": 0.25, "lever": 0.5}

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
ETAG_VENDORS = frozenset(os.getenv("BULK_ETAG_VENDORS", "greenhouse,lever,ashby").split(","))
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


def poll_due_boards(limit: int = 200, max_workers: int | None = None) -> dict[str, Any]:
    """Poll due boards with per-board Redis locks and per-vendor start spacing.

    P0 runs this synchronously from the Celery beat task. The global lock keeps
    beat ticks from overlapping; per-board locks keep a slow board from being
    picked twice; the short vendor spacing keeps Greenhouse below 5 starts/s.

    BULK_POLL_WORKERS sizes the thread pool. Measured 2026-11-30: the pool, not
    the host CPU (63.8% idle) and not the Celery queue (depth 0), was the
    throughput limit, at 5 workers x 60 s / 3.6 s = ~83 boards/min.
    """
    if max_workers is None:
        max_workers = _env_int("BULK_POLL_WORKERS", 12)
    redis = Redis.from_url(get_settings().redis_url)
    if not BULK_BOARDS_ENABLED:
        return {"status": "disabled", "scheduled": 0}
    # The tick lock only has to cover a single tick (TICK_BUDGET_SECONDS, 52 s by
    # default) plus slack. It used to be 5 minutes, so a tick that was killed
    # mid-flight - a container recreate or a worker recycle - left the lock behind
    # and every following minute returned already_running: measured 2026-12-02, a
    # container recreate caused a 5-minute total blackout (1,574 boards overdue, C
    # tier p95 28 -> 48 min) out of a 5 s event. 90 s bounds that to one lost tick.
    GLOBAL_LOCK_SECONDS = max(60, int(TICK_BUDGET_SECONDS) + 38)
    global_lock = redis.lock("bulk:scheduler", timeout=GLOBAL_LOCK_SECONDS)
    if not global_lock.acquire(blocking=False):
        return {"status": "already_running", "scheduled": 0}

    scheduled: list[str] = []
    skipped: list[str] = []
    results: list[dict[str, Any]] = []
    try:
        with SessionLocal() as session:
            due = list(session.scalars(
                select(AtsBoard)
                .where(AtsBoard.status == "active", AtsBoard.next_poll_at <= datetime.now(timezone.utc))
                .order_by(AtsBoard.next_poll_at)
                .limit(max(1, min(limit, 500)))
            ))
        # Interleave vendors. The old loop slept VENDOR_SPACING before every
        # board in list order, so one tick cost the SUM of all spacings
        # (~85 s for 200 boards) even though only one vendor needed that slot.
        # Precomputing per-vendor start offsets bounds the tick by the busiest
        # vendor instead, while keeping every vendor's start rate identical.
        per_vendor_slot: dict[str, int] = {}
        schedule: list[tuple[float, Any]] = []
        for board in due:
            slot = per_vendor_slot.get(board.vendor, 0)
            per_vendor_slot[board.vendor] = slot + 1
            schedule.append((slot * VENDOR_SPACING.get(board.vendor, 0.5), board))
        schedule.sort(key=lambda item: item[0])

        pool = ThreadPoolExecutor(max_workers=max(1, max_workers))
        futures = []
        pending: set[Any] = set()
        tick_started = time.monotonic()
        try:
            for offset, board in schedule:
                delay = tick_started + offset - time.monotonic()
                if delay > 0:
                    time.sleep(delay)
                # thread_local=False is REQUIRED: this lock is acquired on the
                # scheduler thread but released inside a ThreadPoolExecutor
                # worker. redis-py's default thread_local=True keeps the token in
                # a thread-local, so release() from another thread raised
                # LockNotOwnedError (swallowed below) and every board leaked its
                # lock until the 15-minute TTL expired. That leak made each tick
                # skip 19-146 of its 200 due boards.
                lock = redis.lock(f"bulk:board:{board.id}", timeout=5 * 60, thread_local=False)
                if not lock.acquire(blocking=False):
                    skipped.append(str(board.id))
                    continue
                futures.append(pool.submit(_poll_locked, board.id, lock))
                scheduled.append(str(board.id))
            budget_left = TICK_BUDGET_SECONDS - (time.monotonic() - tick_started)
            # Never return before the ordinary boards had a fair chance to finish:
            # a late dispatch must not report a whole tick as deferred.
            done, pending = wait(futures, timeout=max(5.0, budget_left))
            for future in done:
                try:
                    results.append(future.result())
                except Exception as exc:  # noqa: BLE001 - scheduler stays alive
                    results.append({"status": "failed", "error": f"{type(exc).__name__}: {exc}"})
        finally:
            # Do not block the tick on stragglers. They finish (and release their
            # per-board lock) on their own; the next tick sees the lock and skips
            # them instead of polling them a second time.
            pool.shutdown(wait=False)
        return {
            "status": "ok",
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
