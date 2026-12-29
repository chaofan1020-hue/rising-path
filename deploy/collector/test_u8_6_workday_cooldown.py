"""Stage U8-6 unit tests: per-pod Workday cooldown isolation & deferred run status."""
from types import SimpleNamespace
import sys
from pathlib import Path

# Support running both locally (deploy/collector) and inside container (/app)
HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))


def test_per_pod_cooldown_key_isolation():
    try:
        from app.workday_pacing import COOLDOWN_KEY, cooldown_key_for_url
    except ImportError:
        import workday_pacing as wp
        COOLDOWN_KEY, cooldown_key_for_url = wp.COOLDOWN_KEY, wp.cooldown_key_for_url

    k1 = cooldown_key_for_url("https://nvidia.wd5.myworkdayjobs.com/wday/cxs/nvidia/NVIDIAExternalCareerSite/jobs")
    k2 = cooldown_key_for_url("https://td.wd3.myworkdayjobs.com/wday/cxs/td/TD_Bank_Careers/jobs")
    k3 = cooldown_key_for_url("https://wd5.myworkdaysite.com/wday/cxs/nvidia/NVIDIAExternalCareerSite/jobs")
    assert k1 == f"{COOLDOWN_KEY}:wd5"
    assert k2 == f"{COOLDOWN_KEY}:wd3"
    assert k3 == k1
    assert k1 != k2


def test_paused_workday_companies_filters_only_cooling_pod():
    try:
        from app import tasks as tasks_mod
        from app.workday_pacing import COOLDOWN_KEY
    except ImportError:
        # Inside container this runs full end-to-end; locally skip if app package unavailable.
        return

    c_wd5 = SimpleNamespace(id="c1", connector_type="workday", source_url="https://nvidia.wd5.myworkdayjobs.com/NVIDIA", career_url=None)
    c_wd3 = SimpleNamespace(id="c2", connector_type="workday", source_url="https://td.wd3.myworkdayjobs.com/TD", career_url=None)
    c_gh = SimpleNamespace(id="c3", connector_type="greenhouse", source_url="https://boards.greenhouse.io/stripe", career_url=None)

    sources = [
        SimpleNamespace(company_id="c1", source_type="workday", source_url="https://nvidia.wd5.myworkdayjobs.com/NVIDIA", connector_config={}),
        SimpleNamespace(company_id="c2", source_type="workday", source_url="https://td.wd3.myworkdayjobs.com/TD", connector_config={}),
        SimpleNamespace(company_id="c3", source_type="greenhouse", source_url="https://boards.greenhouse.io/stripe", connector_config={}),
    ]

    class FakeSession:
        def scalars(self, _stmt):
            return sources

    orig_paused = tasks_mod.paused_workday_keys
    try:
        # Only wd5 is cooling -> only c1 paused, c2 (wd3) and c3 (greenhouse) continue!
        tasks_mod.paused_workday_keys = lambda: {f"{COOLDOWN_KEY}:wd5"}
        paused = tasks_mod._paused_workday_companies(FakeSession(), [c_wd5, c_wd3, c_gh])
        assert paused == {"c1"}, f"Expected only c1 paused, got {paused}"

        # No pods cooling -> empty set
        tasks_mod.paused_workday_keys = lambda: set()
        assert tasks_mod._paused_workday_companies(FakeSession(), [c_wd5, c_wd3, c_gh]) == set()

        # Global cooldown -> both workday companies paused, greenhouse unaffected
        tasks_mod.paused_workday_keys = lambda: {COOLDOWN_KEY}
        paused_all = tasks_mod._paused_workday_companies(FakeSession(), [c_wd5, c_wd3, c_gh])
        assert paused_all == {"c1", "c2"}
    finally:
        tasks_mod.paused_workday_keys = orig_paused
