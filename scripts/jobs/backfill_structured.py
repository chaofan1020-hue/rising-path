#!/usr/bin/env python3
"""Backfill jobs_v3.requirements_structured for rows that HAVE a description but an
empty structure.

Runs ON the production host. Uses the deterministic parser in
/tmp/sr/structured_requirements.py (pure python, no network, no model), pipes the
parsed payloads through a staging table with COPY ... FROM STDIN (format csv) so
nothing ever needs SQL literal escaping.

  python3 /tmp/sr/backfill.py --dry-run --limit 5
  python3 /tmp/sr/backfill.py --batch 500 --max 8000
  python3 /tmp/sr/backfill.py --mode missing-preferred --dry-run --limit 200

Modes:
  empty             (default) rows with item_count = 0 — never parsed successfully.
  missing-preferred rows whose structure exists but has no `preferred` section while
                    the text carries optional-bullet markers ("nice to have",
                    "is a plus", ...). Re-parse picks those bullets up via
                    _promote_optional_requirements (JOB-02).
"""
from __future__ import annotations

import argparse
import csv
import io
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from structured_requirements import parse_job  # noqa: E402

PSQL = ["sudo", "-n", "docker", "exec", "-e", "PGOPTIONS=-c statement_timeout=300000",
        "-i", "liorvix-supabase-db",
        "psql", "-U", "postgres", "-d", "postgres", "-X", "-v", "ON_ERROR_STOP=1"]

SELECTION = ("from jobs_v3 where requirements_structured is not null "
             "and coalesce(btrim(description), '') <> '' "
             "and (requirements_structured->>'item_count')::int = 0")

_OPTIONAL_TEXT = ("(nice to have|nice-to-have|is a plus|would be a plus|bonus points|"
                  "preferred but not required|is desirable)")
SELECTION_MISSING_PREFERRED = (
    "from jobs_v3 where requirements_structured is not null "
    "and coalesce(btrim(description), '') <> '' "
    "and (requirements_structured->>'item_count')::int > 0 "
    "and jsonb_array_length(coalesce(requirements_structured->'sections'->'preferred', '[]'::jsonb)) = 0 "
    "and (coalesce(description, '') || ' ' || coalesce(requirements, '') || ' ' "
    "|| coalesce(nice_to_have, '')) ~* '" + _OPTIONAL_TEXT + "'")

# The update guard must match the selection, otherwise a batch either rewrites rows
# it did not select (mode empty) or silently writes nothing (mode missing-preferred).
UPDATE_GUARD = {
    "empty": "and (j.requirements_structured->>'item_count')::int = 0",
    "missing-preferred": (
        "and jsonb_array_length(coalesce(j.requirements_structured->'sections'->'preferred', '[]'::jsonb)) = 0"),
}


def psql(sql: str, stdin: str | None = None, timeout: int = 600) -> str:
    proc = subprocess.run(PSQL + ["-tA", "-F", "\t", "-c", sql],
                          input=stdin, capture_output=True, text=True, timeout=timeout)
    if proc.returncode != 0:
        raise RuntimeError((proc.stderr or proc.stdout)[:800])
    return proc.stdout


def psql_copy(copy_sql: str, payload: str, timeout: int = 900) -> str:
    proc = subprocess.run(PSQL + ["-c", copy_sql], input=payload,
                          capture_output=True, text=True, timeout=timeout)
    if proc.returncode != 0:
        raise RuntimeError((proc.stderr or proc.stdout)[:800])
    return proc.stdout


def fetch(selection: str, after_id: int, limit: int) -> list[dict]:
    # Keyset pagination, not OFFSET: every batch shrinks the selection (the rows it
    # writes stop matching), so OFFSET would skip half of the corpus on each pass.
    sql = ("select coalesce(json_agg(row_to_json(t)), '[]') from ("
           "select id, coalesce(description,'') d, coalesce(requirements,'') r, "
           "coalesce(responsibilities,'') resp, coalesce(nice_to_have,'') nice "
           + selection + " and id > %d order by id limit %d) t" % (after_id, limit))
    return json.loads(psql(sql))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--batch", type=int, default=500)
    ap.add_argument("--max", type=int, default=0, help="0 = until exhausted")
    ap.add_argument("--limit", type=int, default=0, help="only look at N rows total")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--mode", choices=("empty", "missing-preferred"), default="empty")
    ap.add_argument("--skip-count", action="store_true", help="skip full-table count(*) before paging")
    args = ap.parse_args()

    selection = SELECTION if args.mode == "empty" else SELECTION_MISSING_PREFERRED
    guard = UPDATE_GUARD[args.mode]
    if not args.skip_count:
        total = psql("select count(*) " + selection).strip()
        print(f"candidates [{args.mode}] (description present): {total}")

    done = 0
    changed = 0
    skipped = 0
    last_id = 0
    previews: list[str] = []

    while True:
        take = args.batch
        if args.limit:
            take = min(take, args.limit - done)
            if take <= 0:
                break
        rows = fetch(selection, last_id, take)
        if not rows:
            break

        payloads: list[tuple[str, dict]] = []
        for row in rows:
            try:
                parsed = parse_job(row["d"], row["r"], row["resp"], row["nice"])
            except Exception as exc:  # noqa: BLE001 - one bad row must not stop the run
                print(f"  parse error {row['id']}: {type(exc).__name__}: {exc}")
                skipped += 1
                continue
            if not parsed or int(parsed.get("item_count") or 0) <= 0:
                skipped += 1
                continue
            payloads.append((row["id"], parsed))
            if len(previews) < 3:
                secs = parsed.get("sections") or {}
                previews.append(
                    f"  {row['id']}: items={parsed.get('item_count')} "
                    f"sections={ {k: len(v) for k, v in secs.items()} }")

        if args.dry_run:
            print(f"[dry-run] after_id={last_id} fetched={len(rows)} "
                  f"would_write={len(payloads)} skipped={skipped}")
            for line in previews:
                print(line)
            previews.clear()
            last_id = rows[-1]["id"]
            done += len(rows)
            if args.limit and done >= args.limit:
                break
            continue

        if payloads:
            buf = io.StringIO()
            writer = csv.writer(buf, quoting=csv.QUOTE_ALL, lineterminator="\n")
            for jid, parsed in payloads:
                writer.writerow([jid, json.dumps(parsed, ensure_ascii=False)])
            body = buf.getvalue()

            # jobs_v3.id is an integer; join on the cast so the PK index is usable
            # (a text join on j.id::text seq-scans 500k rows every batch).
            psql("drop table if exists tmp_struct_backfill; "
                 "create table tmp_struct_backfill (id text primary key, payload jsonb)")
            psql_copy("copy tmp_struct_backfill (id, payload) from stdin "
                      "with (format csv, quote '\"', escape '\"')", body)
            out = psql("update jobs_v3 j set requirements_structured = t.payload, "
                       "requirements_structured_at = now() "
                       "from tmp_struct_backfill t where j.id = t.id::int "
                       + guard + " "
                       "returning 1")
            written = len([ln for ln in out.splitlines() if ln.strip()])
            changed += written
            psql("truncate tmp_struct_backfill")

        done += len(rows)
        last_id = rows[-1]["id"]
        print(f"after_id={last_id} fetched={len(rows)} written_this_batch={len(payloads)} "
              f"total_written={changed} skipped={skipped}")
        if args.max and changed >= args.max:
            print(f"reached --max {args.max}")
            break
        if len(rows) < take:
            break

    print(f"\nDONE rows_scanned={done} written={changed} skipped={skipped}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
