import unittest
from pathlib import Path
import importlib.util
import sys
import types


def _load_workday_pacing():
    # Stub missing collector deps temporarily without polluting sys.modules for sibling tests.
    saved = {k: sys.modules.get(k) for k in ("app", "app.config", "httpx", "redis", "redis.asyncio")}
    try:
        app_pkg = types.ModuleType("app")
        app_pkg.__path__ = [str(Path(__file__).resolve().parent)]
        cfg_mod = types.ModuleType("app.config")
        cfg_mod.get_settings = lambda: types.SimpleNamespace(redis_url="redis://localhost:6379/0")
        sys.modules["app"] = app_pkg
        sys.modules["app.config"] = cfg_mod

        if "httpx" not in sys.modules:
            httpx_mod = types.ModuleType("httpx")
            httpx_mod.Response = object
            httpx_mod.Request = object
            httpx_mod.AsyncClient = object
            sys.modules["httpx"] = httpx_mod
        if "redis" not in sys.modules:
            redis_mod = types.ModuleType("redis")
            redis_mod.Redis = object
            redis_async = types.ModuleType("redis.asyncio")
            redis_async.Redis = object
            sys.modules["redis"] = redis_mod
            sys.modules["redis.asyncio"] = redis_async

        path = Path(__file__).resolve().parent / "workday_pacing.py"
        spec = importlib.util.spec_from_file_location("workday_pacing_test_mod", path)
        mod = importlib.util.module_from_spec(spec)
        assert spec and spec.loader
        spec.loader.exec_module(mod)
        return mod
    finally:
        for k, prev in saved.items():
            if prev is None:
                sys.modules.pop(k, None)
            else:
                sys.modules[k] = prev


wp = _load_workday_pacing()


class WorkdayPacingTest(unittest.TestCase):
    def test_wd116_uses_front_door(self):
        url = "https://nxp.wd116.myworkdayjobs.com/wday/cxs/nxp/careers/jobs"
        self.assertEqual(
            wp.front_door_url(url),
            "https://wd116.myworkdaysite.com/wday/cxs/nxp/careers/jobs",
        )

    def test_all_active_pods_in_front_door(self):
        for pod in ("wd1", "wd3", "wd5", "wd10", "wd12", "wd103", "wd108", "wd115", "wd116", "wd501", "wd502", "wd503", "wd504"):
            self.assertIn(pod, wp.FRONT_DOOR_PODS)

    def test_cooldown_key_is_scoped_per_pod(self):
        k_wd116 = wp.cooldown_key_for_url("https://wd116.myworkdaysite.com/wday/cxs/nxp/careers/jobs")
        k_wd1 = wp.cooldown_key_for_url("https://paypal.wd1.myworkdayjobs.com/wday/cxs/paypal/jobs/jobs")
        k_wd115 = wp.cooldown_key_for_url("https://lilly.wd115.myworkdayjobs.com/wday/cxs/lilly/lly/jobs")
        self.assertEqual(k_wd116, f"{wp.COOLDOWN_KEY}:wd116")
        self.assertEqual(k_wd1, f"{wp.COOLDOWN_KEY}:wd1")
        self.assertEqual(k_wd115, f"{wp.COOLDOWN_KEY}:wd115")
        self.assertNotEqual(k_wd116, k_wd1)
        self.assertNotEqual(k_wd116, wp.COOLDOWN_KEY)

    def test_default_cooldown_is_15_minutes(self):
        self.assertEqual(wp.cooldown_seconds(None), 900)
        self.assertEqual(wp.cooldown_seconds("60"), 900)
        self.assertEqual(wp.cooldown_seconds("1800"), 1800)


if __name__ == "__main__":
    unittest.main()
