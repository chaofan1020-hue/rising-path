#!/usr/bin/env python3
"""Populate jobs_v3.sponsorship from the official description text.

Runs ON the production host: descriptions never leave the machine, only the small
verdicts are written back. Rules live in sponsorship_rules.py.

Safety rules, on purpose:
  * never overwrite a row that already holds yes/no - those came from an official
    source and a text heuristic must not outrank them. Disagreements are counted
    and reported instead.
  * only write 'yes'/'no'; rows with no usable cue stay 'unknown' (未注明).
  * evidence goes into field_evidence.fields.sponsorship in the same shape the
    other fields use (source/status/verified_at/evidence_url/evidence_kind).

  python3 backfill_sponsorship.py --dry-run --limit 40
  python3 backfill_sponsorship.py --batch 1000
"""
from __future__ import annotations

import argparse
import csv
import io
import json
import subprocess
import sys
from datetime import datetime, timezone

sys.path.insert(0, "/opt/liorvix/scripts/jobs")
from sponsorship_rules import classify, evidence_entry  # noqa: E402

PSQL = ["sudo", "-n", "docker", "exec", "-i", "liorvix-supabase-db",
        "psql", "-U", "postgres", "-d", "postgres", "-X", "-v", "ON_ERROR_STOP=1"]

# Only rows that (a) have description text and (b) still say unknown.
BASE_WHERE = ("from jobs_v3 where coalesce(btrim(description),'') <> '' "
              "and coalesce(lower(btrim(sponsorship)),'unknown') in ('unknown','')")


def psql(sql: str, stdin: str | None = None, timeout: int = 900) -> str:
    proc = subprocess.run(PSQL + ["-tA", "-F", "\t", "-c", sql],
                          input=stdin, capture_output=True, text=True, timeout=timeout)
    if proc.returncode != 0:
        raise RuntimeError((proc.stderr or proc.stdout)[:800])
    return proc.stdout


def psql_copy(copy_sql: str, payload: str, timeout: int = 1800) -> str:
    proc = subprocess.run(PSQL + ["-c", copy_sql], input=payload,
                          capture_output=True, text=True, timeout=timeout)
    if proc.returncode != 0:
        raise RuntimeError((proc.stderr or proc.stdout)[:800])
    return proc.stdout


def fetch(after_id: int, limit: int) -> list[dict]:
    sql = ("select coalesce(json_agg(row_to_json(t)),'[]') from ("
           "select id, description, coalesce(job_url, apply_url, source_url) as url, "
           "coalesce(sponsorship,'') as current "
           + BASE_WHERE + " and id > %d order by id limit %d) t" % (after_id, limit))
    return json.loads(psql(sql))


def write_rows(rows: list[tuple[str, str, dict]]) -> int:
    buf = io.StringIO()
    writer = csv.writer(buf, quoting=csv.QUOTE_ALL, lineterminator="\n")
    for jid, state, evidence in rows:
        writer.writerow([jid, state, json.dumps(evidence, ensure_ascii=False)])

    psql("drop table if exists tmp_sponsor_backfill; "
         "create table tmp_sponsor_backfill (id text primary key, state text, evidence jsonb)")
    psql_copy("copy tmp_sponsor_backfill (id, state, evidence) from stdin "
              "with (format csv, quote '\"', escape '\"')", buf.getvalue())
    out = psql(
        "update jobs_v3 j set sponsorship = t.state, "
        "field_evidence = jsonb_set(coalesce(j.field_evidence,'{}'::jsonb), "
        "'{fields,sponsorship}', t.evidence) "
        "from tmp_sponsor_backfill t where j.id::text = t.id "
        "and coalesce(lower(btrim(j.sponsorship)),'unknown') in ('unknown','') "
        "returning 1")
    psql("truncate tmp_sponsor_backfill")
    return len([ln for ln in out.splitlines() if ln.strip()])


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--batch", type=int, default=1000)
    ap.add_argument("--limit", type=int, default=0, help="scan at most N rows (0 = all)")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--show", type=int, default=0, help="print N sampled verdicts")
    args = ap.parse_args()

    total = int(psql("select count(*) " + BASE_WHERE).strip())
    print(f"rows to examine (description present, sponsorship unknown): {total}")

    scanned = yes = no = unknown = conflicts = written = 0
    after_id = 0
    samples: dict[str, list[str]] = {"yes": [], "no": []}
    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"

    while True:
        take = args.batch
        if args.limit:
            take = min(take, args.limit - scanned)
            if take <= 0:
                break
        rows = fetch(after_id, take)
        if not rows:
            break

        payloads: list[tuple[str, str, dict]] = []
        for row in rows:
            try:
                result = classify(row["description"])
            except Exception as exc:  # noqa: BLE001
                print(f"  classify error {row['id']}: {exc}")
                continue
            state = result["state"]
            if state == "yes":
                yes += 1
            elif state == "no":
                no += 1
            else:
                unknown += 1
            if result.get("conflict"):
                conflicts += 1
            if state in ("yes", "no"):
                ev = evidence_entry(result, evidence_url=row["url"],
                                    evidence_kind="official_payload", now_iso=now_iso)
                if ev:
                    payloads.append((str(row["id"]), state, ev))
                    if args.show and len(samples[state]) < max(1, args.show // 2):
                        samples[state].append(
                            f"  {row['id']} -> {state:3s} via {','.join(ev['patterns'])} | "
                            f"{str(ev.get('evidence_text'))[:110]}")
            after_id = max(after_id, int(row["id"]))

        scanned += len(rows)
        if args.dry_run:
            for state in ("yes", "no"):
                if samples[state]:
                    print("\n".join(samples[state]))
                    samples[state].clear()
        elif payloads:
            written += write_rows(payloads)

        print(f"scanned={scanned} yes={yes} no={no} unknown={unknown} "
              f"conflict={conflicts} written={written}")

        if len(rows) < take:
            break
        if args.limit and scanned >= args.limit:
            break

    print(f"\nDONE scanned={scanned} yes={yes} no={no} unknown={unknown} "
          f"conflicts={conflicts} written={written}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
