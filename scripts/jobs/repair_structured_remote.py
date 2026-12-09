#!/usr/bin/env python3
"""Re-parse ``requirements_structured`` for rows that have text but no structure.

Why this exists
---------------
The store-side parser is a forward-only consumer: its cron advances an id
watermark and only ever looks at rows it has not seen. A row that was inserted
before its job description arrived is parsed against empty text, gets
``item_count = 0`` written, and is then permanently skipped — the description
that arrives ten minutes later never triggers a second pass. Measured on
production 2026-12-08: 3,321 active rows were in that state (17 of 20 rows on
page 1 of the job list), and the description backfill adds tens of thousands
more rows that will land in it.

This script closes the loop from any machine: it reads over PostgREST (the same
endpoint the app uses) and writes back through it, so it does not need SSH to
the host or a database port. The parser is the deterministic repository one
(``scripts/jobs/structured_requirements.py``) — no LLM, no network parsing, so
re-running is safe and reproducible.

Safety
------
- dry-run by default; ``--apply`` required to write
- refuses to write when ``SUPABASE_URL`` is a loopback address (the local dev
  read-only proxy), so a canary cannot silently land in the wrong database
- only writes derived data (``requirements_structured*``); never touches
  ``description``, ``is_active``, ``is_closed``, ``display_status``
- never downgrades: a row is only written when the fresh parse has at least as
  many items as the stored structure - unless ``--allow-quality-drop`` is given
  *and* the payload's ``quality.dropped`` names the section the gate rejected.
  That is the only downgrade path; every other case keeps the old structure.
- resumable: keyset pagination by id; already-structured rows drop out

Usage
-----
    python3 scripts/jobs/repair_structured_remote.py --limit 5            # dry-run
    python3 scripts/jobs/repair_structured_remote.py --limit 5 --apply    # write
    python3 scripts/jobs/repair_structured_remote.py --apply --limit 5000 --workers 8
    python3 scripts/jobs/repair_structured_remote.py --ids 671733,671734 --apply
    # re-parse rows that already have a structure (e.g. drop fake requirements)
    python3 scripts/jobs/repair_structured_remote.py --all --allow-quality-drop \
        --apply --limit 800 --workers 4
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

sys.path.insert(0, str(Path(__file__).resolve().parent))
from structured_requirements import parse_job  # noqa: E402

PARSER_VERSION = "v5-rules-2026-12-09"
ITEM_COUNT = "requirements_structured->>item_count"
SELECT_COLUMNS = (
    "id,company,description,requirements,responsibilities,nice_to_have,"
    "requirements_structured->>item_count"
)


def load_env_file(path: Path) -> dict[str, str]:
    if not path.exists():
        return {}
    values: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key.strip()] = value.strip().strip('"').strip("'")
    return values


def build_session() -> requests.Session:
    retry = Retry(
        total=4,
        backoff_factor=0.4,
        status_forcelist=(429, 500, 502, 503, 504),
        allowed_methods=frozenset({"GET", "PATCH"}),
    )
    session = requests.Session()
    session.mount("https://", HTTPAdapter(max_retries=retry, pool_maxsize=16))
    session.mount("http://", HTTPAdapter(max_retries=retry, pool_maxsize=16))
    return session


class Api:
    def __init__(self, base_url: str, key: str, session: requests.Session) -> None:
        self.base = base_url.rstrip("/") + "/rest/v1"
        self.session = session
        self.headers = {
            "apikey": key,
            "authorization": f"Bearer {key}",
            "content-type": "application/json",
        }

    def page(self, cursor: int, limit: int, min_items: int | None, newest_first: bool) -> list[dict]:
        params = {
            "select": SELECT_COLUMNS,
            "is_active": "eq.true",
            "is_closed": "eq.false",
            "id": f"{'lt' if newest_first else 'gt'}.{cursor}",
            "order": f"id.{'desc' if newest_first else 'asc'}",
            "limit": str(limit),
            # Parsing an empty body can only produce an empty structure, so keep
            # those rows out of the page entirely: --limit then measures real work.
            "description": "neq.",
        }
        if min_items == 0:
            # "no usable structure": never parsed (NULL) or parsed against empty
            # text (item_count 0). A NULL column yields NULL from `->>`, so both
            # states have to be named explicitly.
            params["or"] = "(requirements_structured.is.null,requirements_structured->>item_count.eq.0)"
        response = self.session.get(f"{self.base}/jobs_v3", params=params, headers=self.headers, timeout=60)
        response.raise_for_status()
        return response.json()

    def by_ids(self, ids: list[int]) -> list[dict]:
        params = {"select": SELECT_COLUMNS, "id": f"in.({','.join(str(i) for i in ids)})"}
        response = self.session.get(f"{self.base}/jobs_v3", params=params, headers=self.headers, timeout=60)
        response.raise_for_status()
        return response.json()

    def write(self, job_id: int, payload: dict, expected_items: int) -> int:
        body = {
            "requirements_structured": payload,
            "requirements_structured_at": time.strftime("%Y-%m-%dT%H:%M:%S+00:00", time.gmtime()),
            "requirements_parser_version": PARSER_VERSION,
        }
        # Guard against a concurrent re-parse: the row must still be in the state
        # we inspected (structure NULL, or the same item_count we read). A NULL
        # structure yields NULL from `->>`, so both states need to be spelled out.
        params = {
            "id": f"eq.{job_id}",
            "or": f"(requirements_structured.is.null,{ITEM_COUNT}.eq.{expected_items})",
        }
        headers = {**self.headers, "prefer": "return=minimal,count=exact"}
        response = self.session.patch(
            f"{self.base}/jobs_v3", params=params, data=json.dumps(body), headers=headers, timeout=60
        )
        response.raise_for_status()
        content_range = response.headers.get("content-range", "")
        return int(content_range.split("/")[-1]) if "/" in content_range else 0


def int_value(value) -> int:
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def parse_row(row: dict) -> dict:
    return parse_job(
        row.get("description") or "",
        row.get("requirements") or "",
        row.get("responsibilities") or "",
        row.get("nice_to_have") or "",
        row.get("company") or "",
    )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--limit", type=int, default=500, help="max rows to inspect")
    parser.add_argument("--batch", type=int, default=100, help="rows per page")
    parser.add_argument("--workers", type=int, default=6, help="concurrent PATCH requests")
    parser.add_argument("--ids", default="", help="comma separated job ids (canary)")
    parser.add_argument("--apply", action="store_true", help="write; default is dry-run")
    parser.add_argument("--all", action="store_true", help="include rows that already have a structure")
    parser.add_argument("--min-items", type=int, default=0, help="only write rows with at least N items")
    parser.add_argument(
        "--allow-quality-drop", action="store_true",
        help="allow an item-count downgrade when payload.quality.dropped names a rejected "
             "section or payload.quality.item_drops names rejected items (gate v1.1)",
    )
    parser.add_argument("--env-file", default=".env.local")
    parser.add_argument("--order", choices=("newest", "oldest"), default="newest",
                        help="newest first matches what users see on page 1")
    args = parser.parse_args()

    repo_root = Path(__file__).resolve().parents[2]
    env = {**load_env_file(repo_root / args.env_file), **os.environ}
    base_url = env.get("SUPABASE_URL", "").strip()
    key = env.get("SUPABASE_SERVICE_ROLE_KEY", "").strip()
    if not base_url or not key:
        print("SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing", file=sys.stderr)
        return 1

    host = requests.utils.urlparse(base_url).hostname or ""
    loopback = host in {"127.0.0.1", "localhost", "::1"}
    print(f"target  {base_url} ({host})")
    print(f"mode    {'APPLY' if args.apply else 'dry-run'}  limit {args.limit}  all {args.all}")
    if args.apply and loopback:
        print("Refusing to write against the local read-only proxy.", file=sys.stderr)
        return 2

    session = build_session()
    api = Api(base_url, key, session)

    stats = {
        "inspected": 0,
        "with_text": 0,
        "parsed_with_items": 0,
        "skipped_no_gain": 0,
        "quality_drops": 0,
        "written": 0,
        "write_conflicts": 0,
        "failed": 0,
        "items_added": 0,
        "items_removed": 0,
    }
    started = time.time()
    pending: list[tuple[dict, dict]] = []

    def flush() -> None:
        if not pending:
            return
        if not args.apply:
            pending.clear()
            return

        def work(item: tuple[dict, dict]) -> None:
            row, payload = item
            try:
                changed = api.write(row["id"], payload, int_value(row["item_count"]))
                if changed:
                    stats["written"] += 1
                    delta = int_value(row.get("item_count")) - int_value(payload.get("item_count"))
                    if delta > 0:
                        stats["items_removed"] += delta
                    elif delta < 0:
                        stats["items_added"] += -delta
                else:
                    stats["write_conflicts"] += 1
            except Exception as exc:  # noqa: BLE001 - one bad row must not stop the run
                stats["failed"] += 1
                print(f"  write failed {row['id']}: {exc}", file=sys.stderr)

        with ThreadPoolExecutor(max_workers=args.workers) as pool:
            list(pool.map(work, pending))
        pending.clear()

    def consider(row: dict) -> None:
        stats["inspected"] += 1
        if not (row.get("description") or row.get("requirements") or "").strip():
            return
        stats["with_text"] += 1
        payload = parse_row(row)
        new_items = int_value(payload.get("item_count"))
        old_items = int_value(row.get("item_count"))
        quality = payload.get("quality") or {}
        dropped = quality.get("dropped") or []
        # v1.1 also removes individual items from a section that survives the
        # section gate; those removals are equally sanctioned downgrades.
        item_drops = quality.get("item_drops") or []
        # A gate rejection is the only sanctioned downgrade: it deletes material
        # the parser no longer trusts, so a smaller item_count is the goal rather
        # than a regression. Every other downgrade keeps the existing protection.
        quality_drop = bool(args.allow_quality_drop and (dropped or item_drops))
        if new_items > 0:
            stats["parsed_with_items"] += 1
        if new_items <= 0 and not quality_drop:
            return
        if (new_items < old_items or new_items < args.min_items) and not quality_drop:
            stats["skipped_no_gain"] += 1
            return
        if not args.all and old_items > 0:
            stats["skipped_no_gain"] += 1
            return
        if quality_drop:
            stats["quality_drops"] += 1
        pending.append((row, payload))

    if args.ids:
        ids_list = [int(value) for value in args.ids.split(",") if value.strip()]
        rows = api.by_ids(ids_list)
        for row in rows:
            consider(row)
        flush()
    else:
        newest_first = args.order == "newest"
        cursor = 2_147_483_647 if newest_first else 0
        while stats["inspected"] < args.limit:
            limit = min(args.batch, args.limit - stats["inspected"])
            rows = api.page(cursor, limit, None if args.all else 0, newest_first)
            if not rows:
                break
            cursor = rows[-1]["id"]
            for row in rows:
                consider(row)
            flush()
            elapsed = max(0.1, time.time() - started)
            print(
                f"\rinspected {stats['inspected']} | text {stats['with_text']}"
                f" | parsed {stats['parsed_with_items']} | written {stats['written']}"
                f" | conflicts {stats['write_conflicts']} | {stats['inspected'] / elapsed:.1f}/s   ",
                end="",
                flush=True,
            )
            if len(rows) < limit:
                break

    print("\n")
    print(json.dumps(stats, indent=2))
    if not args.apply:
        print("\nDry-run only. Re-run with --apply to write.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
