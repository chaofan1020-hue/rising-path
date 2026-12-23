"""Unit tests for Stage X2-3 (E5) European ATS adapters: Teamtailor, Recruitee, Breezy."""

from __future__ import annotations

import asyncio
import importlib
import sys
import types
from pathlib import Path
from unittest.mock import AsyncMock, patch

COLLECTOR_DIR = Path(__file__).resolve().parent
if str(COLLECTOR_DIR) not in sys.path:
    sys.path.insert(0, str(COLLECTOR_DIR))

# Stub lightweight package `app` so connectors.py / bulk_poll.py import cleanly without DB/Redis.
app_pkg = types.ModuleType("app")
app_pkg.__path__ = [str(COLLECTOR_DIR)]
sys.modules.setdefault("app", app_pkg)

if "app.config" not in sys.modules:
    cfg_mod = types.ModuleType("app.config")

    class _Settings:
        crawler_user_agent = "LiorvixTestBot/1.0"
        redis_url = "redis://localhost:6379/0"

    cfg_mod.get_settings = lambda: _Settings()
    sys.modules["app.config"] = cfg_mod

if "app.workday_pacing" not in sys.modules:
    wp_mod = types.ModuleType("app.workday_pacing")
    wp_mod.paced_workday_request = None
    sys.modules["app.workday_pacing"] = wp_mod

if "app.database" not in sys.modules:
    db_mod = types.ModuleType("app.database")
    db_mod.SessionLocal = None
    sys.modules["app.database"] = db_mod

if "app.models" not in sys.modules:
    m_mod = types.ModuleType("app.models")
    for cls_name in ("AtsBoard", "BoardPollRun", "Company", "Job"):
        setattr(m_mod, cls_name, type(cls_name, (), {}))
    sys.modules["app.models"] = m_mod

if "app.services" not in sys.modules:
    svc_mod = types.ModuleType("app.services")
    svc_mod.upsert_job = lambda *a, **kw: (None, False)
    sys.modules["app.services"] = svc_mod

if "httpx" not in sys.modules:
    httpx_mod = types.ModuleType("httpx")

    class _DummyAsyncClient:
        def __init__(self, *a, **kw):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

    httpx_mod.AsyncClient = _DummyAsyncClient
    httpx_mod.HTTPError = Exception
    sys.modules["httpx"] = httpx_mod

if "redis" not in sys.modules:
    r_mod = types.ModuleType("redis")
    r_mod.Redis = object
    r_exc = types.ModuleType("redis.exceptions")
    r_exc.LockError = Exception
    r_mod.exceptions = r_exc
    sys.modules["redis"] = r_mod
    sys.modules["redis.exceptions"] = r_exc

if "sqlalchemy" not in sys.modules:
    sa_mod = types.ModuleType("sqlalchemy")
    sa_mod.case = lambda *a, **kw: None
    sa_mod.select = lambda *a, **kw: None
    sa_mod.text = lambda *a, **kw: None
    sys.modules["sqlalchemy"] = sa_mod

connectors = importlib.import_module("app.connectors")
bulk_poll = importlib.import_module("app.bulk_poll")


def test_connector_registry_includes_x2_vendors() -> None:
    assert isinstance(connectors.get_connector("teamtailor"), connectors.TeamtailorConnector)
    assert isinstance(connectors.get_connector("recruitee"), connectors.RecruiteeConnector)
    assert isinstance(connectors.get_connector("breezy"), connectors.BreezyConnector)


def test_teamtailor_parsing_and_pagination() -> None:
    page1 = {
        "version": "https://jsonfeed.org/version/1.1",
        "title": "Storytel",
        "next_url": "https://storytel.teamtailor.com/jobs.json?page=2&per_page=100",
        "items": [
            {
                "id": "uuid-1",
                "title": "Senior Backend Engineer",
                "url": "https://jobs.storytel.com/jobs/8906025-senior-backend-engineer",
                "date_published": "2026-12-17T16:06:17+01:00",
                "content_html": "<p>Fallback content</p>",
                "_jobposting": {
                    "@type": "JobPosting",
                    "identifier": {"value": "8906025"},
                    "title": "Senior Backend Engineer",
                    "description": "<p>Build streaming systems across Sweden &amp; Europe. " + ("x" * 350) + "</p>",
                    "datePosted": "2026-12-17T16:06:17+01:00",
                    "validThrough": "2027-01-31T23:59:59+01:00",
                    "employmentType": "FULL_TIME",
                    "jobLocationType": "TELECOMMUTE",
                    "baseSalary": {
                        "currency": "SEK",
                        "value": {"minValue": "65000", "maxValue": "80000", "unitText": "MONTH"},
                    },
                    "jobLocation": [
                        {"address": {"addressLocality": "Stockholm", "addressRegion": "Stockholm", "addressCountry": "SE"}},
                        {"address": {"addressLocality": "Copenhagen", "addressCountry": "DK"}},
                    ],
                },
            }
        ],
    }
    page2 = {
        "version": "https://jsonfeed.org/version/1.1",
        "title": "Storytel",
        "next_url": None,
        "items": [
            {
                "id": "uuid-2",
                "title": "Product Designer",
                "url": "https://jobs.storytel.com/jobs/8906026-product-designer",
                "date_published": "2026-12-18T10:00:00Z",
                "content_html": "<p>Design great audiobook flows.</p>",
                "_jobposting": {
                    "@type": "JobPosting",
                    "identifier": {"value": "8906026"},
                    "employmentType": "PART_TIME",
                    "jobLocation": {"address": {"addressLocality": "London", "addressCountry": "GB"}},
                },
            }
        ],
    }

    conn = connectors.TeamtailorConnector()
    mock_get = AsyncMock(side_effect=[page1, page2])
    with patch.object(conn, "get_json", mock_get):
        jobs = asyncio.run(conn.fetch("https://storytel.teamtailor.com/jobs", {"slug": "storytel"}))

    assert len(jobs) == 2
    j1, j2 = jobs[0], jobs[1]
    assert j1.external_job_id == "8906025"
    assert j1.location == "Stockholm, SE"
    assert j1.payload["additional_locations"] == ["Copenhagen, DK"]
    assert j1.payload["date_posted"] == "2026-12-17T15:06:17Z"
    assert j1.payload["valid_through"] == "2027-01-31T22:59:59Z"
    assert j1.payload["employment_type"] == "Full-time"
    assert j1.payload["workplace_type"] == "Remote"
    assert j1.payload["salary_range"] == "SEK 65,000 - 80,000 / month"
    assert j1.payload["detail_status"] == "fetched_json"
    assert j1.payload["source_complete"] is True
    assert j1.payload["structured_field_sources"]["valid_through"] == "official_payload"

    # Zero fabrication when workplace/salary/deadline absent on job 2
    assert j2.external_job_id == "8906026"
    assert j2.location == "London, GB"
    assert j2.payload["employment_type"] == "Part-time"
    assert "workplace_type" not in j2.payload
    assert "salary_range" not in j2.payload
    assert "valid_through" not in j2.payload


def test_teamtailor_empty_board_returns_empty_list() -> None:
    conn = connectors.TeamtailorConnector()
    with patch.object(conn, "get_json", AsyncMock(return_value={"title": "EmptyCo", "items": []})):
        jobs = asyncio.run(conn.fetch("https://emptyco.teamtailor.com/jobs", {"slug": "emptyco"}))
    assert jobs == []


def test_recruitee_parsing_filters_unpublished_and_maps_structured_fields() -> None:
    sample = {
        "offers": [
            {
                "id": 2886351,
                "status": "published",
                "title": "Senior Data Engineer",
                "careers_url": "https://acme-eu.recruitee.com/o/senior-data-engineer",
                "careers_apply_url": "https://acme-eu.recruitee.com/o/senior-data-engineer/c/new",
                "department": "Data Platform",
                "city": "Amsterdam",
                "state_name": "North Holland",
                "country": "Netherlands",
                "country_code": "NL",
                "locations": [
                    {"city": "Amsterdam", "state_name": "North Holland", "country": "Netherlands"},
                    {"city": "Berlin", "state_name": "Berlin", "country": "Germany"},
                ],
                "remote": False,
                "hybrid": True,
                "on_site": False,
                "employment_type_code": "fulltime_permanent",
                "experience_code": "senior_level",
                "salary": {"min": "75000", "max": "95000", "period": "year", "currency": "EUR"},
                "published_at": "2026-12-21 16:27:34 UTC",
                "close_at": "2027-02-01T12:00:00Z",
                "description": "<p>Build European analytics pipelines. " + ("a" * 320) + "</p>",
                "requirements": "<ul><li>5+ years Python &amp; SQL</li></ul>",
            },
            {
                "id": 9999999,
                "status": "closed",
                "title": "Closed Role Should Be Ignored",
                "careers_url": "https://acme-eu.recruitee.com/o/closed",
            },
            {
                "id": 2886352,
                "status": "published",
                "title": "Summer Intern",
                "careers_url": "https://acme-eu.recruitee.com/o/summer-intern",
                "city": "Munich",
                "country": "Germany",
                "remote": False,
                "hybrid": False,
                "on_site": False,
                "employment_type_code": "internship",
                "experience_code": "student",
                "salary": None,
                "published_at": "2026-12-20 09:00:00 UTC",
                "close_at": None,
                "description": "<p>Join our summer internship program.</p>",
                "requirements": None,
            },
        ]
    }
    conn = connectors.RecruiteeConnector()
    with patch.object(conn, "get_json", AsyncMock(return_value=sample)):
        jobs = asyncio.run(conn.fetch("https://acme-eu.recruitee.com/", {"slug": "acme-eu"}))

    assert len(jobs) == 2
    j1, j2 = jobs[0], jobs[1]
    assert j1.external_job_id == "2886351"
    assert j1.location == "Amsterdam, North Holland, Netherlands"
    assert j1.payload["additional_locations"] == ["Berlin, Germany"]
    assert j1.department == "Data Platform"
    assert j1.payload["workplace_type"] == "Hybrid"
    assert j1.payload["employment_type"] == "Full-time"
    assert j1.payload["experience_level"] == "Senior"
    assert j1.payload["salary_range"] == "EUR 75,000 - 95,000 / year"
    assert j1.payload["valid_through"] == "2027-02-01T12:00:00Z"
    assert j1.payload["date_posted"] == "2026-12-21T16:27:34Z"
    assert "Requirements" in (j1.description or "") and "5+ years Python & SQL" in (j1.description or "")

    # Job 2: all workplace booleans false -> workplace_type MUST be absent (never fabricated)
    assert j2.external_job_id == "2886352"
    assert j2.payload["employment_type"] == "Internship"
    assert j2.payload["experience_level"] == "Entry-level"
    assert "workplace_type" not in j2.payload
    assert "salary_range" not in j2.payload
    assert "valid_through" not in j2.payload


def test_breezy_listing_and_delta_detail_hydration() -> None:
    listing = [
        {
            "id": "8ca2ce31e847",
            "friendly_id": "8ca2ce31e847-platform-engineer",
            "name": "Platform Engineer",
            "url": "https://acmecorp.breezy.hr/p/8ca2ce31e847-platform-engineer",
            "published_date": "2026-12-19T14:41:29.708Z",
            "type": {"id": "fullTime", "name": "Full-Time"},
            "location": {
                "country": {"name": "United Kingdom", "id": "GB"},
                "state": {"id": "ENG", "name": "England"},
                "city": "London",
                "name": "London, UK",
                "is_remote": True,
            },
            "locations": [
                {"country": {"name": "United Kingdom", "id": "GB"}, "city": "London"},
                {"country": {"name": "Ireland", "id": "IE"}, "city": "Dublin"},
            ],
            "department": "Engineering",
            "salary": "£80,000 – £100,000 / year",
            "company": {"name": "Acme Corp"},
        },
        {
            "id": "9999aaaa0000",
            "friendly_id": "9999aaaa0000-designer",
            "name": "Product Designer",
            "url": "https://acmecorp.breezy.hr/p/9999aaaa0000-designer",
            "published_date": "2026-12-18T10:00:00Z",
            "type": {"id": "contract", "name": "Contract"},
            "location": {"country": {"name": "Australia", "id": "AU"}, "city": "Sydney", "is_remote": False},
            "locations": [],
            "department": None,
            "salary": "",
        },
    ]
    conn = connectors.BreezyConnector()
    with patch.object(conn, "get_json", AsyncMock(return_value=listing)):
        jobs = asyncio.run(conn.fetch("https://acmecorp.breezy.hr/", {"slug": "acmecorp"}))

    assert len(jobs) == 2
    j1, j2 = jobs[0], jobs[1]
    assert j1.external_job_id == "8ca2ce31e847"
    assert j1.location == "London, ENG, United Kingdom"
    assert j1.payload["additional_locations"] == ["London, United Kingdom", "Dublin, Ireland"]
    assert j1.payload["workplace_type"] == "Remote"
    assert j1.payload["employment_type"] == "Full-Time"
    assert j1.payload["salary_range"] == "£80,000 – £100,000 / year"
    assert j1.description is None  # list-only before delta hydration

    assert j2.location == "Sydney, Australia"
    assert "workplace_type" not in j2.payload  # is_remote=False must NOT guess On-site
    assert "salary_range" not in j2.payload

    # Delta detail hydration via fetch_public_detail
    fake_desc = "Own Kubernetes infrastructure across UK and EU. " + ("z" * 350)
    fake_meta = {
        "detail_status": "fetched_jsonld",
        "valid_through": "2027-03-01T00:00:00Z",
        "structured_field_sources": {"valid_through": "official_payload"},
    }
    with patch.object(connectors, "fetch_public_detail", AsyncMock(return_value=(fake_desc, fake_meta))):
        hydrated = asyncio.run(conn.fetch_job_details([j1], concurrency=2))
    assert "8ca2ce31e847" in hydrated
    h1 = hydrated["8ca2ce31e847"]
    assert h1.description == fake_desc
    assert h1.payload["valid_through"] == "2027-03-01T00:00:00Z"
    assert h1.payload["detail_status"] == "fetched_json"
    assert h1.payload["structured_field_sources"]["description"] == "official_description"


def test_bulk_poll_wiring_for_x2_vendors() -> None:
    for vendor in ("teamtailor", "recruitee", "breezy"):
        assert vendor in bulk_poll.VENDOR_BASE
        assert vendor in bulk_poll.VENDOR_SPACING
        assert vendor in bulk_poll.VENDOR_AGGREGATE_SPACING
        assert vendor in bulk_poll.ETAG_VENDORS
        fake_board = types.SimpleNamespace(vendor=vendor, token="demo-co")
        url, cfg = bulk_poll._board_source(fake_board, fetch_content=False)
        assert "demo-co" in url
        assert cfg == {"slug": "demo-co"}
        assert bulk_poll.vendor_start_spacing(vendor, shard_count=3) > 0

    assert bulk_poll._use_breezy_delta(types.SimpleNamespace(vendor="breezy"), enabled=True) is True
    assert bulk_poll._use_breezy_delta(types.SimpleNamespace(vendor="breezy"), enabled=False) is False
    assert bulk_poll._use_breezy_delta(types.SimpleNamespace(vendor="teamtailor"), enabled=True) is False


def test_teamtailor_strips_leaked_html_in_location() -> None:
    primary, extra = connectors.TeamtailorConnector._parse_locations([
        {
            "address": {
                "addressLocality": 'Resende</span> - <span class="region">RJ',
                "addressRegion": "BR",
                "addressCountry": "Brazil &amp; LatAm",
            }
        }
    ])
    assert primary == "Resende - RJ, BR, Brazil & LatAm", primary
    assert extra == []


if __name__ == "__main__":
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_") and callable(v)]
    for fn in tests:
        fn()
        print(f"PASS: {fn.__name__}")
    print(f"ALL {len(tests)}/{len(tests)} PASSED")
