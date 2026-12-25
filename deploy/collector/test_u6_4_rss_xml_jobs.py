"""Unit tests for Stage U6-4 RssConnector <source><job> official XML feed support
(SAP Careers, ServiceNow Careers, and Radancy/Indeed-compatible official XML feeds).
"""

from __future__ import annotations

import asyncio
import importlib
import sys
import types
from pathlib import Path
from unittest.mock import patch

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
    httpx_mod.AsyncClient = object
    httpx_mod.HTTPError = Exception
    httpx_mod.HTTPStatusError = Exception
    sys.modules["httpx"] = httpx_mod

connectors = importlib.import_module("app.connectors")
RssConnector = connectors.RssConnector


class _FakeResp:
    def __init__(self, body: bytes):
        self.content = body
        self.status_code = 200

    def raise_for_status(self):
        return None


class _FakeClient:
    def __init__(self, body: bytes):
        self._body = body

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return False

    async def get(self, url: str):
        return _FakeResp(self._body)


SAP_AND_SN_XML = b"""<?xml version="1.0" encoding="utf-8" standalone="yes"?>
<source>
  <publisher>SAP Careers</publisher>
  <job>
    <title><![CDATA[Senior Account Executive]]></title>
    <date><![CDATA[2026-12-24T12:05:14.3660000Z]]></date>
    <requisitionid><![CDATA[REF3330L]]></requisitionid>
    <apijobid><![CDATA[744000168890029]]></apijobid>
    <url><![CDATA[https://jobs.sap.com/en/jobs/744000168890029/senior-account-executive/]]></url>
    <company><![CDATA[SAP Careers]]></company>
    <city><![CDATA[Madrid]]></city>
    <state><![CDATA[MADRID]]></state>
    <country><![CDATA[Spain]]></country>
    <jobtype><![CDATA[Full-time]]></jobtype>
    <category><![CDATA[Sales]]></category>
    <experience><![CDATA[Mid-Senior Level]]></experience>
    <remotetype><![CDATA[Hybrid remote]]></remotetype>
    <description><![CDATA[<h3>Job Description</h3><p>Lead cloud ERP deals across Iberia.</p><ul><li>5+ years SaaS sales</li></ul>]]></description>
  </job>
  <job>
    <title><![CDATA[Enterprise Account Executive - West]]></title>
    <date><![CDATA[Fri, 25 Dec 2026 07:54:08 GMT]]></date>
    <requisitionid><![CDATA[JBR0003002]]></requisitionid>
    <apijobid><![CDATA[jbr0003002]]></apijobid>
    <url><![CDATA[https://careers.servicenow.com/jobs/jbr0003002/enterprise-account-executive-west/]]></url>
    <company><![CDATA[ServiceNow]]></company>
    <city><![CDATA[Tokyo]]></city>
    <state><![CDATA[]]></state>
    <country><![CDATA[Japan]]></country>
    <jobtype><![CDATA[Regular]]></jobtype>
    <category><![CDATA[Sales]]></category>
    <description><![CDATA[<h3>About us</h3><p>Build enterprise workflow automation in Tokyo.</p>]]></description>
  </job>
</source>
"""

RSS2_XML = b"""<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel>
  <item>
    <title>Quantitative Researcher</title>
    <link>https://example.com/jobs/qr-42</link>
    <guid>qr-42</guid>
    <pubDate>Thu, 24 Dec 2026 10:00:00 GMT</pubDate>
    <description>London, UK</description>
  </item>
</channel></rss>
"""


def test_source_job_xml_feed():
    conn = RssConnector()
    with patch.object(connectors.httpx, "AsyncClient", lambda **kw: _FakeClient(SAP_AND_SN_XML)):
        jobs = asyncio.run(conn.fetch("https://jobs.sap.com/en/jobs/xml/?rss=true", {}))
    assert len(jobs) == 2
    sap, sn = jobs[0], jobs[1]

    # SAP item: dedupes Madrid / MADRID cleanly, extracts ISO date, metadata, and clean HTML text
    assert sap.external_job_id == "744000168890029"
    assert sap.title == "Senior Account Executive"
    assert sap.url == "https://jobs.sap.com/en/jobs/744000168890029/senior-account-executive/"
    assert sap.location == "Madrid, Spain", f"got {sap.location!r}"
    assert sap.department == "Sales"
    assert sap.description and "Lead cloud ERP deals" in sap.description
    assert sap.payload["date_posted"] == "2026-12-24T12:05:14Z"
    assert sap.payload["employment_type"] == "Full-time"
    assert sap.payload["workplace_type"] == "Hybrid remote"
    assert sap.payload["experience_level"] == "Mid-Senior Level"

    # ServiceNow item: RFC2822 date + Tokyo, Japan + full JD
    assert sn.external_job_id == "jbr0003002"
    assert sn.location == "Tokyo, Japan", f"got {sn.location!r}"
    assert sn.payload["date_posted"] == "2026-12-25T07:54:08Z"
    assert sn.description and "Build enterprise workflow automation" in sn.description


def test_legacy_rss2_regression():
    conn = RssConnector()
    with patch.object(connectors.httpx, "AsyncClient", lambda **kw: _FakeClient(RSS2_XML)):
        jobs = asyncio.run(conn.fetch("https://example.com/jobs.rss", {}))
    assert len(jobs) == 1
    assert jobs[0].title == "Quantitative Researcher"
    assert jobs[0].location == "London, UK"
    assert jobs[0].payload["date_posted"] == "2026-12-24T10:00:00Z"


if __name__ == "__main__":
    test_source_job_xml_feed()
    test_legacy_rss2_regression()
    print("PASS: test_u6_4_rss_xml_jobs (2/2)")
