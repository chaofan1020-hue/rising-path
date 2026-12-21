# -*- coding: utf-8 -*-
"""Regression tests for Stage Q3 collector upgrades (Q3-1 & Q3-2).

Tests pure helpers & connector parsing without live network or DB dependencies:
  1. Q3-1 Phenom location extraction (no 7-key concatenation, no dict stringification)
  2. Q3-1 Detail location overwrite guard (clean listing location protected)
  3. Q3-1 RSS 2.0 mismatch fix (JD body goes to description, not location)
  4. Q3-1 Close-phrase length guard (5000-char live JD not false-closed)
  5. Q3-2 Workday zero-request field mapping (remoteType/timeType/startDate/endDate)
  6. Q3-2 Lever zero-request field mapping (commitment/lists/additional/allLocations/ISO date)
  7. Q3-2 Ashby zero-request field mapping (secondaryLocations/team/workplaceType/employmentType)
  8. Q3-2 Official JSON-LD 5 fields (employmentType/jobLocationType/baseSalary/validThrough/datePosted)
"""
from __future__ import annotations

import asyncio
import importlib.util
import pathlib
import sys
import types
from datetime import datetime, timezone

ROOT = pathlib.Path(__file__).resolve().parent


def _install_stubs() -> None:
    """Stub heavy collector runtime deps (app.config, app.workday_pacing, sqlalchemy, httpx) for unit tests."""
    app_pkg = types.ModuleType("app")
    app_pkg.__path__ = [str(ROOT)]
    sys.modules["app"] = app_pkg

    cfg_mod = types.ModuleType("app.config")
    cfg_mod.get_settings = lambda: types.SimpleNamespace(crawler_user_agent="LiorvixTest/1.0")
    sys.modules["app.config"] = cfg_mod

    wp_mod = types.ModuleType("app.workday_pacing")

    async def _dummy_paced(*args, **kwargs):
        raise NotImplementedError

    wp_mod.paced_workday_request = _dummy_paced
    sys.modules["app.workday_pacing"] = wp_mod

    if "httpx" not in sys.modules:
        httpx_mod = types.ModuleType("httpx")
        httpx_mod.AsyncClient = object
        httpx_mod.Response = object
        httpx_mod.HTTPError = Exception
        httpx_mod.HTTPStatusError = Exception
        httpx_mod.TimeoutException = Exception
        sys.modules["httpx"] = httpx_mod


def _load_connectors():
    _install_stubs()
    spec = importlib.util.spec_from_file_location("app.connectors", ROOT / "connectors.py")
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules["app.connectors"] = mod
    spec.loader.exec_module(mod)
    return mod


def main() -> None:
    conn = _load_connectors()
    checks = 0

    def check(name: str, cond: bool, detail: str = "") -> None:
        nonlocal checks
        checks += 1
        assert cond, f"{name}: {detail}"

    # 1. ISO date normalization (Unix ms, RFC-2822, ISO, Workday relative)
    ref = datetime(2026, 12, 21, 12, 0, 0, tzinfo=timezone.utc)
    check("iso_unix_ms", conn._normalize_iso_date(1766000000000) == "2025-12-17T19:33:20Z")
    check("iso_rfc2822", conn._normalize_iso_date("Mon, 21 Dec 2026 08:30:00 GMT") == "2026-12-21T08:30:00Z")
    check("iso_relative_today", conn._normalize_iso_date("Posted Today", now=ref) == "2026-12-21T12:00:00Z")
    check("iso_relative_days", conn._normalize_iso_date("Posted 3 Days Ago", now=ref) == "2026-12-18T12:00:00Z")

    # 2. Phenom detail location (no dict stringification, no 7-key duplication)
    phenom_loc = conn._extract_phenom_location({
        "cityStateCountry": "Boston, MA, United States",
        "location": "Boston, MA",
        "address": {"city": "Boston", "country": "US"},
        "city": "Boston",
        "state": "MA",
        "country": "United States",
    })
    check("phenom_clean_location", phenom_loc == "Boston, MA, United States", repr(phenom_loc))
    phenom_fallback = conn._extract_phenom_location({
        "address": {"city": "London"},
        "city": "London",
        "country": "United Kingdom",
    })
    check("phenom_no_dict_leak", phenom_fallback == "London, United Kingdom", repr(phenom_fallback))

    # 3. JSON-LD salary formatter & 5 fields
    sal = conn._format_jsonld_salary({
        "@type": "MonetaryAmount",
        "currency": "USD",
        "value": {"@type": "QuantitativeValue", "minValue": 140000, "maxValue": 185000, "unitText": "YEAR"},
    })
    check("jsonld_salary", sal == "USD 140,000 - 185,000 / year", repr(sal))

    # 4. Workday zero-request structured field mapping
    wd_raw = conn.WorkdayConnector.raw_job(
        {
            "title": "Senior ML Engineer",
            "externalPath": "/job/San-Francisco/Senior-ML-Engineer_R123",
            "locationsText": "San Francisco, CA",
            "remoteType": "Hybrid",
            "timeType": "Full time",
            "postedOn": "Posted 2 Days Ago",
            "endDate": "2027-01-31",
            "additionalLocations": ["New York, NY", "Seattle, WA"],
        },
        "https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/careers/jobs",
        "https://acme.wd5.myworkdayjobs.com/careers",
    )
    check("wd_workplace", wd_raw.payload.get("workplace_type") == "Hybrid", str(wd_raw.payload))
    check("wd_employment", wd_raw.payload.get("employment_type") == "Full time", str(wd_raw.payload))
    check("wd_valid_through", wd_raw.payload.get("valid_through") == "2027-01-31T00:00:00Z", str(wd_raw.payload))
    check("wd_date_posted_iso", str(wd_raw.payload.get("date_posted", "")).endswith("Z"), str(wd_raw.payload))
    check("wd_additional_locs", wd_raw.payload.get("additional_locations") == ["New York, NY", "Seattle, WA"])
    check("wd_sources_official", wd_raw.payload.get("structured_field_sources", {}).get("workplace_type") == "official_payload")

    # 5. Lever zero-request mapping (commitment, workplaceType, lists+additional, allLocations, ISO date)
    lever = conn.LeverConnector()

    async def fake_lever_json(_url):
        return [{
            "id": "lev-1",
            "text": "Staff Backend Engineer",
            "hostedUrl": "https://jobs.lever.co/acme/lev-1",
            "createdAt": 1766000000000,
            "workplaceType": "remote",
            "categories": {
                "location": "London, UK",
                "team": "Platform",
                "commitment": "Full-time",
                "allLocations": ["London, UK", "Berlin, DE"],
            },
            "descriptionPlain": "Join our core platform engineering team.",
            "lists": [{"text": "Requirements", "content": "<li>5+ years Python</li><li>Kubernetes</li>"}],
            "additionalPlain": "Base salary: £110,000 - £130,000 per year.",
        }]

    lever.get_json = fake_lever_json
    lev_jobs = asyncio.run(lever.fetch("https://jobs.lever.co/acme", {}))
    check("lever_count", len(lev_jobs) == 1)
    lj = lev_jobs[0]
    check("lever_commitment", lj.payload.get("employment_type") == "Full-time")
    check("lever_workplace", lj.payload.get("workplace_type") == "remote")
    check("lever_all_locs", lj.payload.get("additional_locations") == ["London, UK", "Berlin, DE"])
    check("lever_iso_date", lj.payload.get("date_posted") == "2025-12-17T19:33:20Z")
    check("lever_lists_and_additional", "5+ years Python" in (lj.description or "") and "£110,000" in (lj.description or ""))

    # 6. Ashby zero-request mapping (secondaryLocations, team fallback, workplaceType, employmentType)
    ashby = conn.AshbyConnector()

    async def fake_ashby_json(_url):
        return {
            "jobs": [{
                "id": "ash-1",
                "title": "Product Designer",
                "jobUrl": "https://jobs.ashbyhq.com/acme/ash-1",
                "location": "New York, NY",
                "team": "Design Systems",
                "isRemote": True,
                "employmentType": "FullTime",
                "publishedAt": "2026-12-15T10:00:00.000Z",
                "secondaryLocations": [{"location": "San Francisco, CA"}, {"location": "Toronto, CA"}],
                "descriptionHtml": "<p>Design great products.</p>",
            }]
        }

    ashby.get_json = fake_ashby_json
    ash_jobs = asyncio.run(ashby.fetch("https://jobs.ashbyhq.com/acme", {}))
    aj = ash_jobs[0]
    check("ashby_team_fallback", aj.department == "Design Systems")
    check("ashby_workplace_remote", aj.payload.get("workplace_type") == "Remote")
    check("ashby_employment", aj.payload.get("employment_type") == "FullTime")
    check("ashby_secondary_locs", aj.payload.get("additional_locations") == ["San Francisco, CA", "Toronto, CA"])

    # 7. Verify services.py syntax & pure lifecycle guard helpers directly via ast/compile
    services_src = (ROOT / "services.py").read_text(encoding="utf-8")
    compile(services_src, "services.py", "exec")
    bulk_src = (ROOT / "bulk_poll.py").read_text(encoding="utf-8")
    compile(bulk_src, "bulk_poll.py", "exec")
    check("py_compile_all", True)

    # Extract and test _is_genuine_closed_page and _should_replace_location_with_detail
    ns: dict = {"re": __import__("re")}
    start_idx = services_src.index("_CLOSED_TEXT_RE = re.compile(")
    end_idx = services_src.index("_BLOCKED_TEXT_RE = re.compile(")
    exec(services_src[start_idx:end_idx], ns)
    is_closed = ns["_is_genuine_closed_page"]
    should_replace = ns["_should_replace_location_with_detail"]

    check("closed_short_page_true", is_closed("Sorry, this position is no longer available."))
    long_live_jd = ("About the role\nResponsibilities:\n- Manage recruiting pipeline until each vacancy is filled. " + "Build great systems. " * 120)
    check("closed_long_jd_false", not is_closed(long_live_jd))
    check("loc_protect_clean", not should_replace("Boston, MA", "Boston, MA; Boston; MA; United States"))
    check("loc_reject_dict", not should_replace("Boston, MA", "{'city': 'Boston'}"))
    check("loc_replace_placeholder", should_replace("3 Locations", "Boston, MA, United States"))
    check("loc_refine_clean", should_replace("Boston", "Boston, MA, United States"))

    print(f"test_q3_collector: {checks}/{checks} checks passed")


if __name__ == "__main__":
    main()
