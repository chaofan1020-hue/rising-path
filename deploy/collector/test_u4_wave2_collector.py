"""Unit tests for Stage U4-3 (Wave 2) enterprise connectors:
- TikTokCareersConnector (ByteDance / TikTok public JSON API)
- SuccessFactorsConnector (SAP SuccessFactors RMK table / tile / sitemap + detail)
- TalentBrewParser / TalentBrewConnector (legacy + modern Radancy cards + page 1 AJAX)
- EightfoldConnector.fetch_detail v2 path-template support (Netflix / NetApp)
"""

from __future__ import annotations

import asyncio
import importlib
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


class _FakeResponse:
    def __init__(self, *, text: str = "", json_data=None, url: str = "https://example.com", status_code: int = 200):
        self.text = text
        self._json = json_data
        self.url = url
        self.status_code = status_code

    def raise_for_status(self) -> None:
        if self.status_code >= 400:
            raise RuntimeError(f"HTTP {self.status_code}")

    def json(self):
        return self._json


def test_registry_includes_wave2_connectors() -> None:
    assert isinstance(connectors.get_connector("tiktok"), connectors.TikTokCareersConnector)
    assert isinstance(connectors.get_connector("successfactors"), connectors.SuccessFactorsConnector)


def test_tiktok_connector_pagination_and_fields() -> None:
    page1 = {
        "code": 0,
        "data": {
            "count": 2,
            "job_post_list": [
                {
                    "id": "7718020903981123893",
                    "title": "Senior Machine Learning Engineer",
                    "description": "Build large-scale recommendation models for global audiences.",
                    "requirement": "3+ years experience in PyTorch and distributed training.",
                    "recruit_type": {"en_name": "Regular"},
                    "job_category": {"en_name": "R&D"},
                    "city_info": {
                        "en_name": "San Jose",
                        "parent": {"en_name": "California", "parent": {"en_name": "United States", "parent": None}},
                    },
                    "city_list": [
                        {"en_name": "San Jose", "parent": {"en_name": "California", "parent": {"en_name": "United States"}}},
                        {"en_name": "Seattle", "parent": {"en_name": "Washington", "parent": {"en_name": "United States"}}},
                    ],
                },
                {
                    "id": "7718020903981123894",
                    "title": "Software Engineer Intern",
                    "description": "Join our Singapore infrastructure team.",
                    "requirement": "",
                    "recruit_type": {"en_name": "Intern"},
                    "job_category": {"en_name": "Engineering"},
                    "city_info": {
                        "en_name": "Singapore",
                        "parent": {"en_name": "Singapore", "parent": {"en_name": "Singapore", "parent": None}},
                    },
                },
            ],
        },
    }

    fake_client = MagicMock()
    fake_client.__aenter__ = AsyncMock(return_value=fake_client)
    fake_client.__aexit__ = AsyncMock(return_value=False)
    fake_client.post = AsyncMock(return_value=_FakeResponse(json_data=page1))

    conn = connectors.TikTokCareersConnector()
    with patch.object(connectors.httpx, "AsyncClient", return_value=fake_client):
        jobs = asyncio.run(conn.fetch("https://careers.tiktok.com", {"page_size": 50}))

    assert len(jobs) == 2
    j1, j2 = jobs[0], jobs[1]
    assert j1.external_job_id == "7718020903981123893"
    assert j1.url == "https://lifeattiktok.com/search/7718020903981123893"
    assert j1.location == "San Jose, California, United States"
    assert j1.payload["additional_locations"] == ["Seattle, Washington, United States"]
    assert j1.department == "R&D"
    assert "Requirements" in (j1.description or "") and "PyTorch" in (j1.description or "")
    assert j1.payload["employment_type"] == "Full-time"
    assert j1.payload["detail_status"] == "fetched_json"
    assert j1.payload["source_complete"] is True

    # Deduplicated Singapore city chain + explicit Internship mapping
    assert j2.location == "Singapore"
    assert j2.payload["employment_type"] == "Internship"


def test_successfactors_table_mode_and_detail() -> None:
    table_html = """
    <div class="paginationLabel">Results <b>1 – 2</b> of <b>2</b></div>
    <table>
      <tr class="data-row">
        <td class="colTitle"><a href="/ey/job/London-Senior-Consultant/1460438633/" class="jobTitle-link">Senior Consultant - Strategy</a></td>
        <td class="colLocation"><span class="jobLocation">London, GB</span></td>
        <td class="colDate"><span class="jobDate">Dec 20, 2026</span></td>
      </tr>
      <tr class="data-row">
        <td class="colTitle"><a href="/ey/job/Sydney-Manager-Tax/1460438634/" class="jobTitle-link">Tax Manager</a></td>
        <td class="colLocation"><span class="jobLocation">Sydney, NSW, AU</span></td>
      </tr>
    </table>
    """
    fake_client = MagicMock()
    fake_client.__aenter__ = AsyncMock(return_value=fake_client)
    fake_client.__aexit__ = AsyncMock(return_value=False)
    fake_client.get = AsyncMock(return_value=_FakeResponse(text=table_html, url="https://careers.ey.com/search/"))

    conn = connectors.SuccessFactorsConnector()
    with patch.object(connectors.httpx, "AsyncClient", return_value=fake_client):
        jobs = asyncio.run(conn.fetch("https://careers.ey.com", {"mode": "search"}))

    assert len(jobs) == 2
    assert jobs[0].external_job_id == "1460438633"
    assert jobs[0].title == "Senior Consultant - Strategy"
    assert jobs[0].location == "London, GB"
    assert jobs[0].url == "https://careers.ey.com/ey/job/London-Senior-Consultant/1460438633/"
    assert jobs[0].payload["source_expected_count"] == 2
    assert jobs[0].payload["source_complete"] is True

    # Test detail extraction with jobdescription + data-careersite-propertyid
    detail_html = """
    <html><body>
      <span data-careersite-propertyid="location">Copenhagen, Denmark</span>
      <span data-careersite-propertyid="department">Research &amp; Development</span>
      <span class="jobdescription"><p>Lead clinical biostatistics modeling across global oncology trials with cross-functional teams in Europe and the United States.</p></span>
    </body></html>
    """
    detail_client = MagicMock()
    detail_client.get = AsyncMock(return_value=_FakeResponse(text=detail_html, url="https://careers.novonordisk.com/job/Copenhagen-Biostatistician/1421416533/"))
    raw = connectors.RawJob("1421416533", "Principal Biostatistician", "https://careers.novonordisk.com/job/Copenhagen-Biostatistician/1421416533/", None, None, None, {})
    detailed = asyncio.run(connectors.SuccessFactorsConnector.fetch_detail(detail_client, raw, {}))
    assert detailed.location == "Copenhagen, Denmark"
    assert detailed.department == "Research & Development"
    assert detailed.description and "biostatistics modeling" in detailed.description
    assert detailed.payload["detail_status"] == "fetched_html"


def test_successfactors_tile_auto_fallback() -> None:
    tile_html = """
    <ul>
      <li class="job-tile job-id-1421416533" data-url="/job/Bagsvaerd-Data-Scientist/1421416533/">
        <a class="jobTitle-link" href="/job/Bagsvaerd-Data-Scientist/1421416533/">Senior Data Scientist</a>
      </li>
    </ul>
    """
    fake_client = MagicMock()
    fake_client.__aenter__ = AsyncMock(return_value=fake_client)
    fake_client.__aexit__ = AsyncMock(return_value=False)
    # Auto mode: /search/ empty -> falls back to /tile-search-results/ -> second tile page empty
    fake_client.get = AsyncMock(side_effect=[
        _FakeResponse(text="<html>no table</html>", url="https://careers.novonordisk.com/search/"),
        _FakeResponse(text=tile_html, url="https://careers.novonordisk.com/tile-search-results/"),
        _FakeResponse(text="<html></html>", url="https://careers.novonordisk.com/tile-search-results/"),
    ])

    conn = connectors.SuccessFactorsConnector()
    with patch.object(connectors.httpx, "AsyncClient", return_value=fake_client):
        jobs = asyncio.run(conn.fetch("https://careers.novonordisk.com", {}))

    assert len(jobs) == 1
    assert jobs[0].external_job_id == "1421416533"
    assert jobs[0].title == "Senior Data Scientist"
    assert jobs[0].location is None  # Never fabricated when absent in tile HTML


def test_talentbrew_parser_supports_legacy_and_modern_radancy() -> None:
    modern_arm = """
    <section id="search-results" data-total-pages="1" data-total-results="2">
      <ul>
        <li class="job-card">
          <a class="job-card__title" href="/job/cambridge/cpu-architect/33099/104721995136" data-job-id="104721995136">CPU Architect</a>
          <span class="location">Cambridge, United Kingdom</span>
          <span class="category">Multiple categories</span>
        </li>
        <li data-category="Data">
          <a href="/job/san-diego/staff-analyst/27595/97881292128" data-job-id="22761">
            <h2>Staff Data Analyst</h2>
            <span class="job-location">San Diego, California</span>
          </a>
        </li>
      </ul>
    </section>
    """
    p = connectors._TalentBrewParser()
    p.feed(modern_arm)
    assert len(p.jobs) == 2
    assert p.jobs[0]["id"] == "104721995136"
    assert p.jobs[0]["title"] == "CPU Architect"
    assert p.jobs[0]["location"] == "Cambridge, United Kingdom"
    assert "department" not in p.jobs[0]  # "Multiple categories" noise stripped
    assert p.jobs[1]["id"] == "22761"
    assert p.jobs[1]["title"] == "Staff Data Analyst"
    assert p.jobs[1]["location"] == "San Diego, California"
    assert p.jobs[1]["department"] == "Data"

    legacy_html = """
    <ul>
      <li class="section3__search-results-li">
        <a class="section3__search-results-a" href="/job/ny/analyst/1" data-job-id="99">
          <h2 class="section3__job-title">Risk Analyst</h2>
          <span class="job-location"><span class="section3__job-info">New York, NY</span></span>
          <span class="job-category"><span class="section3__job-info">Finance</span></span>
        </a>
      </li>
    </ul>
    """
    p2 = connectors._TalentBrewParser()
    p2.feed(legacy_html)
    assert len(p2.jobs) == 1
    assert p2.jobs[0]["id"] == "99"
    assert p2.jobs[0]["title"] == "Risk Analyst"
    assert p2.jobs[0]["location"] == "New York, NY"
    assert p2.jobs[0]["department"] == "Finance"

    # Section29 (Palo Alto Networks) cards include self-closing `<br />` inside
    # multi-location spans; void end-tags must not corrupt `job_depth` and drop
    # subsequent cards on the page.
    section29_html = """
    <section id="search-results" data-total-pages="2" data-total-results="2">
      <ul>
        <li class="section29__search-results-li">
          <a class="section29__search-results-link" href="/en/job/tel-aviv/security-researcher/47263/105127792736" data-job-id="105127792736">
            <h2 class="section29__search-results-job-title">Principal Security Researcher</h2>
            <div class="section29__result-info-container">
              <span class="section29__result-location newLoc">Tel Aviv-Yafo, Israel<br /> Santa Clara, CA, USA</span>
              <span class="section29__result-category"><span>Product Engineering</span></span>
            </div>
          </a>
          <button type="button" data-job-id="105127792736"><span>Save for Later</span></button>
        </li>
        <li class="section29__search-results-li">
          <a class="section29__search-results-link" href="/en/job/santa-clara/staff-swe/47263/105127792737" data-job-id="105127792737">
            <h2 class="section29__search-results-job-title">Staff Software Engineer</h2>
            <div class="section29__result-info-container">
              <span class="section29__result-location newLoc">Santa Clara, California, United States</span>
              <span class="section29__result-category"><span>Engineering</span></span>
            </div>
          </a>
        </li>
      </ul>
    </section>
    """
    p3 = connectors._TalentBrewParser()
    p3.feed(section29_html)
    assert len(p3.jobs) == 2
    assert p3.jobs[0]["id"] == "105127792736"
    assert p3.jobs[0]["title"] == "Principal Security Researcher"
    assert p3.jobs[0]["location"] == "Tel Aviv-Yafo, Israel; Santa Clara, CA, USA"
    assert p3.jobs[0]["department"] == "Product Engineering"
    assert p3.jobs[1]["id"] == "105127792737"
    assert p3.jobs[1]["title"] == "Staff Software Engineer"
    assert p3.jobs[1]["location"] == "Santa Clara, California, United States"
    assert p3.jobs[1]["department"] == "Engineering"


def test_eightfold_detail_v2_path_template() -> None:
    fake_client = MagicMock()
    fake_client.get = AsyncMock(return_value=_FakeResponse(json_data={
        "id": 790298014263,
        "name": "AI Engineer 6",
        "location": "Los Gatos, California, United States",
        "job_description": "Build foundational AI tooling at Netflix.",
        "department": "Engineering",
    }))
    raw = connectors.RawJob("790298014263", "AI Engineer 6", "https://explore.jobs.netflix.net/careers/job/790298014263", None, None, None, {"id": 790298014263})
    detailed = asyncio.run(connectors.EightfoldConnector.fetch_detail(fake_client, raw, {
        "api_host": "explore.jobs.netflix.net",
        "domain": "netflix.com",
        "detail_api_url": "https://explore.jobs.netflix.net/api/apply/v2/jobs/{position_id}",
    }))
    fake_client.get.assert_awaited_once_with(
        "https://explore.jobs.netflix.net/api/apply/v2/jobs/790298014263",
        params={"domain": "netflix.com"},
    )
    assert detailed.description == "Build foundational AI tooling at Netflix."
    assert detailed.location == "Los Gatos, California, United States"


def test_avature_strips_posted_date_location() -> None:
    html = """
    <article class="article article--result">
      <div class="article__header__text">
        <h3 class="article__header__text__title"><a href="https://careers.tsmc.com/en_US/careers/JobDetail?jobId=5436">Process Integration Engineer</a></h3>
        <div class="article__header__text__subtitle">Posted: Mar 17, 2026</div>
      </div>
    </article>
    """
    fake_client = MagicMock()
    fake_client.__aenter__ = AsyncMock(return_value=fake_client)
    fake_client.__aexit__ = AsyncMock(return_value=False)
    fake_client.get = AsyncMock(side_effect=[
        _FakeResponse(text=html, url="https://careers.tsmc.com/en_US/careers/SearchJobs"),
    ] + [_FakeResponse(text="<html></html>", url="https://careers.tsmc.com/en_US/careers/SearchJobs")] * 8)

    conn = connectors.AvatureConnector()
    with patch.object(connectors.httpx, "AsyncClient", return_value=fake_client):
        jobs = asyncio.run(conn.fetch("https://careers.tsmc.com/en_US/careers/SearchJobs", {"page_size": 10}))
    assert len(jobs) == 1
    assert jobs[0].location is None
    assert jobs[0].payload.get("avature_location") is None


if __name__ == "__main__":
    tests = [
        test_registry_includes_wave2_connectors,
        test_tiktok_connector_pagination_and_fields,
        test_successfactors_table_mode_and_detail,
        test_successfactors_tile_auto_fallback,
        test_talentbrew_parser_supports_legacy_and_modern_radancy,
        test_eightfold_detail_v2_path_template,
        test_avature_strips_posted_date_location,
    ]
    for fn in tests:
        fn()
        print(f"PASS: {fn.__name__}")
    print(f"ALL {len(tests)}/{len(tests)} WAVE 2 COLLECTOR TESTS PASSED")
