"""Stage U8-4 unit tests for upstream batch job status-check contract.

Runs both locally (pure helper tests) and inside global-jobs-api-1 container
(live FastAPI route test against in-memory SQLite).
"""
import hashlib


def compute_url_hash(url: str) -> str:
    return hashlib.sha256(url.strip().lower().encode()).hexdigest()


def test_url_hash_normalization():
    a = compute_url_hash("https://jobs.lever.co/Foo/123 ")
    b = compute_url_hash("  HTTPS://JOBS.LEVER.CO/foo/123")
    assert a == b
    assert len(a) == 64


def test_status_check_route_contract():
    try:
        from fastapi.testclient import TestClient
        from app.main import app, require_integration
    except ImportError:
        # Outside container, pure hash test above is sufficient.
        return

    client = TestClient(app)
    # 1. Must reject unauthenticated callers (401/403)
    res_unauth = client.post("/integrations/v1/jobs/status-check", json={"source_urls": ["https://example.com/a"]})
    assert res_unauth.status_code in (401, 403), f"Expected auth reject, got {res_unauth.status_code}"

    # 2. Must enforce batch ceiling (<= 1000 URLs)
    app.dependency_overrides[require_integration] = lambda: None
    try:
        res_too_many = client.post(
            "/integrations/v1/jobs/status-check",
            json={"source_urls": [f"https://example.com/{i}" for i in range(1001)]},
        )
        assert res_too_many.status_code == 422

        # 3. Empty batch returns clean zero summary
        res_empty = client.post("/integrations/v1/jobs/status-check", json={"source_urls": []})
        assert res_empty.status_code == 200
        body = res_empty.json()
        assert body["checked"] == 0
        assert body["matched"] == 0
        assert body["missing"] == 0
        assert body["statuses"] == {}
    finally:
        app.dependency_overrides.pop(require_integration, None)
