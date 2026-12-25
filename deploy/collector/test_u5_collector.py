"""Unit tests for Stage U5-1 collector fixes:
- _normalize_iso_date: Java Date.toString(), human month-day-year, Posted: prefix
- SuccessFactorsConnector._extract_sf_detail_html: <meta itemprop="datePosted">, Standard Chartered Location label, Country dict
- AvatureConnector: extracts Posted: Mar 17, 2026 into date_posted while keeping location=None
- OracleHCMConnector: follow_redirects=True
- services.py / tasks.py: detail_error cooldown, never-fetched priority 0, round-robin fairness, 10m schedule, failure backoff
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

connectors = importlib.import_module("app.connectors")


class _FakeResp:
    def __init__(self, text: str = "", url: str = "https://careers.tsmc.com/en_US/careers/SearchJobs"):
        self.text = text
        self.url = url
        self.status_code = 200

    def raise_for_status(self) -> None:
        pass


def test_normalize_iso_date_java_and_human_formats() -> None:
    fn = connectors._normalize_iso_date
    assert fn("Sun Dec 06 02:00:00 UTC 2026") == "2026-12-06T02:00:00Z"
    assert fn("Tue Dec 08 02:00:00 UTC 2026") == "2026-12-08T02:00:00Z"
    assert fn("Dec 6, 2026") == "2026-12-06T00:00:00Z"
    assert fn("Posted: Mar 17, 2026") == "2026-03-17T00:00:00Z"
    assert fn("17 Mar 2026") == "2026-03-17T00:00:00Z"
    assert fn("December 24, 2026") == "2026-12-24T00:00:00Z"
    assert fn("2026/12/24") == "2026-12-24T00:00:00Z"


def test_successfactors_meta_date_and_scb_location_label() -> None:
    html = """
    <html><head>
      <meta itemprop="datePosted" content="Sun Dec 06 02:00:00 UTC 2026" />
    </head><body>
      <span data-careersite-propertyid="title">Senior Software Engineer</span>
      <div><span>Location: </span> <span xml:lang="en-GB" lang="en-GB" class="rtltextaligneligible">Singapore, SG</span></div>
      <span class="jobdescription">We are building next-generation cloud banking infrastructure across Singapore and London with distributed microservices and strong engineering ownership.</span>
    </body></html>
    """
    desc, meta = connectors.SuccessFactorsConnector._extract_sf_detail_html(html)
    assert desc and "cloud banking infrastructure" in desc
    assert meta.get("detail_location") == "Singapore, SG"
    assert meta.get("date_posted") == "2026-12-06T02:00:00Z"
    assert meta.get("detail_title") == "Senior Software Engineer"


def test_successfactors_jsonld_country_object() -> None:
    html = """
    <html><head><script type="application/ld+json">
    {
      "@context": "https://schema.org",
      "@type": "JobPosting",
      "title": "Quantitative Analyst",
      "datePosted": "2026-12-10",
      "description": "Develop quantitative pricing models and production risk systems for institutional portfolios across Europe.",
      "jobLocation": {
        "@type": "Place",
        "address": {
          "@type": "PostalAddress",
          "addressLocality": "Zurich",
          "addressCountry": {"@type": "Country", "name": "Switzerland"}
        }
      }
    }
    </script></head><body></body></html>
    """
    desc, meta = connectors.SuccessFactorsConnector._extract_sf_detail_html(html)
    assert desc and "quantitative pricing models" in desc
    assert meta.get("detail_location") == "Zurich, Switzerland"
    assert meta.get("date_posted") == "2026-12-10T00:00:00Z"


def test_avature_extracts_posted_date_from_subtitle() -> None:
    html = """
    <article class="article article--result">
      <div class="article__header__text">
        <h3 class="article__header__text__title"><a href="https://careers.tsmc.com/en_US/careers/JobDetail?jobId=5402">Design Verification Engineer</a></h3>
        <div class="article__header__text__subtitle">Engineering | Posted: Mar 17, 2026</div>
      </div>
    </article>
    """
    empty_html = "<html><body></body></html>"
    call_idx = {"n": 0}

    async def fake_get(url, params=None, **kw):
        call_idx["n"] += 1
        offset = (params or {}).get("jobOffset", 0)
        return _FakeResp(html if offset == 0 else empty_html)

    class _FakeClient:
        def __init__(self, *a, **kw):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        get = staticmethod(fake_get)

    with patch.object(connectors.httpx, "AsyncClient", _FakeClient):
        jobs = asyncio.run(
            connectors.AvatureConnector().fetch("https://careers.tsmc.com/en_US/careers/SearchJobs", {"page_size": 10})
        )
    assert len(jobs) == 1
    assert jobs[0].location is None
    assert jobs[0].payload.get("date_posted") == "2026-03-17T00:00:00Z"


def test_source_structural_guards_u5_1() -> None:
    conn_src = (COLLECTOR_DIR / "connectors.py").read_text(encoding="utf-8")
    svc_src = (COLLECTOR_DIR / "services.py").read_text(encoding="utf-8")
    tasks_src = (COLLECTOR_DIR / "tasks.py").read_text(encoding="utf-8")

    # OracleHCM must follow redirects (fixes JPMorgan 302 errors)
    oracle_block = conn_src.split("class OracleHCMConnector")[1].split("class AvatureConnector")[0]
    assert "follow_redirects=True" in oracle_block

    # services.py must prioritize never-fetched over detail_error, prefer non-Workday, and round-robin across companies
    assert 'case((detail_status == "detail_error", 1), else_=0)' in svc_src
    assert 'case((Job.source_type == "workday", 1), else_=0)' in svc_src
    assert "partition_by=Job.company_id" in svc_src
    assert "error_cooldown_cutoff" in svc_src
    assert "host_sems" in svc_src

    # tasks.py must run repair-job-details every 10m with U6-2 batch_size=600 and back off after 5 consecutive failures
    assert 'minute="5,15,25,35,45,55"' in tasks_src
    assert '"batch_size": 600' in tasks_src
    assert "len(recent_statuses) >= 5" in tasks_src

    # U6-2: services.py must prioritize target-market countries ahead of non-target countries
    assert "REPAIR_TARGET_MARKET_COUNTRIES" in svc_src
    assert "market_prio" in svc_src
    assert "ranked.c.mkt_prio.asc()" in svc_src


if __name__ == "__main__":
    tests = [
        test_normalize_iso_date_java_and_human_formats,
        test_successfactors_meta_date_and_scb_location_label,
        test_successfactors_jsonld_country_object,
        test_avature_extracts_posted_date_from_subtitle,
        test_source_structural_guards_u5_1,
    ]
    for fn in tests:
        fn()
        print(f"PASS: {fn.__name__}")
    print(f"ALL {len(tests)}/{len(tests)} U5-1 collector tests PASSED")
