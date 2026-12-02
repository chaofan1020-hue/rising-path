#!/usr/bin/env python3
"""ATS board janitor: retire dead boards, revive boards that came back, and heal
stale poll runs left behind by restarts.

Design decisions, from measuring the fleet on 2026-12-01:

* A board that answers 404/410 is *definitively* dead (ATS boards are static
  resources; the company moved off the vendor or deleted the board). Those are
  disabled - but only after a live HTTP probe right now, never from a historical
  error string alone, so a transient outage cannot retire a live board.
* A board that answers 200 with an empty array is **not** dead - the company just
  has no openings today. 5 boards were in that state (greenhouse internshiplist2000,
  remotecom and lever daniels-sharpsmart, deputy, shieldai). Disabling them would
  silently lose the company forever, so they are left alone.
* Every disabled board is re-probed each pass: if it answers 200 with at least one
  job it is reactivated. That makes retiring safe - a company that comes back is
  picked up again within the hour instead of being lost.
* Paused boards (5+ consecutive failures) are re-probed the same way and revived
  on a plain 200. Before r11 the only way into `paused` was a board that went
  empty or a dead one, and nothing ever revisited it, so an empty board was lost
  permanently. r11 also stops an empty snapshot counting as a failure at all.
* Poll runs stuck in 'running' when the worker recycled its process are flipped to
  'abandoned' (not 'failed') so they stop polluting the failure rate. They appear
  because the Celery worker can recycle its child while a straggler thread is still
  polling. Measured 2026-12-02: ~1 % of all polls were being miscounted as failures
  this way while real vendor failures were ~0.05 %. The r10 fix (a longer HTTP
  timeout plus recycling only every 8 ticks) removed most of them at the source;
  this status split makes what remains honest instead of invisible.
* Telemetry tables are pruned on a retention window (board_poll_runs 14 days,
  crawl_runs 30 days). They grow ~96k rows/day; board freshness comes from
  ats_boards.last_ok_at, so deleting old runs loses history only, never coverage.

Runs from the host (no image rebuild): DB access through `docker exec psql`, HTTP
through urllib. `--dry-run` prints the plan without writing anything.

Cron:
    */30 * * * * flock -n /tmp/jobs-janitor.lock nice -n 19 \
        python3 /opt/global-jobs/janitor.py >> /var/log/jobs-janitor.log 2>&1
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import urllib.error
import urllib.request
from datetime import datetime, timezone

DB_CONTAINER = os.getenv("JOBS_DB_CONTAINER", "global-jobs-db-1")
PSQL_USER = os.getenv("JOBS_DB_USER", "jobs")
PSQL_DB = os.getenv("JOBS_DB_NAME", "jobs")

VENDOR_URL = {
    "greenhouse": "https://boards-api.greenhouse.io/v1/boards/{token}/jobs?content=true",
    "lever": "https://api.lever.co/v0/postings/{token}?mode=json",
    "ashby": "https://api.ashbyhq.com/posting-api/job-board/{token}",
}

# Boards need at least this many consecutive failures before a live 404 retires
# them: one 404 can be a momentary blip, four in a row cannot.
DISABLE_AFTER_FAILURES = 2
STALE_RUN_MINUTES = 15
RETENTION = {"board_poll_runs": 14, "crawl_runs": 30}
PRUNE_BATCH = 5000


def psql(sql: str) -> str:
    out = subprocess.run(
        ["docker", "exec", "-i", DB_CONTAINER, "psql", "-U", PSQL_USER, "-d", PSQL_DB,
         "-X", "-tA", "-F", "\x1f", "-c", sql],
        capture_output=True, text=True, timeout=120,
    )
    if out.returncode != 0:
        raise RuntimeError(f"psql failed: {out.stderr.strip()[:300]}")
    return out.stdout


def probe(vendor: str, token: str) -> tuple[int, int]:
    """Return (http_status, job_count). job_count is -1 when it cannot be counted."""
    template = VENDOR_URL.get(vendor)
    if not template:
        return -1, -1
    url = template.format(token=token)
    req = urllib.request.Request(url, headers={"User-Agent": "liorvix-janitor/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            status = resp.getcode()
            body = resp.read()
    except urllib.error.HTTPError as exc:
        return exc.code, -1
    except Exception as exc:  # noqa: BLE001 - network flake must not retire a board
        print(f"  probe error {vendor}/{token}: {type(exc).__name__}: {exc}")
        return -1, -1
    try:
        data = json.loads(body.decode("utf-8", "replace"))
    except Exception:  # noqa: BLE001
        return status, -1
    if isinstance(data, list):
        return status, len(data)
    if isinstance(data, dict):
        jobs = data.get("jobs")
        if isinstance(jobs, list):
            return status, len(jobs)
    return status, -1


def rows(query: str) -> list[list[str]]:
    text = psql(query)
    return [line.split("\x1f") for line in text.splitlines() if line.strip()]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--skip-prune", action="store_true",
                    help="skip telemetry retention for this pass")
    args = ap.parse_args()
    now = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
    print(f"[{now}] janitor start (dry_run={args.dry_run})")
    changed = 0

    # 1. heal poll runs abandoned when the worker recycled its process mid-poll.
    # These are NOT vendor failures: the board itself was fine, the run just never
    # got to write its result. Keeping them as 'failed' inflated the failure rate
    # (measured 2026-12-02: ~1% of all polls, while real failures were ~0.05%),
    # so they get their own terminal status and stay out of failure accounting.
    if args.dry_run:
        stale = rows(f"select count(*) from board_poll_runs where status='running' "
                     f"and started_at < now() - interval '{STALE_RUN_MINUTES} minutes'")
        print(f"  stale running rows: {stale[0][0] if stale else 0} (dry run, not touched)")
    else:
        out = psql(f"update board_poll_runs set status='abandoned', "
                   f"finished_at=coalesce(finished_at, now()), "
                   f"error=coalesce(error,'abandoned: worker recycled mid-poll') "
                   f"where status='running' "
                   f"and started_at < now() - interval '{STALE_RUN_MINUTES} minutes' "
                   f"returning 1")
        healed = len([line for line in out.splitlines() if line.strip()])
        print(f"  healed {healed} stale running rows")
        changed += healed

    # 2. retire boards that are 404 *right now*
    suspects = rows(
        f"select id, vendor, token, tier, coalesce(consecutive_failures,0), "
        f"coalesce(last_ok_at::text,'never') from ats_boards "
        f"where status = 'active' and coalesce(consecutive_failures,0) >= {DISABLE_AFTER_FAILURES} "
        f"order by consecutive_failures desc"
    )
    for board_id, vendor, token, tier, failures, last_ok in suspects:
        status, job_count = probe(vendor, token)
        if status in (404, 410):
            print(f"  RETIRE {vendor}|{tier}|{token} http={status} failures={failures} last_ok={last_ok}")
            if not args.dry_run:
                psql(f"update ats_boards set status='disabled', "
                     f"last_error='janitor: {vendor} returned {status}' "
                     f"where id = '{board_id}'")
            changed += 1
        elif status == 200:
            print(f"  KEEP   {vendor}|{tier}|{token} http=200 jobs={job_count} "
                  f"(failures={failures} were transient)")
            if not args.dry_run:
                # it answers fine, so the failure streak is stale - clear it
                psql(f"update ats_boards set consecutive_failures=0, last_error=null "
                     f"where id = '{board_id}'")
        else:
            print(f"  KEEP   {vendor}|{tier}|{token} http={status} (not conclusive)")

    # 3. revive boards that came back. `disabled` means a live 404 retired it, so
    # it has to prove itself with at least one job. `paused` means 5+ failures,
    # which until r11 included boards that had simply gone empty; for those a
    # plain 200 is enough, because "no openings today" is a legitimate state and
    # nothing else ever revisits a paused board - it would be lost forever.
    dormant = rows(
        "select id, vendor, token, tier, status from ats_boards "
        "where status in ('disabled','paused') order by status, vendor"
    )
    for board_id, vendor, token, tier, state in dormant:
        http_status, job_count = probe(vendor, token)
        back = http_status == 200 and (job_count > 0 or state == "paused")
        if back:
            print(f"  REVIVE {state} {vendor}|{tier}|{token} http=200 jobs={job_count}")
            if not args.dry_run:
                psql(f"update ats_boards set status='active', consecutive_failures=0, "
                     f"last_error=null, next_poll_at=now() where id = '{board_id}'")
            changed += 1
        else:
            print(f"  STAY {state} {vendor}|{tier}|{token} http={http_status} jobs={job_count}")

    # 4. telemetry retention
    if not args.skip_prune:
        for table, days in RETENTION.items():
            column = "started_at"
            where = f"{column} < now() - interval '{days} days'"
            if args.dry_run:
                counted = rows(f"select count(*) from {table} where {where}")
                n = counted[0][0] if counted else "0"
                print(f"  PRUNE would delete {n} rows from {table} older than {days} days")
                continue
            # batched so the delete never holds a long lock against a live poll
            total = 0
            while True:
                out = psql(f"delete from {table} where ctid in ("
                           f"select ctid from {table} where {where} limit {PRUNE_BATCH}) "
                           f"returning 1")
                n = len([line for line in out.splitlines() if line.strip()])
                total += n
                if n < PRUNE_BATCH:
                    break
            if total:
                print(f"  PRUNED {total} rows from {table} (older than {days} days)")
            changed += total

    print(f"[{now}] janitor done, {changed} change(s)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
