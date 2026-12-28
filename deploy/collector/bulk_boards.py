"""Import frozen P0 ATS boards into ats_boards + companies.

Dry-run by default. Use --apply only against staging until V01.
"""

from __future__ import annotations

import argparse
import csv
import json
import re
import uuid
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse

from sqlalchemy import select

from app.database import SessionLocal
from app.models import AtsBoard, Company

# Tuned 2026-12-02 against measured capacity: the fleet sustains ~300 polls/min
# with ETag revalidation (304 ~99 %), so these are the production cadences.
# Keep in sync with ats_boards.poll_interval_seconds - this constant both seeds
# new boards AND overwrites existing ones whenever the board list is re-imported,
# so a stale value here would silently revert the whole fleet to the old
# 600/900/1800/3600 s cadence (2.5-3.7x slower).
TIER_INTERVAL = {"S": 243, "A": 378, "B": 840, "C": 1740}
ATS_DOMAINS = {
    "greenhouse.io", "lever.co", "ashbyhq.com", "workday.com", "myworkdayjobs.com",
    "icims.com", "taleo.net", "successfactors.com", "jobvite.com", "smartrecruiters.com",
    "teamtailor.com", "recruitee.com", "breezy.hr", "personio.de", "personio.com",
    "workable.com", "pinpointhq.com", "rippling.com", "herp.careers",
}
SUFFIXES = {
    "inc", "incorporated", "llc", "ltd", "limited", "corp", "corporation", "co", "company",
    "plc", "gmbh", "sas", "bv", "ag", "sa", "pte", "lp", "llp",
}


def normalize_name(value: str) -> str:
    text = value.lower().replace("&", " and ")
    text = re.sub(r"[^a-z0-9]+", " ", text).strip()
    parts = [part for part in text.split() if part not in SUFFIXES]
    return " ".join(parts)


def root_domain(value: str | None) -> str | None:
    if not value:
        return None
    raw = value.strip()
    if not raw:
        return None
    parsed = urlparse(raw if "://" in raw else f"https://{raw}")
    host = (parsed.hostname or "").lower()
    if not host:
        return None
    host = host.removeprefix("www.")
    parts = host.split(".")
    if len(parts) <= 2:
        return host
    two_level = {"co.uk", "com.au", "co.nz", "co.jp", "com.br", "com.mx", "co.in", "com.sg"}
    suffix = ".".join(parts[-2:])
    return ".".join(parts[-3:]) if suffix in two_level else suffix


def load_rows(path: Path, limit: int | None) -> list[dict[str, str]]:
    with path.open(encoding="utf-8-sig", newline="") as handle:
        rows = [{key: (value or "").strip() for key, value in row.items()} for row in csv.DictReader(handle)]
    rows = [row for row in rows if row.get("vendor") and row.get("token")]
    return rows[:limit] if limit else rows


def import_rows(rows: list[dict[str, str]], apply: bool) -> dict:
    session = SessionLocal()
    try:
        companies = session.scalars(select(Company)).all()
        by_name: dict[str, Company] = {}
        by_domain: dict[str, Company] = {}
        for company in companies:
            key = normalize_name(company.name)
            if key:
                by_name.setdefault(key, company)
            for url in (company.career_url, company.source_url):
                domain = root_domain(url)
                if domain and domain not in ATS_DOMAINS:
                    by_domain.setdefault(domain, company)

        existing_boards = {
            (board.vendor, board.token): board
            for board in session.scalars(select(AtsBoard)).all()
        }
        stats: Counter[str] = Counter()
        samples: list[dict[str, str]] = []

        for row in rows:
            vendor = row["vendor"].lower()
            token = row["token"]
            name = row.get("company_name", "").strip()
            domain = root_domain(row.get("company_domain"))
            if not name:
                stats["skipped_no_name"] += 1
                continue
            if vendor not in {
                "greenhouse", "lever", "ashby", "teamtailor", "recruitee", "breezy",
                "personio", "workable", "pinpoint", "rippling", "herp", "smartrecruiters",
            }:
                stats["skipped_vendor"] += 1
                continue

            company = by_domain.get(domain) if domain else None
            match = "domain" if company else ""
            if not company:
                company = by_name.get(normalize_name(name))
                match = "name" if company else ""

            if company:
                stats[f"matched_{match}"] += 1
                # Never flip an existing company-level crawler off; only new
                # bulk companies are created inactive.
            else:
                stats["new_company"] += 1
                if apply:
                    company = Company(
                        id=uuid.uuid4(),
                        name=name,
                        industry="Bulk ATS",
                        career_url=row.get("careers_url") or row.get("board_url"),
                        connector_type="ats_board",
                        source_url=row.get("board_url"),
                        connector_config={
                            "vendor": vendor,
                            "token": token,
                            "api_url": row.get("api_url"),
                        },
                        is_active=False,
                    )
                    session.add(company)
                    session.flush()
                    by_name[normalize_name(name)] = company
                    if domain:
                        by_domain[domain] = company

            key = (vendor, token)
            board = existing_boards.get(key)
            tier = row.get("tier") if row.get("tier") in TIER_INTERVAL else "C"
            status = "active" if row.get("robots_verdict") == "allow" else "quarantined"
            if board:
                stats["board_existing"] += 1
                if apply:
                    board.company_id = company.id
                    board.company_name = name
                    board.company_domain = domain
                    board.careers_url = row.get("careers_url") or row.get("board_url")
                    board.status = status
                    board.tier = tier
                    board.poll_interval_seconds = TIER_INTERVAL[tier]
                    board.posting_count = int(row.get("posting_count") or 0)
                    board.robots_verdict = row.get("robots_verdict") or None
                    board.robots_evidence_url = row.get("robots_evidence_url") or None
                    board.last_ok_at = datetime.now(timezone.utc)
            else:
                stats["board_new"] += 1
                if apply:
                    board = AtsBoard(
                        id=uuid.uuid4(),
                        vendor=vendor,
                        token=token,
                        company_id=company.id,
                        company_name=name,
                        company_domain=domain,
                        careers_url=row.get("careers_url") or row.get("board_url"),
                        region_scope=row.get("region_scope") or "us,uk,ca,au,sg",
                        robots_verdict=row.get("robots_verdict") or None,
                        robots_evidence_url=row.get("robots_evidence_url") or None,
                        status=status,
                        confidence=row.get("confidence") or None,
                        posting_count=int(row.get("posting_count") or 0),
                        tier=tier,
                        poll_interval_seconds=TIER_INTERVAL[tier],
                        next_poll_at=datetime.now(timezone.utc),
                    )
                    session.add(board)
                    session.flush()
                    existing_boards[key] = board
            if len(samples) < 5:
                samples.append({"vendor": vendor, "token": token, "company": name, "domain": domain or "", "match": match or "new"})

        if apply:
            session.commit()
        else:
            session.rollback()
        return {
            "apply": apply,
            "rows": len(rows),
            "companies_in_db": len(companies),
            "stats": dict(stats),
            "samples": samples,
        }
    finally:
        session.close()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--csv", required=True)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--limit", type=int, default=None)
    args = parser.parse_args()
    report = import_rows(load_rows(Path(args.csv), args.limit), args.apply)
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()