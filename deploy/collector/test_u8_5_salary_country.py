"""Stage U8-5 upstream collector tests:
1. Country-aware multi-currency salary extraction (Google, Black Forest Labs,
   Salesforce, GE Vernova, Binance US, Brex, Flatiron Health payload rescue).
2. Stipend / truncated salary rejection (`€1,000 annually`, `USD 2,000 per year`,
   `0.70 to $28.00 per hour`, `9 to $115,680 per year`).
3. Teamtailor explicit `official_country` + UK postcode (`DE13 9LY`, `CA3 0HA`)
   & DE/NL/CA city disambiguation in `services.infer_country`.
"""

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
    wp_mod.WorkdayCooldown = type("WorkdayCooldown", (Exception,), {})
    wp_mod.workday_is_paused = lambda *a, **kw: False
    sys.modules["app.workday_pacing"] = wp_mod

if "app.enrichment" not in sys.modules:
    enr_mod = types.ModuleType("app.enrichment")
    enr_mod.extract_with_llm = None
    sys.modules["app.enrichment"] = enr_mod

if "app.models" not in sys.modules:
    m_mod = types.ModuleType("app.models")
    for cls_name in ("AtsBoard", "BoardPollRun", "Company", "CompanySource", "CrawlRun", "Job", "JobLifecycleEvent", "JobStatus", "SyncEvent"):
        setattr(m_mod, cls_name, type(cls_name, (), {"DATE_POSTED_ALIASES": ()}))
    sys.modules["app.models"] = m_mod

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
    httpx_mod.HTTPStatusError = Exception
    httpx_mod.TransportError = Exception
    httpx_mod.TimeoutException = Exception
    sys.modules["httpx"] = httpx_mod

if "sqlalchemy" not in sys.modules:
    sa_mod = types.ModuleType("sqlalchemy")
    sa_mod.and_ = sa_mod.case = sa_mod.func = sa_mod.or_ = sa_mod.select = None
    sys.modules["sqlalchemy"] = sa_mod
    sa_orm = types.ModuleType("sqlalchemy.orm")
    sa_orm.Session = object
    sys.modules["sqlalchemy.orm"] = sa_orm

se = importlib.import_module("app.structured_extract")
connectors = importlib.import_module("app.connectors")
services = importlib.import_module("app.services")


def test_google_dual_currency_picks_country_matching_band() -> None:
    jd = (
        "Individual pay is determined by factors including job-related skills.\n\n"
        "Ireland: €94000 - €96000 (EUR) + 15% bonus target + equity + benefits\n"
        "US: $124000 - $177000 (USD) + 15% bonus target + equity + benefits\n"
    )
    us = se.extract_structured_fields(
        "Strategy and Operations Senior Associate, gTech Ads Programs",
        jd,
        {},
        location="New York, NY, USA; Dublin, Ireland",
        country="United States",
    )
    assert "124000" in us["salary_range"] and "177000" in us["salary_range"]
    assert us["compensation"] == us["salary_range"]

    ie = se.extract_structured_fields(
        "Strategy and Operations Senior Associate, gTech Ads Programs",
        jd,
        {},
        location="Dublin, Ireland; New York, NY, USA",
        country="Ireland",
    )
    assert "94000" in ie["salary_range"] and "€" in ie["salary_range"]


def test_black_forest_labs_salesforce_ge_binance_brex() -> None:
    bfl = "Base Annual Salary:\nEU €240,000 + Equity\nSF $275,000–$345,000 + Equity\n"
    res_bfl = se.extract_structured_fields("MTS", bfl, {}, location="San Francisco (United States)", country="United States")
    assert "275,000" in res_bfl["salary_range"]

    sf = (
        "For Ontario-based roles, the base salary hiring range for this position is CAD 54,800 to CAD 104,800 annually.\n"
        "In the United States, the typical base salary range for this position is $62,250 - $103,750 annually.\n"
    )
    res_sf = se.extract_structured_fields("AE", sf, {}, location="San Francisco, CA, United States", country="United States")
    assert "62,250" in res_sf["salary_range"]

    binance = (
        "Salary: The starting pay range for this role is between CAD$125,000 - CAD$140,000 per year "
        "for all Canadian remote locations and between USD$140,000 - USD$165,000 per year for all U.S. remote locations."
    )
    res_bin = se.extract_structured_fields("Analyst", binance, {}, location="U.S., United States", country="United States")
    assert "140,000" in res_bin["salary_range"] and "165,000" in res_bin["salary_range"]

    brex = "Compensation\nThe expected salary range for this role is $240,000 CAD - $300,000 USD."
    res_brex = se.extract_structured_fields("EM", brex, {}, location="New York, United States", country="United States")
    assert "300,000" in res_brex["salary_range"] and "USD" in res_brex["salary_range"]


def test_payload_foreign_currency_rescued_from_jd() -> None:
    jd = (
        "Job Compensation Range\n"
        "Salary Range: $129,600 - $178,200\n"
        "Preferred Primary Location: San Francisco, California\n"
    )
    res = se.extract_structured_fields(
        "Detection and Response Engineer",
        jd,
        {"salary_range": "GBP 67,200 - 92,400"},
        location="San Francisco, California, United States",
        country="United States",
    )
    assert "129,600" in res["salary_range"] and "178,200" in res["salary_range"]


def test_stipend_and_truncated_rejected() -> None:
    assert se._normalize_compensation("€1,000 annually") is None
    assert se._normalize_compensation("USD 2,000 per year") is None
    assert se._normalize_compensation("min: 20; max: 30; currency: USD; interval: per-year-salary") is None
    assert se._normalize_compensation("0.70 to $28.00 per hour") is None
    assert se._normalize_compensation("1.20 to $59.16") is None
    assert se._normalize_compensation("9 to $115,680 per year") is None
    assert se._normalize_compensation("$1 to $250,000") is None
    # Valid European monthly salary with space before slash stays intact
    assert se._normalize_compensation("EUR 2,500 - 2,568 / month") == "EUR 2,500 - 2,568 / month"
    assert se._normalize_compensation("USD $5,690 - $11,210") == "USD $5,690 - $11,210"


def test_teamtailor_emits_official_country_without_breaking_location() -> None:
    page = {
        "version": "https://jsonfeed.org/version/1.1",
        "items": [
            {
                "id": "tt-de-1",
                "title": "Application Engineer",
                "url": "https://jobs.example.de/jobs/1",
                "_jobposting": {
                    "@type": "JobPosting",
                    "identifier": {"value": "1"},
                    "description": "<p>" + ("Great engineering role in Germany. " * 20) + "</p>",
                    "jobLocation": {
                        "address": {
                            "addressLocality": "Oberhausen",
                            "addressCountry": "DE",
                        }
                    },
                },
            },
            {
                "id": "tt-nl-2",
                "title": "Consultant",
                "url": "https://jobs.example.nl/jobs/2",
                "_jobposting": {
                    "@type": "JobPosting",
                    "identifier": {"value": "2"},
                    "description": "<p>" + ("Great consulting role in Netherlands. " * 20) + "</p>",
                    "jobLocation": {
                        "address": {
                            "addressLocality": "Vianen",
                            "addressCountry": "NL",
                        }
                    },
                },
            },
        ],
    }
    conn = connectors.TeamtailorConnector()
    with patch.object(conn, "get_json", AsyncMock(return_value=page)):
        jobs = asyncio.run(conn.fetch("https://example.teamtailor.com/jobs", {"slug": "example"}))
    assert jobs[0].location == "Oberhausen, DE"
    assert jobs[0].payload["official_country"] == "Germany"
    assert jobs[1].location == "Vianen, NL"
    assert jobs[1].payload["official_country"] == "Netherlands"


def test_infer_country_fixes_uk_postcodes_and_de_nl_ca_cities() -> None:
    assert services.infer_country("Tutbury, GB, DE13 9LY") == "United Kingdom"
    assert services.infer_country("Carlisle, GB, CA3 0HA") == "United Kingdom"
    assert services.infer_country("Sudbury, GB, CO10 2XD") == "United Kingdom"
    assert services.infer_country("GBR Belfast - Riverside Tower") == "United Kingdom"
    assert services.infer_country("Oberhausen, DE") == "Germany"
    assert services.infer_country("Heppenheim (Bergstraße), Central Region, DE") == "Germany"
    assert services.infer_country("Vianen, NL") == "Netherlands"
    assert services.infer_country("Rijswijk, NL") == "Netherlands"
    assert services.infer_country("Moberly Lake, British Columbia, CA") == "Canada"
    assert services.infer_country("Capitale-Nationale, Capitale Nationale, CA") == "Canada"
    assert services.infer_country("Ste-Julie, CA") == "Canada"
    # US locations remain US!
    assert services.infer_country("San Francisco, CA") == "United States"
    assert services.infer_country("Wilmington, DE") == "United States"
    assert services.infer_country("Portland, ME") == "United States"
    assert services.infer_country("Bellevue, WA") == "United States"


if __name__ == "__main__":
    test_google_dual_currency_picks_country_matching_band()
    test_black_forest_labs_salesforce_ge_binance_brex()
    test_payload_foreign_currency_rescued_from_jd()
    test_stipend_and_truncated_rejected()
    test_teamtailor_emits_official_country_without_breaking_location()
    test_infer_country_fixes_uk_postcodes_and_de_nl_ca_cities()
    print("test_u8_5_salary_country: ALL 6 PASSED")
