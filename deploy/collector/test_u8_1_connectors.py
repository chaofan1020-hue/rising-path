"""Unit tests for Stage U8-1 AvatureConnector bare-date location guard."""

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
AvatureConnector = connectors.AvatureConnector


class _FakeResp:
    def __init__(self, text: str):
        self.text = text
        self.status_code = 200

    def raise_for_status(self):
        return None


class _FakeClient:
    def __init__(self, pages: dict[int, str]):
        self._pages = pages

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return False

    async def get(self, url: str, params=None):
        offset = int((params or {}).get("jobOffset", 0))
        return _FakeResp(self._pages.get(offset, "<html><body></body></html>"))


METLIFE_HTML = """
<html><body>
  <div data-total="2">
    <article class="article--result">
      <h3 class="article__header__text__title"><a href="/en_US/ml/JobDetail/Actuarial-Lead/21843">Actuarial Lead</a></h3>
      <div class="article__header__text__subtitle"><span>Finance | 31-Oct-2026</span></div>
    </article>
    <article class="article--result">
      <h3 class="article__header__text__title"><a href="/en_US/ml/JobDetail/Senior-Engineer/21900">Senior Engineer</a></h3>
      <div class="article__header__text__subtitle"><span>Engineering | Tokyo, Japan</span></div>
    </article>
  </div>
</body></html>
"""


def test_avature_rejects_bare_date_as_location():
    conn = AvatureConnector()
    with patch.object(connectors.httpx, "AsyncClient", lambda **kw: _FakeClient({0: METLIFE_HTML})):
        jobs = asyncio.run(conn.fetch("https://www.metlifecareers.com/en_US/ml/SearchJobs", {"page_size": 10}))

    by_id = {j.external_job_id: j for j in jobs}
    assert len(by_id) == 2, f"Expected 2 jobs, got {len(by_id)}"
    assert by_id["21843"].location is None, f"Bare date leaked as location: {by_id['21843'].location}"
    assert by_id["21843"].payload.get("date_posted") == "2026-10-31T00:00:00Z", f"Expected parsed date_posted, got {by_id['21843'].payload}"
    assert by_id["21900"].location == "Tokyo, Japan", f"Valid location mangled: {by_id['21900'].location}"


if __name__ == "__main__":
    test_avature_rejects_bare_date_as_location()
    print("test_u8_1_connectors: PASS (1/1)")
