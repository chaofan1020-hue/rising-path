"""Unit tests for Stage U8-8: official forward date_posted refresh & safe bulk-board closing."""

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

from app.bulk_poll import _needs_gh_detail, _should_close_missing_bulk_job
from app.models import JobStatus
from app.services import _newer_official_date_posted


def test_needs_gh_detail_detects_breezy_published_date_bump():
    raw = SimpleNamespace(
        title="SRE Monitoring Platform Software Engineer",
        location="San Jose, CA, United States",
        payload={"published_date": "2026-12-28T23:30:19Z", "date_posted": "2026-12-28T23:30:19Z"},
    )
    existing = SimpleNamespace(
        title="SRE Monitoring Platform Software Engineer",
        location="San Jose, CA, United States",
        description="A full official job description body with plenty of content.",
        is_list_only=False,
        raw_payload={"published_date": "2026-11-12T03:31:28.210Z", "date_posted": "2026-11-12T03:31:28Z"},
    )
    assert _needs_gh_detail(raw, existing) is True


def test_needs_gh_detail_stays_false_when_unchanged():
    raw = SimpleNamespace(
        title="Software Engineer, New Grad",
        location="San Francisco, United States",
        payload={"publishedAt": "2026-08-05T20:25:44Z"},
    )
    existing = SimpleNamespace(
        title="Software Engineer, New Grad",
        location="San Francisco, United States",
        description="A full official job description body with plenty of content.",
        is_list_only=False,
        raw_payload={"publishedAt": "2026-08-05T20:25:44Z"},
    )
    assert _needs_gh_detail(raw, existing) is False


def test_newer_official_date_posted_advances_forward_only():
    now = datetime(2026, 12, 29, 6, 0, 0, tzinfo=timezone.utc)
    existing = {"date_posted": "2026-11-12T03:31:28Z", "published_date": "2026-11-12T03:31:28.210Z"}

    # Strictly newer official published_date advances forward
    bumped = {"published_date": "2026-12-28T23:30:19.123Z"}
    assert _newer_official_date_posted(existing, bumped, now) == "2026-12-28T23:30:19Z"

    # Equal timestamp does not trigger churn
    same = {"published_date": "2026-11-12T03:31:28Z"}
    assert _newer_official_date_posted(existing, same, now) is None

    # Older timestamp does not regress date_posted
    older = {"published_date": "2026-10-01T00:00:00Z"}
    assert _newer_official_date_posted(existing, older, now) is None

    # Implausible future timestamp (>24h ahead) is rejected
    future = {"published_date": "2027-03-01T00:00:00Z"}
    assert _newer_official_date_posted(existing, future, now) is None

    # Missing timestamp never fabricates a date
    assert _newer_official_date_posted(existing, {"title": "No Date"}, now) is None


def test_should_close_missing_bulk_job_guards():
    now = datetime(2026, 12, 29, 6, 0, 0, tzinfo=timezone.utc)

    # Ready to close: OPEN, missing_streak >= 3, unseen >= 12h
    ghost = SimpleNamespace(
        status=JobStatus.OPEN,
        missing_streak=3,
        last_seen_at=now - timedelta(hours=13),
    )
    assert _should_close_missing_bulk_job(ghost, now, enabled=True, min_streak=3, min_age_hours=12) is True

    # Kill-switch disables closing
    assert _should_close_missing_bulk_job(ghost, now, enabled=False, min_streak=3, min_age_hours=12) is False

    # Streak < 3 must not close
    streak_two = SimpleNamespace(
        status=JobStatus.OPEN,
        missing_streak=2,
        last_seen_at=now - timedelta(hours=48),
    )
    assert _should_close_missing_bulk_job(streak_two, now, enabled=True, min_streak=3, min_age_hours=12) is False

    # Recent blip (<12h) must not close even with high streak (e.g. 4-min poll interval)
    recent_blip = SimpleNamespace(
        status=JobStatus.OPEN,
        missing_streak=5,
        last_seen_at=now - timedelta(hours=2),
    )
    assert _should_close_missing_bulk_job(recent_blip, now, enabled=True, min_streak=3, min_age_hours=12) is False

    # Already closed stays untouched
    already_closed = SimpleNamespace(
        status=JobStatus.CLOSED,
        missing_streak=10,
        last_seen_at=now - timedelta(days=5),
    )
    assert _should_close_missing_bulk_job(already_closed, now, enabled=True, min_streak=3, min_age_hours=12) is False
