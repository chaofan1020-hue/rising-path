"""Unit tests for Stage X1 (X1-1 Sharding + X1-2 Adaptive Scheduling & Greenhouse Delta)."""

from __future__ import annotations

import asyncio
import importlib.util
import sys
import types
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def _install_stubs() -> None:
    app_pkg = types.ModuleType("app")
    app_pkg.__path__ = [str(ROOT)]
    sys.modules["app"] = app_pkg

    cfg = types.ModuleType("app.config")
    cfg.get_settings = lambda: types.SimpleNamespace(
        redis_url="redis://localhost:6379/0",
        timezone="Asia/Shanghai",
        table_sync_enabled=False,
        http_timeout=30.0,
        user_agent="LiorvixTest/1.0",
    )
    sys.modules["app.config"] = cfg

    wp = types.ModuleType("app.workday_pacing")
    wp.paced_workday_request = lambda *a, **kw: None
    wp.workday_is_paused = lambda: False
    sys.modules["app.workday_pacing"] = wp

    db = types.ModuleType("app.database")
    db.SessionLocal = lambda: None
    sys.modules["app.database"] = db

    models = types.ModuleType("app.models")
    for name in ("AtsBoard", "BoardPollRun", "Company", "Job", "JobStatus", "AuditLog", "CrawlRun", "SyncEvent", "CompanySource"):
        setattr(models, name, type(name, (), {}))
    sys.modules["app.models"] = models

    seed = types.ModuleType("app.seed")
    seed.seed_financial_companies = lambda s: 0
    seed.seed_technology_companies = lambda s: 0
    sys.modules["app.seed"] = seed

    sd = types.ModuleType("app.source_discovery")
    sd.canonicalize_source_url = lambda st, u: u
    sd.discover_official_page_sources = lambda u: []
    sys.modules["app.source_discovery"] = sd

    sv = types.ModuleType("app.services")
    sv.ENRICHMENT_EXTRACTION_VERSION = "1"
    for fn in (
        "upsert_job",
        "backfill_lifecycle_events",
        "backfill_structured_fields",
        "crawl_company",
        "enrich_job",
        "promote_listing_teasers",
        "repair_job_details",
        "repair_workday_job_urls",
        "sync_job",
    ):
        setattr(sv, fn, lambda *a, **kw: None)
    sys.modules["app.services"] = sv

    # Stub lightweight third-party modules if absent in local Python
    if "httpx" not in sys.modules:
        httpx_mod = types.ModuleType("httpx")
        httpx_mod.AsyncClient = object
        httpx_mod.HTTPStatusError = Exception
        sys.modules["httpx"] = httpx_mod
    if "redis" not in sys.modules:
        redis_mod = types.ModuleType("redis")
        redis_mod.Redis = object
        redis_exc = types.ModuleType("redis.exceptions")
        redis_exc.LockError = Exception
        sys.modules["redis"] = redis_mod
        sys.modules["redis.exceptions"] = redis_exc
    if "sqlalchemy" not in sys.modules:
        sa = types.ModuleType("sqlalchemy")
        for fn in ("case", "select", "text", "and_", "func", "or_"):
            setattr(sa, fn, lambda *a, **kw: None)
        sys.modules["sqlalchemy"] = sa
    if "celery" not in sys.modules:
        cel = types.ModuleType("celery")

        class _FakeCelery:
            def __init__(self, *a, **kw):
                self.conf = types.SimpleNamespace(timezone=None, beat_schedule={})

            def task(self, *a, **kw):
                def _dec(fn):
                    return fn
                return _dec

        cel.Celery = _FakeCelery
        cel_sched = types.ModuleType("celery.schedules")
        cel_sched.crontab = lambda **kw: {"crontab": kw}
        sys.modules["celery"] = cel
        sys.modules["celery.schedules"] = cel_sched


def _load(mod_name: str, file_name: str):
    spec = importlib.util.spec_from_file_location(mod_name, ROOT / file_name)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules[mod_name] = mod
    spec.loader.exec_module(mod)
    return mod


def main() -> None:
    _install_stubs()
    connectors = _load("app.connectors", "connectors.py")
    bulk_poll = _load("app.bulk_poll", "bulk_poll.py")
    tasks = _load("app.tasks", "tasks.py")

    passed = 0

    def check(cond: bool, label: str) -> None:
        nonlocal passed
        if not cond:
            raise AssertionError(f"FAIL: {label}")
        passed += 1

    # --- X1-1: Shard lock keys & beat schedule ---
    check(bulk_poll.shard_lock_key(None, 1) == "bulk:scheduler", "legacy lock key")
    check(bulk_poll.shard_lock_key(0, 1) == "bulk:scheduler", "single shard uses legacy lock key")
    check(bulk_poll.shard_lock_key(0, 3) == "bulk:scheduler:0", "shard 0 lock key")
    check(bulk_poll.shard_lock_key(1, 3) == "bulk:scheduler:1", "shard 1 lock key")
    check(bulk_poll.shard_lock_key(2, 3) == "bulk:scheduler:2", "shard 2 lock key")
    check(bulk_poll.shard_lock_key(5, 3) == "bulk:scheduler:2", "shard wraparound modulo")
    check(abs(bulk_poll.vendor_start_spacing("greenhouse", 1) - 0.1) < 1e-6, "GH single-shard spacing")
    check(abs(bulk_poll.vendor_start_spacing("greenhouse", 3) - 0.375) < 1e-6, "GH 3-shard caps <=8 req/s")
    check(abs(bulk_poll.vendor_start_spacing("ashby", 3) - 0.30) < 1e-6, "Ashby 3-shard spacing")
    check(abs(bulk_poll.vendor_start_spacing("lever", 3) - 0.60) < 1e-6, "Lever 3-shard spacing")

    beat_3 = tasks._build_bulk_poll_beat_entries(shard_count=3, limit=400)
    check(set(beat_3.keys()) == {"poll-ats-boards-s0", "poll-ats-boards-s1", "poll-ats-boards-s2"}, "3 beat entries")
    check(beat_3["poll-ats-boards-s0"]["args"] == [400, 0, 3], "shard 0 beat args")
    check(beat_3["poll-ats-boards-s2"]["args"] == [400, 2, 3], "shard 2 beat args")
    check(beat_3["poll-ats-boards-s1"]["options"] == {"queue": "bulk"}, "bulk queue option")

    beat_1 = tasks._build_bulk_poll_beat_entries(shard_count=1, limit=400)
    check(list(beat_1.keys()) == ["poll-ats-boards"], "rollback single beat entry")
    check(beat_1["poll-ats-boards"]["args"] == [400, None, 1], "rollback single beat args")

    # --- X1-2 (O2): Adaptive interval multiplier ---
    check(bulk_poll._adaptive_interval_multiplier("C", 0, enabled=True) == 1.0, "streak 0 => 1.0")
    check(bulk_poll._adaptive_interval_multiplier("C", 3, enabled=True) == 1.0, "streak 3 => 1.0")
    check(bulk_poll._adaptive_interval_multiplier("C", 4, enabled=True) == 1.5, "tier C streak 4 => 1.5")
    check(bulk_poll._adaptive_interval_multiplier("C", 8, enabled=True) == 2.0, "tier C streak 8 => 2.0")
    check(bulk_poll._adaptive_interval_multiplier("C", 16, enabled=True) == 2.5, "tier C streak 16 => 2.5")
    check(bulk_poll._adaptive_interval_multiplier("B", 8, enabled=True) == 1.6, "tier B streak 8 => 1.6")
    check(bulk_poll._adaptive_interval_multiplier("A", 16, enabled=True) == 1.5, "tier A streak 16 => 1.5")
    check(bulk_poll._adaptive_interval_multiplier("S", 4, enabled=True) == 1.0, "tier S protects SLA at streak 4")
    check(bulk_poll._adaptive_interval_multiplier("S", 8, enabled=True) == 1.15, "tier S gentle 1.15 at streak 8")
    check(bulk_poll._adaptive_interval_multiplier("S", 20, enabled=True) == 1.25, "tier S capped 1.25")
    check(bulk_poll._adaptive_interval_multiplier("C", 25, enabled=False) == 1.0, "kill-switch disables adaptive")

    # --- X1-2 (O3): Greenhouse delta gating & diff detection ---
    gh_big = types.SimpleNamespace(vendor="greenhouse", posting_count=723)
    gh_huge = types.SimpleNamespace(vendor="greenhouse", posting_count=3583)
    gh_small = types.SimpleNamespace(vendor="greenhouse", posting_count=120)
    lever_big = types.SimpleNamespace(vendor="lever", posting_count=900)

    check(bulk_poll._use_gh_delta(gh_big, False, enabled=True, min_jobs=500) is True, "GH 723 uses delta")
    check(bulk_poll._use_gh_delta(gh_huge, False, enabled=True, min_jobs=500) is True, "GH 3583 uses delta")
    check(bulk_poll._use_gh_delta(gh_small, False, enabled=True, min_jobs=500) is False, "GH 120 stays full")
    check(bulk_poll._use_gh_delta(lever_big, False, enabled=True, min_jobs=500) is False, "Lever never uses GH delta")
    check(bulk_poll._use_gh_delta(gh_big, True, enabled=True, min_jobs=500) is False, "explicit fetch_content bypasses delta")
    check(bulk_poll._use_gh_delta(gh_big, False, enabled=False, min_jobs=500) is False, "delta kill-switch works")

    raw_same = types.SimpleNamespace(
        external_job_id="1001",
        title="Staff Engineer",
        location="San Francisco, CA",
        payload={"updated_at": "2026-12-10T15:06:58-05:00"},
    )
    existing_clean = types.SimpleNamespace(
        title="Staff Engineer",
        location="San Francisco, CA",
        description="<p>Full JD body here</p>",
        is_list_only=False,
        raw_payload={"updated_at": "2026-12-10T15:06:58-05:00"},
    )
    existing_no_body = types.SimpleNamespace(
        title="Staff Engineer",
        location="San Francisco, CA",
        description="",
        is_list_only=True,
        raw_payload={"updated_at": "2026-12-10T15:06:58-05:00"},
    )
    existing_stale = types.SimpleNamespace(
        title="Staff Engineer",
        location="San Francisco, CA",
        description="<p>Old JD body</p>",
        is_list_only=False,
        raw_payload={"updated_at": "2026-12-01T10:00:00-05:00"},
    )
    existing_retitled = types.SimpleNamespace(
        title="Senior Engineer",
        location="San Francisco, CA",
        description="<p>Old JD body</p>",
        is_list_only=False,
        raw_payload={"updated_at": "2026-12-10T15:06:58-05:00"},
    )

    check(bulk_poll._needs_gh_detail(raw_same, None) is True, "new job needs detail")
    check(bulk_poll._needs_gh_detail(raw_same, existing_clean) is False, "unchanged hydrated job skips detail")
    check(bulk_poll._needs_gh_detail(raw_same, existing_no_body) is True, "missing body job needs detail")
    check(bulk_poll._needs_gh_detail(raw_same, existing_stale) is True, "updated_at changed needs detail")
    check(bulk_poll._needs_gh_detail(raw_same, existing_retitled) is True, "title changed needs detail")

    # --- X1-2 (O3): GreenhouseConnector.fetch_job_details concurrency + error isolation ---
    conn = connectors.GreenhouseConnector()
    seen_urls: list[str] = []

    async def _fake_get_json(url: str):
        seen_urls.append(url)
        if url.endswith("/404"):
            raise RuntimeError("404 gone")
        return {
            "id": 9901,
            "title": "ML Engineer",
            "absolute_url": "https://boards.greenhouse.io/anthropic/jobs/9901",
            "location": {"name": "San Francisco, CA"},
            "departments": [{"name": "Research"}],
            "content": "<p>Build frontier systems</p>",
            "first_published": "2026-12-18T12:00:00-05:00",
            "updated_at": "2026-12-20T12:00:00-05:00",
            "metadata": [{"name": "Employment Type", "value": "Full-time"}],
        }

    conn.get_json = _fake_get_json  # type: ignore[method-assign]
    hydrated = asyncio.run(
        conn.fetch_job_details(
            "anthropic",
            "https://boards.greenhouse.io/anthropic",
            ["9901", "404", "9901"],
            concurrency=3,
        )
    )
    check(len(seen_urls) == 2, "deduplicates job_ids before fetching")
    check("9901" in hydrated and "404" not in hydrated, "single 404 isolated without aborting batch")
    item = hydrated["9901"]
    check(item.department == "Research", "detail populates department")
    check("frontier" in (item.description or ""), "detail populates content")
    check(item.payload.get("employment_type") == "Full-time", "detail extracts metadata employment_type")
    check(str(item.payload.get("date_posted", "")).endswith("Z"), "detail normalizes date_posted to UTC ISO")

    print(f"ALL X1 COLLECTOR TESTS PASS ({passed}/{passed})")


if __name__ == "__main__":
    main()
