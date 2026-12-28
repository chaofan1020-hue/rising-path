"""Unit tests for Stage U8-2 new official ATS bulk channels:
Personio, Workable, Pinpoint, Rippling, HERP Hire, and SmartRecruiters Bulk.
"""

from __future__ import annotations

import asyncio
import importlib
import json
import sys
import types
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

COLLECTOR_DIR = Path(__file__).resolve().parent
if str(COLLECTOR_DIR) not in sys.path:
    sys.path.insert(0, str(COLLECTOR_DIR))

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


def test_connector_registry_includes_u8_2_vendors() -> None:
    assert isinstance(connectors.get_connector("personio"), connectors.PersonioConnector)
    assert isinstance(connectors.get_connector("workable"), connectors.WorkableConnector)
    assert isinstance(connectors.get_connector("pinpoint"), connectors.PinpointConnector)
    assert isinstance(connectors.get_connector("rippling"), connectors.RipplingConnector)
    assert isinstance(connectors.get_connector("herp"), connectors.HerpConnector)
    assert isinstance(connectors.get_connector("smartrecruiters"), connectors.SmartRecruitersConnector)


def test_personio_bilingual_xml_fallback_and_structured_fields() -> None:
    bare_xml = """<?xml version="1.0" encoding="UTF-8"?>
    <workzag-jobs>
      <position>
        <id>2919702</id>
        <subcompany>Personio SE &amp; Co. KG</subcompany>
        <office>Munich</office>
        <additionalOffices><office>Berlin</office><office>Zurich</office></additionalOffices>
        <department>Engineering</department>
        <name>Backend Engineer (f/m/d)</name>
        <jobDescriptions />
        <employmentType>permanent</employmentType>
        <seniority>entry-level</seniority>
        <schedule>full-time</schedule>
        <createdAt>2026-12-03T10:48:46+00:00</createdAt>
        <applyUrl>https://personio.jobs.personio.de/job/2919702</applyUrl>
      </position>
      <position>
        <id>2919703</id>
        <office>Munich</office>
        <department>Product</department>
        <name>Working Student Product</name>
        <jobDescriptions />
        <employmentType>working_student</employmentType>
        <seniority>student</seniority>
        <schedule>part-time</schedule>
        <createdAt>2026-12-04T09:00:00+00:00</createdAt>
      </position>
    </workzag-jobs>
    """
    en_xml = """<?xml version="1.0" encoding="UTF-8"?>
    <workzag-jobs>
      <position>
        <id>2919702</id>
        <jobDescriptions>
          <jobDescription>
            <name>The Role</name>
            <value>&lt;p&gt;Build scalable HR software in Munich. """ + ("x" * 320) + """&lt;/p&gt;</value>
          </jobDescription>
        </jobDescriptions>
      </position>
      <position>
        <id>2919703</id>
        <jobDescriptions>
          <jobDescription>
            <name>Overview</name>
            <value>&lt;p&gt;Support product discovery &amp;amp; analytics.&lt;/p&gt;</value>
          </jobDescription>
        </jobDescriptions>
      </position>
    </workzag-jobs>
    """
    conn = connectors.PersonioConnector()
    mock_get_text = AsyncMock(side_effect=[bare_xml, en_xml])
    with patch.object(conn, "get_text", mock_get_text):
        jobs = asyncio.run(conn.fetch("https://personio.jobs.personio.de/", {"slug": "personio"}))

    assert mock_get_text.call_count == 2
    assert len(jobs) == 2
    j1, j2 = jobs[0], jobs[1]
    assert j1.external_job_id == "2919702"
    assert j1.location == "Munich"
    assert j1.payload["additional_locations"] == ["Berlin", "Zurich"]
    assert j1.payload["employment_type"] == "Full-time"
    assert j1.payload["experience_level"] == "Entry-level"
    assert j1.payload["date_posted"] == "2026-12-03T10:48:46Z"
    assert j1.payload["detail_status"] == "fetched_json"
    assert "The Role" in (j1.description or "") and "scalable HR software" in (j1.description or "")

    assert j2.external_job_id == "2919703"
    assert j2.url == "https://personio.jobs.personio.de/job/2919703"
    assert j2.payload["employment_type"] == "Part-time"
    assert j2.payload["experience_level"] == "Entry-level"


def test_personio_empty_feed_returns_empty_list() -> None:
    conn = connectors.PersonioConnector()
    with patch.object(conn, "get_text", AsyncMock(return_value="<workzag-jobs></workzag-jobs>")):
        jobs = asyncio.run(conn.fetch("https://empty.jobs.personio.de/", {"slug": "empty"}))
    assert jobs == []


def test_workable_widget_parsing_and_zero_fabrication() -> None:
    sample = {
        "name": "Kahoot!",
        "jobs": [
            {
                "title": "Senior Backend Engineer",
                "shortcode": "7A449880BD",
                "employment_type": "Full-time",
                "telecommuting": True,
                "department": "Engineering",
                "url": "https://apply.workable.com/kahoot/j/7A449880BD/",
                "application_url": "https://apply.workable.com/kahoot/j/7A449880BD/apply/",
                "published_on": "2026-12-23",
                "country": "Norway",
                "city": "Oslo",
                "state": "Oslo",
                "experience": "Mid-Senior level",
                "education": "Bachelor's Degree",
                "locations": [
                    {"country": "Norway", "city": "Oslo", "region": "Oslo"},
                    {"country": "Denmark", "city": "Copenhagen", "region": "Capital Region"},
                ],
                "description": "<p>Build learning games for millions. " + ("a" * 340) + "</p>",
            },
            {
                "title": "Product Intern",
                "shortcode": "99AA88BBCC",
                "employment_type": "Internship",
                "telecommuting": False,
                "department": "Product",
                "url": "https://apply.workable.com/kahoot/j/99AA88BBCC/",
                "published_on": "2026-12-20",
                "country": "United Kingdom",
                "city": "London",
                "locations": [],
                "description": "<p>Summer product internship in London.</p>",
            },
        ],
    }
    conn = connectors.WorkableConnector()
    with patch.object(conn, "get_json", AsyncMock(return_value=sample)):
        jobs = asyncio.run(conn.fetch("https://apply.workable.com/kahoot/", {"slug": "kahoot"}))

    assert len(jobs) == 2
    j1, j2 = jobs[0], jobs[1]
    assert j1.external_job_id == "7A449880BD"
    assert j1.location == "Oslo, Norway"
    assert j1.payload["additional_locations"] == ["Copenhagen, Capital Region, Denmark"]
    assert j1.payload["workplace_type"] == "Remote"
    assert j1.payload["employment_type"] == "Full-time"
    assert j1.payload["date_posted"] == "2026-12-23T00:00:00Z"
    assert j1.payload["detail_status"] == "fetched_json"

    # telecommuting=False must NOT fabricate On-site
    assert j2.external_job_id == "99AA88BBCC"
    assert j2.location == "London, United Kingdom"
    assert j2.payload["employment_type"] == "Internship"
    assert "workplace_type" not in j2.payload


def test_pinpoint_parsing_and_demo_sandbox_rejection() -> None:
    sample = {
        "data": [
            {
                "id": "55001",
                "title": "Staff ML Engineer",
                "url": "https://realco.pinpointhq.com/en/postings/uuid-1",
                "description": "<p>Design energy forecasting models. " + ("m" * 320) + "</p>",
                "key_responsibilities": "<ul><li>Train models</li></ul>",
                "key_responsibilities_header": "Key Responsibilities",
                "benefits": "<p>Equity &amp; pension</p>",
                "benefits_header": "Benefits",
                "compensation": "Competitive",
                "compensation_minimum": 95000,
                "compensation_maximum": 120000,
                "compensation_currency": "GBP",
                "compensation_frequency": "yearly",
                "compensation_visible": True,
                "deadline_at": "2027-02-15T23:59:59Z",
                "employment_type": "full_time",
                "employment_type_text": "Full Time",
                "workplace_type": "hybrid",
                "job": {"department": {"name": "AI Research"}, "division": {"name": "Core"}},
                "location": {"city": "London", "province": "England", "name": "London HQ"},
            },
            {
                "id": "55002",
                "title": "Graduate Analyst",
                "path": "/en/postings/uuid-2",
                "description": "<p>Join our graduate scheme in Zurich.</p>",
                "compensation": "Competitive",
                "compensation_minimum": None,
                "compensation_maximum": None,
                "compensation_currency": None,
                "compensation_visible": True,
                "employment_type": "full_time",
                "workplace_type": "onsite",
                "job": {"department": {"name": "Finance"}, "division": {"name": "EMEA"}},
                "location": {"city": None, "province": None, "name": "Zurich, Switzerland"},
            },
            {
                "id": "99999",
                "title": "Demo Hooli Role",
                "description": "<div>Wayfarers lumbersexual disrupt chia mustache flexitarian.</div>",
                "job": {"division": {"name": "Hooli"}},
            },
        ]
    }
    conn = connectors.PinpointConnector()
    with patch.object(conn, "get_json", AsyncMock(return_value=sample)):
        jobs = asyncio.run(conn.fetch("https://realco.pinpointhq.com/", {"slug": "realco"}))

    assert len(jobs) == 2
    j1, j2 = jobs[0], jobs[1]
    assert j1.external_job_id == "55001"
    assert j1.department == "AI Research"
    assert j1.payload["workplace_type"] == "Hybrid"
    assert j1.payload["employment_type"] == "Full-time"
    assert j1.payload["salary_range"] == "GBP 95,000 - 120,000 / yearly"
    assert j1.payload["valid_through"] == "2027-02-15T23:59:59Z"
    assert "Key Responsibilities" in (j1.description or "") and "Benefits" in (j1.description or "")

    # "Competitive" without numbers must NOT emit salary_range
    assert j2.external_job_id == "55002"
    assert j2.location == "Zurich, Switzerland"
    assert j2.url == "https://realco.pinpointhq.com/en/postings/uuid-2"
    assert "salary_range" not in j2.payload


def test_rippling_pagination_and_delta_detail_hydration() -> None:
    page1 = {
        "page": 1,
        "pageSize": 1,
        "totalItems": 2,
        "totalPages": 2,
        "items": [
            {
                "id": "uuid-r1",
                "name": "Staff Distributed Systems Engineer",
                "url": "https://ats.rippling.com/rippling/jobs/uuid-r1",
                "department": {"name": "Engineering", "displayName": "Engineering"},
                "locations": [
                    {"city": "San Francisco", "stateCode": "CA", "state": "California", "country": "United States", "workplaceType": "HYBRID"},
                    {"city": "London", "country": "United Kingdom", "workplaceType": "HYBRID"},
                ],
            }
        ],
    }
    page2 = {
        "page": 2,
        "pageSize": 1,
        "totalItems": 2,
        "totalPages": 2,
        "items": [
            {
                "id": "uuid-r2",
                "name": "Software Engineer Intern",
                "url": "https://ats.rippling.com/rippling/jobs/uuid-r2",
                "department": {"name": "Core"},
                "locations": [{"city": "Dublin", "country": "Ireland", "workplaceType": "ON_SITE"}],
            }
        ],
    }
    conn = connectors.RipplingConnector()
    with patch.object(conn, "get_json", AsyncMock(side_effect=[page1, page2])):
        jobs = asyncio.run(conn.fetch("https://ats.rippling.com/rippling/jobs", {"slug": "rippling", "page_size": 1}))

    assert len(jobs) == 2
    j1 = jobs[0]
    assert j1.external_job_id == "uuid-r1"
    assert j1.location == "San Francisco, CA, United States"
    assert j1.payload["additional_locations"] == ["London, United Kingdom"]
    assert j1.payload["workplace_type"] == "Hybrid"
    assert j1.description is None

    # Delta detail hydration
    detail_json = {
        "uuid": "uuid-r1",
        "name": "Staff Distributed Systems Engineer",
        "url": "https://ats.rippling.com/rippling/jobs/uuid-r1",
        "createdOn": "2026-12-10T12:00:00-08:00",
        "employmentType": {"label": "SALARIED_FT", "id": "Salaried, full-time"},
        "payRangeDetails": [
            {"location": "US Tier 1", "currency": "USD", "frequency": "YEAR", "rangeStart": 210000.0, "rangeEnd": 290000.0}
        ],
        "description": {
            "company": "<p>About Rippling.</p>",
            "role": "<p>Build global workforce infrastructure. " + ("r" * 340) + "</p>",
        },
    }

    class _FakeResp:
        status_code = 200
        def raise_for_status(self): pass
        def json(self): return detail_json

    class _FakeClient:
        def __init__(self, *a, **kw): pass
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def get(self, url): return _FakeResp()

    with patch.object(connectors.httpx, "AsyncClient", _FakeClient):
        hydrated = asyncio.run(conn.fetch_job_details([j1], concurrency=2))

    assert "uuid-r1" in hydrated
    h1 = hydrated["uuid-r1"]
    assert h1.payload["date_posted"] == "2026-12-10T20:00:00Z"
    assert h1.payload["employment_type"] == "Full-time"
    assert h1.payload["salary_range"] == "USD 210,000 - 290,000 / year"
    assert h1.payload["detail_status"] == "fetched_json"
    assert "global workforce infrastructure" in (h1.description or "")


def test_herp_listing_filters_casual_chat_and_hydrates_jsonld() -> None:
    listing_html = """
    <html><body>
      <a href="/v1/smartbank/CasualChat01">カジュアル面談（オープンポジション）</a>
      <a href="/v1/smartbank/SreRole00001"><span>SREエンジニア</span></a>
      <a href="/v1/smartbank/InternRole02">学生インターン（ソフトウェアエンジニア）</a>
    </body></html>
    """
    detail_html = """
    <html><head>
    <script type="application/ld+json">
    {
      "@context": "https://schema.org/",
      "@type": "JobPosting",
      "title": "SREエンジニア",
      "description": "<h2>仕事概要</h2><p>Build reliable\\u0000 Japanese FinTech systems. """ + ("j" * 320) + """</p>",
      "datePosted": "2026-12-15T06:00:00.000Z",
      "employmentType": "FULL_TIME",
      "jobLocationType": "TELECOMMUTE",
      "jobLocation": {"@type": "Place", "address": {"@type": "PostalAddress", "addressLocality": "Tokyo", "addressCountry": "JP"}}
    }
    </script>
    </head></html>
    """
    conn = connectors.HerpConnector()
    with patch.object(conn, "get_text", AsyncMock(return_value=listing_html)):
        jobs = asyncio.run(conn.fetch("https://herp.careers/v1/smartbank", {"slug": "smartbank"}))

    assert len(jobs) == 2
    assert {j.external_job_id for j in jobs} == {"SreRole00001", "InternRole02"}
    assert jobs[0].location == "Japan"

    class _FakeResp:
        status_code = 200
        text = detail_html
        def raise_for_status(self): pass

    class _FakeClient:
        def __init__(self, *a, **kw): pass
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def get(self, url): return _FakeResp()

    with patch.object(connectors.httpx, "AsyncClient", _FakeClient):
        hydrated = asyncio.run(conn.fetch_job_details([jobs[0]], concurrency=2))

    assert "SreRole00001" in hydrated
    h = hydrated["SreRole00001"]
    assert h.location == "Tokyo, JP"
    assert h.payload["date_posted"] == "2026-12-15T06:00:00Z"
    assert h.payload["employment_type"] == "Full-time"
    assert h.payload["workplace_type"] == "Remote"
    assert h.payload["detail_status"] == "fetched_json"
    assert "\x00" not in (h.description or "")


def test_smartrecruiters_batch_fetch_job_details() -> None:
    raw = connectors.RawJob(
        "744000012345",
        "Senior Engineer",
        "https://jobs.smartrecruiters.com/BoschGroup/744000012345",
        "Stuttgart, Germany",
        "Engineering",
        None,
        {"company_identifier": "BoschGroup"},
    )
    hydrated_raw = connectors.RawJob(
        "744000012345",
        "Senior Engineer",
        "https://jobs.smartrecruiters.com/BoschGroup/744000012345",
        "Stuttgart, Germany",
        "Engineering",
        "Job Description\nOwn autonomous mobility platforms across Europe. " + ("b" * 340),
        {"company_identifier": "BoschGroup", "employment_type": "Full-time", "workplace_type": "Hybrid"},
    )
    conn = connectors.SmartRecruitersConnector()
    with patch.object(conn, "fetch_detail", AsyncMock(return_value=hydrated_raw)):
        out = asyncio.run(conn.fetch_job_details([raw], concurrency=2))
    assert "744000012345" in out
    assert out["744000012345"].payload["detail_status"] == "fetched_json"
    assert out["744000012345"].payload["structured_field_sources"]["description"] == "official_description"


def test_bulk_poll_wiring_for_u8_2_vendors() -> None:
    for vendor in ("personio", "workable", "pinpoint", "rippling", "herp", "smartrecruiters"):
        assert vendor in bulk_poll.VENDOR_BASE
        assert vendor in bulk_poll.VENDOR_SPACING
        assert vendor in bulk_poll.VENDOR_AGGREGATE_SPACING
        fake_board = types.SimpleNamespace(vendor=vendor, token="demo-co")
        url, cfg = bulk_poll._board_source(fake_board, fetch_content=False)
        assert "demo-co" in url
        assert bulk_poll.vendor_start_spacing(vendor, shard_count=3) > 0
        if vendor == "smartrecruiters":
            assert cfg == {"company_identifier": "demo-co"}
        else:
            assert cfg == {"slug": "demo-co"}

    for vendor in ("personio", "pinpoint", "smartrecruiters"):
        assert vendor in bulk_poll.ETAG_VENDORS

    for vendor in ("breezy", "rippling", "herp", "smartrecruiters"):
        enabled, max_d, conc, mode = bulk_poll._detail_delta_params(types.SimpleNamespace(vendor=vendor))
        assert enabled is True and max_d > 0 and conc > 0 and mode.endswith("_delta")
    for vendor in ("personio", "workable", "pinpoint", "teamtailor", "recruitee"):
        enabled, _, _, _ = bulk_poll._detail_delta_params(types.SimpleNamespace(vendor=vendor))
        assert enabled is False


def test_phenom_deduplicates_duplicate_urls_across_distinct_ids() -> None:
    # Regression for Kuehne+Nagel & NTT Data ix_jobs_url_hash UniqueViolation
    fake_ddo = {
        "eagerLoadRefineSearch": {
            "totalHits": 2,
            "data": {
                "jobs": [
                    {"jobId": "ID-1", "jobSeqNo": "SEQ-1", "title": "Role A", "applyUrl": "https://careers.example.com/job/same"},
                    {"jobId": "ID-2", "jobSeqNo": "SEQ-2", "title": "Role A Clone", "applyUrl": "https://careers.example.com/job/same"},
                ]
            },
        }
    }
    html = f"<script>phApp.ddo = {json.dumps(fake_ddo)};</script>"

    class _FakeResp:
        status_code = 200
        text = html
        def raise_for_status(self): pass

    class _FakeClient:
        def __init__(self, *a, **kw): pass
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def get(self, url, params=None): return _FakeResp()

    conn = connectors.PhenomConnector()
    with patch.object(connectors.httpx, "AsyncClient", _FakeClient):
        jobs = asyncio.run(conn.fetch("https://careers.example.com/global/en/search-results", {"page_size": 10, "max_pages": 5}))
    assert len(jobs) == 1
    assert jobs[0].external_job_id == "SEQ-1"


if __name__ == "__main__":
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_") and callable(v)]
    for fn in tests:
        fn()
        print(f"PASS: {fn.__name__}")
    print(f"ALL {len(tests)}/{len(tests)} PASSED")
