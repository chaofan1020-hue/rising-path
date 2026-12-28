"""Public ATS adapters. Add company-specific adapters without changing the pipeline."""
from abc import ABC, abstractmethod
import asyncio
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from html import unescape
from html.parser import HTMLParser
import json
import math
import re
from typing import Any, Mapping
from urllib.parse import parse_qs, parse_qsl, unquote, urlencode, urljoin, urlparse, urlsplit, urlunsplit
import xml.etree.ElementTree as ET

import httpx

from app.config import get_settings
from app.workday_pacing import paced_workday_request


@dataclass(frozen=True)
class RawJob:
    external_job_id: str | None
    title: str
    url: str
    location: str | None
    department: str | None
    description: str | None
    payload: dict[str, Any]


def _official_listing_payload(payload: dict[str, Any], description: Any) -> dict[str, Any]:
    """Mark an official ATS listing as detail-backed only when the body is complete.

    Short teasers (Phenom ``descriptionTeaser`` is typically ~200 characters)
    must not set ``detail_status=fetched_json``. That marker makes scheduled
    repair skip the row, and a later listing refresh would otherwise replace a
    hydrated official detail with the teaser.
    """

    result = dict(payload or {})
    text = str(description).strip() if description not in (None, "") else ""
    if len(text) >= 300:
        result.setdefault("detail_status", "fetched_json")
        result.setdefault("metadata_quality", "official_ats_detail")
    elif text:
        result.setdefault("description_source", "official_listing_teaser")
        result.setdefault("description_status", "listing_teaser_only")
    return result


def _decode_official_html_text(value: Any) -> str | None:
    if value in (None, "", [], {}):
        return None
    text = unescape(str(value)).replace("\x00", "").strip()
    if "&lt;" in text[:500] or "&#60;" in text[:500]:
        text = unescape(text).replace("\x00", "").strip()
    return text or None


def _normalize_iso_date(value: Any, *, now: datetime | None = None) -> str | None:
    """Convert ATS timestamps (ISO, Unix s/ms, RFC-2822, Workday relative) into UTC ISO-8601."""
    if value in (None, ""):
        return None
    ref = now or datetime.now(timezone.utc)
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        ts = float(value)
        if ts <= 0:
            return None
        if ts >= 1e14:
            ts = ts / 1_000_000.0
        elif ts >= 1e11:
            ts = ts / 1_000.0
        try:
            dt = datetime.fromtimestamp(ts, tz=timezone.utc)
        except (OverflowError, OSError, ValueError):
            return None
        if 2010 <= dt.year <= 2100:
            return dt.strftime("%Y-%m-%dT%H:%M:%SZ")
        return None
    raw = str(value).strip()
    if not raw:
        return None
    if re.fullmatch(r"\d{10,16}", raw):
        return _normalize_iso_date(int(raw), now=ref)
    low = re.sub(r"\s+", " ", raw).casefold()
    rel = re.sub(r"^posted\s*[:\-]?\s+", "", low)
    if rel in {"today", "just posted"}:
        return ref.strftime("%Y-%m-%dT%H:%M:%SZ")
    if rel == "yesterday":
        return (ref - timedelta(days=1)).strftime("%Y-%m-%dT%H:%M:%SZ")
    m_days = re.search(r"(\d+)\s*\+?\s*days?\s+ago", rel)
    if m_days:
        days = min(max(int(m_days.group(1)), 1), 3650)
        return (ref - timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%SZ")
    cleaned = re.sub(r"^\s*(?:posted|date\s*posted|updated)\s*[:\-]?\s*", "", raw, flags=re.IGNORECASE).strip()
    iso_candidate = re.sub(r"\s+(?:UTC|GMT)$", "+00:00", cleaned, flags=re.IGNORECASE)
    if iso_candidate.endswith("Z"):
        iso_candidate = iso_candidate[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(iso_candidate)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        dt = dt.astimezone(timezone.utc)
        if 2010 <= dt.year <= 2100:
            return dt.strftime("%Y-%m-%dT%H:%M:%SZ")
    except ValueError:
        pass
    try:
        dt = parsedate_to_datetime(cleaned)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        dt = dt.astimezone(timezone.utc)
        if 2010 <= dt.year <= 2100:
            return dt.strftime("%Y-%m-%dT%H:%M:%SZ")
    except (TypeError, ValueError):
        pass
    # Java Date.toString() ("Sun Dec 06 02:00:00 UTC 2026") and human month-day-year dates
    cleaned_tz = re.sub(r"\s+(?:UTC|GMT|EST|EDT|PST|PDT|CST|CDT|CET|CEST|BST|IST)\s+(\d{4})$", r" \1", cleaned)
    for fmt in (
        "%a %b %d %H:%M:%S %Y",
        "%b %d, %Y",
        "%B %d, %Y",
        "%d %b %Y",
        "%d %B %Y",
        "%d-%b-%Y",
        "%d-%B-%Y",
        "%b %d %Y",
        "%B %d %Y",
        "%Y/%m/%d",
    ):
        try:
            dt = datetime.strptime(cleaned_tz, fmt).replace(tzinfo=timezone.utc)
            if 2010 <= dt.year <= 2100:
                return dt.strftime("%Y-%m-%dT%H:%M:%SZ")
        except ValueError:
            continue
    return None


def _extract_phenom_location(phenom_job: dict[str, Any]) -> str | None:
    """Pick the single cleanest location string from a Phenom detail payload."""
    for key in ("cityStateCountry", "location", "cityState"):
        val = phenom_job.get(key)
        if isinstance(val, str):
            cleaned = re.sub(r"\s+", " ", val).strip(" ,;|")
            if cleaned and "{" not in cleaned and not re.match(r"^\d+\s+locations?$", cleaned, re.I):
                return cleaned
    parts: list[str] = []
    for key in ("city", "state", "country"):
        val = phenom_job.get(key)
        if isinstance(val, str):
            cleaned = re.sub(r"\s+", " ", val).strip(" ,;|")
            if cleaned and cleaned.casefold() not in {p.casefold() for p in parts}:
                parts.append(cleaned)
    if parts:
        return ", ".join(parts)
    multi = phenom_job.get("multi_location") or phenom_job.get("multi_location_array")
    if isinstance(multi, list):
        locs: list[str] = []
        for item in multi:
            if isinstance(item, str) and item.strip():
                locs.append(item.strip())
            elif isinstance(item, dict):
                loc = item.get("location") or item.get("cityStateCountry")
                if isinstance(loc, str) and loc.strip():
                    locs.append(loc.strip())
        if locs:
            return "; ".join(dict.fromkeys(locs[:5]))
    return None


def _format_jsonld_salary(base_salary: Any) -> str | None:
    """Format an explicit schema.org JobPosting baseSalary block without guessing."""
    if not isinstance(base_salary, dict):
        return None
    currency = str(base_salary.get("currency") or "").strip().upper()
    val = base_salary.get("value")
    if not isinstance(val, dict):
        return None
    lo = val.get("minValue")
    hi = val.get("maxValue")
    single = val.get("value")
    unit_raw = str(val.get("unitText") or "").strip().upper()
    unit_map = {"YEAR": "year", "MONTH": "month", "WEEK": "week", "DAY": "day", "HOUR": "hour"}
    unit = unit_map.get(unit_raw, "")

    def _num(x: Any) -> str | None:
        if x in (None, ""):
            return None
        try:
            f = float(x)
            if not math.isfinite(f) or f <= 0:
                return None
            return f"{int(round(f)):,}" if abs(f - round(f)) < 1e-6 else f"{f:,.2f}"
        except (TypeError, ValueError):
            return None

    lo_s, hi_s, single_s = _num(lo), _num(hi), _num(single)
    amount = f"{lo_s} - {hi_s}" if (lo_s and hi_s) else (lo_s or hi_s or single_s)
    if not amount or not currency:
        return None
    return f"{currency} {amount}" + (f" / {unit}" if unit else "")


def _phenom_ddo(text: str) -> dict[str, Any]:
    marker = "phApp.ddo"
    index = text.find(marker)
    if index < 0:
        raise ValueError("Phenom page did not contain phApp.ddo")
    start = text.find("=", index) + 1
    if start <= 0:
        raise ValueError("Phenom page did not contain a DDO assignment")
    value, _ = json.JSONDecoder().raw_decode(text[start:].lstrip())
    if not isinstance(value, dict):
        raise ValueError("Phenom DDO was not an object")
    return value


def _phenom_job_detail(html: str) -> dict[str, Any] | None:
    if "phApp.ddo" not in html or "jobDetail" not in html:
        return None
    try:
        ddo = _phenom_ddo(html)
    except (ValueError, json.JSONDecodeError):
        return None
    job_detail = ddo.get("jobDetail")
    if not isinstance(job_detail, dict):
        return None
    data = job_detail.get("data")
    if not isinstance(data, dict):
        return None
    job = data.get("job")
    return job if isinstance(job, dict) and job else None


class _JsonLdParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.in_script = False
        self.parts: list[str] = []
        self.documents: list[Any] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag == "script" and dict(attrs).get("type", "").lower() == "application/ld+json":
            self.in_script = True; self.parts = []

    def handle_data(self, data: str) -> None:
        if self.in_script:
            self.parts.append(data)

    def handle_endtag(self, tag: str) -> None:
        if tag == "script" and self.in_script:
            try:
                self.documents.append(json.loads("".join(self.parts)))
            except json.JSONDecodeError:
                pass
            self.in_script = False


class _TalentBrewParser(HTMLParser):
    """Parser for TalentBrew's public job-search markup and AJAX fragments."""

    void_tags = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}

    def __init__(self) -> None:
        super().__init__()
        self.search_attrs: dict[str, str] = {}
        self.filter_attrs: dict[str, str] = {}
        self.jobs: list[dict[str, str]] = []
        self.in_job = False
        self.job_mode = ""  # "legacy" or "generic"
        self.job_depth = 0
        self.current: dict[str, str] = {}
        self.tag_stack: list[tuple[str, str | None, str | None]] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        values = {key: value or "" for key, value in attrs}
        if values.get("id") == "search-results":
            self.search_attrs = values
        elif values.get("id") == "search-filters":
            self.filter_attrs = values
        classes = set(values.get("class", "").split())
        if tag == "li" and not self.in_job:
            if "section3__search-results-li" in classes:
                self.in_job, self.job_mode, self.job_depth, self.current, self.tag_stack = True, "legacy", 1, {}, []
                return
            # Modern Radancy/TalentBrew job cards are <li> elements containing
            # an anchor with data-job-id (Arm, Intuit, L'Oreal, L3Harris, UHG).
            self.in_job, self.job_mode, self.job_depth, self.current, self.tag_stack = True, "generic", 1, {}, []
            cat = values.get("data-category", "").strip()
            if cat and cat.casefold() != "multiple categories":
                self.current["department"] = cat
            return
        if not self.in_job:
            return
        if tag == "br" and self.tag_stack and self.tag_stack[-1][2] == "location":
            existing_loc = self.current.get("location", "").strip()
            if existing_loc and not existing_loc.endswith(";"):
                self.current["location"] = f"{existing_loc};"
            return
        if tag not in self.void_tags:
            self.job_depth += 1
        parent_context = self.tag_stack[-1][1] if self.tag_stack else None
        context = parent_context
        target: str | None = None
        if self.job_mode == "legacy":
            if tag == "a" and "section3__search-results-a" in classes:
                self.current["url"] = values.get("href", "")
                self.current["id"] = values.get("data-job-id", "")
            if tag == "h2" and "section3__job-title" in classes:
                target = "title"
            elif tag == "span" and "job-location" in classes:
                context = "location"
            elif tag == "span" and "job-category" in classes:
                context = "department"
            elif tag == "span" and "section3__job-info" in classes:
                target = parent_context
        else:
            if tag == "a" and values.get("data-job-id") and values.get("href"):
                self.current["url"] = values.get("href", "")
                self.current["id"] = values.get("data-job-id", "")
                if values.get("data-title"):
                    self.current["data_title"] = values["data-title"].strip()
                context = "anchor"
                target = "anchor_text"
            elif tag in {"h2", "h3"} and parent_context == "anchor":
                target = "title"
            elif tag == "span" and (
                ({"job-location", "location"} & classes)
                or any(cls.endswith(("__result-location", "-location")) for cls in classes)
            ):
                context = "location"
                target = "location"
            elif tag == "span" and (
                ({"job-category", "category"} & classes)
                or any(cls.endswith(("__result-category", "-category")) for cls in classes)
            ):
                context = "department"
                target = "department"
            elif tag == "span" and parent_context in {"location", "department"}:
                target = parent_context
        if tag not in self.void_tags:
            self.tag_stack.append((tag, context, target))

    def handle_data(self, data: str) -> None:
        if not self.in_job or not self.tag_stack:
            return
        text = re.sub(r"\s+", " ", unescape(data)).strip()
        target = self.tag_stack[-1][2]
        if text and target:
            self.current[target] = f"{self.current.get(target, '')} {text}".strip()

    def handle_endtag(self, tag: str) -> None:
        if not self.in_job or tag in self.void_tags:
            return
        if tag != "li" and self.tag_stack:
            self.tag_stack.pop()
        self.job_depth -= 1
        if tag == "li" and self.job_depth <= 0:
            if self.job_mode == "generic":
                title = (self.current.get("title") or self.current.get("data_title") or self.current.get("anchor_text") or "").strip()
                if title:
                    self.current["title"] = title
                dept = (self.current.get("department") or "").strip()
                if dept.casefold() in {"multiple categories", "all categories"}:
                    self.current.pop("department", None)
            if self.current.get("title") and self.current.get("url") and (self.job_mode == "legacy" or self.current.get("id")):
                self.jobs.append(self.current)
            self.in_job = False
            self.job_mode = ""
            self.current, self.tag_stack = {}, []


class _AvatureJobParser(HTMLParser):
    """Parse publicly rendered Avature search-result cards."""

    def __init__(self) -> None:
        super().__init__()
        self.jobs: list[dict[str, str]] = []
        self.in_result = False
        self.depth = 0
        self.in_title = False
        self.in_subtitle = False
        self.in_location = False
        self.current: dict[str, str] = {}
        self.subtitle_parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        values = {key: value or "" for key, value in attrs}
        classes = values.get("class", "").split()
        if tag == "article" and "article--result" in classes:
            self.in_result, self.depth, self.current, self.subtitle_parts = True, 1, {}, []
            self.in_location = False
            return
        if not self.in_result:
            return
        if tag not in {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}:
            self.depth += 1
        if tag == "h3" and "article__header__text__title" in classes:
            self.in_title = True
        elif tag == "div" and "article__header__text__subtitle" in classes:
            self.in_subtitle = True
        elif tag == "span" and "paragraph_inner-span" in classes and not self.current.get("location"):
            # Avature portals commonly publish location as the first plain paragraph span.
            self.in_location = True
        elif tag == "a" and self.in_title and values.get("href"):
            self.current["url"] = values["href"]

    def handle_data(self, data: str) -> None:
        if not self.in_result:
            return
        text = data.strip()
        if not text:
            return
        if self.in_title:
            self.current["title"] = f"{self.current.get('title', '')} {text}".strip()
        elif self.in_location:
            self.current["location"] = f"{self.current.get('location', '')} {text}".strip()
        elif self.in_subtitle:
            self.subtitle_parts.append(text)

    def handle_endtag(self, tag: str) -> None:
        if not self.in_result:
            return
        if tag == "h3":
            self.in_title = False
        elif tag == "span" and self.in_location:
            self.in_location = False
        elif tag == "div" and self.in_subtitle:
            self.in_subtitle = False
        self.depth -= 1
        if tag == "article" and self.depth == 0:
            if self.current.get("title") and self.current.get("url"):
                if self.subtitle_parts:
                    self.current["subtitle"] = " | ".join(dict.fromkeys(self.subtitle_parts))
                self.jobs.append(self.current)
            self.in_result = False


class NotModified(Exception):
    """A conditional GET was answered with 304 Not Modified."""


# Conditional-request state for the current poll. bulk_poll sets this around a
# single board fetch when the vendor supports ETag, so a board whose content did
# not change costs one 304 with an empty body instead of the full payload.
#
# Why this exists (measured 2026-12-01): a single lever board is 54 MB and
# greenhouse/spacex 37 MB, which put the fleet at ~8.6 GB/hour (~200 GB/day) of
# egress and was the real cause of the 60 s+ polls - not database writes.
# greenhouse, lever and ashby all revalidate to "304, 0 bytes", so this removes
# ~95% of that traffic.
#
# ContextVar, not an instance attribute: connector objects are module-level
# singletons shared by 12 poll threads, so per-board state on `self` would race.
_CONDITIONAL: "ContextVar[dict[str, Any] | None]" = ContextVar("conditional_get", default=None)


def set_conditional_get(state: dict[str, Any] | None) -> Any:
    """Arm conditional requests for this thread's next fetch. Returns a token."""
    return _CONDITIONAL.set(state)


def reset_conditional_get(token: Any) -> None:
    _CONDITIONAL.reset(token)


class Connector(ABC):
    @abstractmethod
    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]: ...

    async def get_json(self, url: str) -> Any:
        source = urlparse(url)
        origin = f"{source.scheme}://{source.netloc}" if source.netloc else None
        headers = {
            "User-Agent": get_settings().crawler_user_agent,
            "Accept": "application/json, text/plain, */*",
            "Content-Type": "application/json",
        }
        if origin:
            headers.update({"Origin": origin, "Referer": url})
        state = _CONDITIONAL.get()
        if state:
            if state.get("if_none_match"):
                headers["If-None-Match"] = state["if_none_match"]
        # Bulk polls can pass a longer timeout: a few boards are legitimately slow
        # (greenhouse/spacex returns 3 MB in 28 s = ~108 KB/s), and the interactive
        # 30 s default made those boards time out on every single poll.
        timeout = float(state.get("timeout") or 30) if state else 30
        async with httpx.AsyncClient(headers=headers, timeout=timeout, follow_redirects=True) as client:
            response = await client.get(url)
            if response.status_code == 304:
                # Unchanged since the etag we sent: no body to parse. Only reachable
                # when bulk_poll armed this poll, so other callers never see it.
                if state is not None:
                    state["not_modified"] = True
                raise NotModified(url)
            response.raise_for_status()
            if state is not None:
                etag = response.headers.get("etag")
                if etag:
                    state["etag"] = etag
            return response.json()

    async def get_text(self, url: str, accept: str = "application/xml, text/xml, text/html, */*") -> str:
        headers = {
            "User-Agent": get_settings().crawler_user_agent,
            "Accept": accept,
        }
        state = _CONDITIONAL.get()
        if state and state.get("if_none_match"):
            headers["If-None-Match"] = state["if_none_match"]
        timeout = float(state.get("timeout") or 30) if state else 30
        async with httpx.AsyncClient(headers=headers, timeout=timeout, follow_redirects=True) as client:
            response = await client.get(url)
            if response.status_code == 304:
                if state is not None:
                    state["not_modified"] = True
                raise NotModified(url)
            response.raise_for_status()
            if state is not None:
                etag = response.headers.get("etag")
                if etag:
                    state["etag"] = etag
            return response.text


class _VisibleTextParser(HTMLParser):
    """Extract readable text from a public detail page without script chrome."""

    ignored_tags = {"script", "style", "noscript", "svg", "header", "footer", "nav", "form"}

    def __init__(self) -> None:
        super().__init__()
        self._ignored = 0
        self.parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in self.ignored_tags:
            self._ignored += 1

    def handle_endtag(self, tag: str) -> None:
        if tag in self.ignored_tags and self._ignored:
            self._ignored -= 1

    def handle_data(self, data: str) -> None:
        if not self._ignored:
            text = re.sub(r"\s+", " ", unescape(data)).strip()
            if text:
                self.parts.append(text)

    @property
    def text(self) -> str:
        return "\n".join(dict.fromkeys(self.parts))


class _TalDetailParser(HTMLParser):
    """Extract explicitly labelled fields from Oleeo/TAL detail pages.

    TAL's legacy candidate template exposes job data as labelled form groups
    rather than JSON-LD.  Keeping the parser label-driven avoids inferring a
    location or department from a title slug or surrounding page chrome.
    """

    void_tags = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}
    ignored_tags = {"script", "style", "noscript", "svg"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.fields: dict[str, str] = {}
        self._depth = 0
        self._ignored = 0
        self._group_depth: int | None = None
        self._label_depth: int | None = None
        self._value_depth: int | None = None
        self._label_parts: list[str] = []
        self._value_parts: list[str] = []

    @staticmethod
    def _classes(attrs: list[tuple[str, str | None]]) -> set[str]:
        return {item.lower() for item in (dict(attrs).get("class") or "").split()}

    @staticmethod
    def _clean(parts: list[str]) -> str:
        return re.sub(r"\s+", " ", unescape(" ".join(parts))).strip()

    def _finish_group(self) -> None:
        label = self._clean(self._label_parts)
        value = self._clean(self._value_parts)
        if label and value:
            self.fields[label.casefold()] = value
        self._group_depth = None
        self._label_depth = None
        self._value_depth = None
        self._label_parts = []
        self._value_parts = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag = tag.lower()
        if tag in self.ignored_tags:
            self._ignored += 1
            return
        if self._ignored:
            return
        if tag not in self.void_tags:
            self._depth += 1
        classes = self._classes(attrs)
        if tag == "div" and "form-group" in classes and self._group_depth is None:
            self._group_depth = self._depth
            self._label_parts = []
            self._value_parts = []
        elif self._group_depth is not None and tag == "span" and "hform_lbl_text" in classes and self._label_depth is None:
            self._label_depth = self._depth
        elif self._group_depth is not None and tag == "div" and "form-control-static" in classes and self._value_depth is None:
            self._value_depth = self._depth

    def handle_data(self, data: str) -> None:
        if self._ignored or self._group_depth is None:
            return
        text = re.sub(r"\s+", " ", unescape(data)).strip()
        if not text:
            return
        if self._label_depth is not None and self._depth >= self._label_depth:
            self._label_parts.append(text)
        elif self._value_depth is not None and self._depth >= self._value_depth:
            self._value_parts.append(text)

    def handle_endtag(self, tag: str) -> None:
        tag = tag.lower()
        if tag in self.ignored_tags:
            if self._ignored:
                self._ignored -= 1
            return
        if self._ignored or tag in self.void_tags:
            return
        closing_depth = self._depth
        if self._label_depth == closing_depth:
            self._label_depth = None
        if self._value_depth == closing_depth:
            self._value_depth = None
        if self._group_depth == closing_depth:
            self._finish_group()
        self._depth = max(0, self._depth - 1)


def _canonical_detail_request_url(url: str) -> str:
    """Remove TAL's ``instant=apply`` flag while preserving the canonical URL."""

    parsed = urlsplit(url)
    hostname = (parsed.hostname or "").lower()
    if not (hostname == "tal.net" or hostname.endswith(".tal.net")):
        return url
    query = urlencode(
        [(key, value) for key, value in parse_qsl(parsed.query, keep_blank_values=True)
         if not (key.casefold() == "instant" and value.casefold() == "apply")],
        doseq=True,
    )
    return urlunsplit((parsed.scheme, parsed.netloc, parsed.path, query, parsed.fragment))


def _tal_inline_field(text: str | None, label: str) -> str | None:
    """Read a field only when the TAL body labels it explicitly."""

    if not text:
        return None
    labels = (
        "job title", "division", "location", "start date", "application deadline",
        "duration", "country", "programme", "department", "business unit",
    )
    stop = "|".join(re.escape(item) for item in labels if item.casefold() != label.casefold())
    match = re.search(
        rf"\b{re.escape(label)}\s*:\s*(.+?)(?=\s+(?:{stop})\s*:|$)",
        text,
        flags=re.IGNORECASE,
    )
    value = re.sub(r"\s+", " ", match.group(1)).strip() if match else ""
    return value or None


async def fetch_public_detail(url: str, *, timeout: float = 30,
                              client: httpx.AsyncClient | None = None,
                              headers: Mapping[str, str] | None = None) -> tuple[str | None, dict[str, Any]]:
    """Fetch a permitted public job page and extract JobPosting or readable text."""

    request_url = _canonical_detail_request_url(url)
    if client is None:
        async with httpx.AsyncClient(
            headers=dict(headers or {"User-Agent": get_settings().crawler_user_agent}),
            timeout=timeout, follow_redirects=True
        ) as owned_client:
            response = await owned_client.get(request_url)
            response.raise_for_status()
    else:
        response = await client.get(request_url, headers=dict(headers) if headers else None)
        response.raise_for_status()
    parser = _JsonLdParser()
    parser.feed(response.text)
    jsonld_candidate: tuple[str, dict[str, Any]] | None = None
    for document in parser.documents:
        candidates = document if isinstance(document, list) else [document]
        for item in candidates:
            if not isinstance(item, dict):
                continue
            item_type = item.get("@type")
            if item_type == "JobPosting" or (isinstance(item_type, list) and "JobPosting" in item_type):
                description = item.get("description")
                if description:
                    location = item.get("jobLocation") or {}
                    if isinstance(location, list):
                        location = next((loc for loc in location if isinstance(loc, dict)), {})
                    address = location.get("address", {}) if isinstance(location, dict) else {}
                    if isinstance(address, dict):
                        detail_location = ", ".join(str(value).strip() for value in (
                            address.get("addressLocality"), address.get("addressRegion"), address.get("addressCountry")
                        ) if value not in (None, "")) or None
                    else:
                        detail_location = None
                    jsonld_sources: dict[str, str] = {"description": "official_payload"}
                    detail_meta: dict[str, Any] = {
                        "detail_status": "fetched_jsonld",
                        "detail_payload": item,
                        **({"detail_location": detail_location} if detail_location else {}),
                        **({"detail_department": str(item.get("industry"))} if item.get("industry") else {}),
                    }
                    if detail_location:
                        jsonld_sources["location"] = "official_payload"
                    posted_raw = item.get("datePosted") or item.get("datePostedISO") or item.get("originalPostingDate")
                    posted_iso = _normalize_iso_date(posted_raw)
                    if posted_iso:
                        detail_meta["date_posted"] = posted_iso
                        jsonld_sources["date_posted"] = "official_payload"
                    elif posted_raw not in (None, ""):
                        detail_meta["date_posted"] = posted_raw
                    valid_through_iso = _normalize_iso_date(item.get("validThrough"))
                    if valid_through_iso:
                        detail_meta["valid_through"] = valid_through_iso
                        jsonld_sources["valid_through"] = "official_payload"
                    emp_type = item.get("employmentType")
                    if isinstance(emp_type, list):
                        emp_type = next((str(x).strip() for x in emp_type if str(x).strip()), None)
                    elif emp_type not in (None, ""):
                        emp_type = str(emp_type).strip()
                    if emp_type:
                        detail_meta["employment_type"] = emp_type
                        jsonld_sources["employment_type"] = "official_payload"
                    loc_type = str(item.get("jobLocationType") or "").strip().upper()
                    if loc_type == "TELECOMMUTE":
                        detail_meta["workplace_type"] = "Remote"
                        jsonld_sources["workplace_type"] = "official_payload"
                    formatted_salary = _format_jsonld_salary(item.get("baseSalary"))
                    if formatted_salary:
                        detail_meta["salary_range"] = formatted_salary
                        jsonld_sources["salary_range"] = "official_payload"
                    detail_meta["structured_field_sources"] = jsonld_sources
                    description_text = _decode_official_html_text(description) or str(description)
                    if len(description_text.strip()) < 300:
                        # Meta keeps the meta description short but publishes
                        # the responsibilities and qualifications alongside it
                        # in the same public JobPosting JSON-LD document.
                        # Combine those explicitly labelled fields so the
                        # feature store receives the complete official body.
                        labelled_parts = [description_text]
                        for field in (
                            "responsibilities", "qualifications", "preferredQualifications",
                            "experienceRequirements", "educationRequirements", "skills",
                        ):
                            value = item.get(field)
                            if value not in (None, "", []):
                                if isinstance(value, list):
                                    value = "\n".join(str(part) for part in value)
                                labelled_parts.append(re.sub(r"\s+", " ", unescape(str(value))).strip())
                        description_text = "\n".join(
                            part for part in dict.fromkeys(labelled_parts) if part
                        )
                    # Some publishers put only a teaser in JSON-LD while the
                    # same public page contains the full readable body.
                    # Keep the candidate and let the visible-text pass below
                    # choose the longer official representation.
                    jsonld_candidate = (description_text, detail_meta)
                    if len(description_text.strip()) >= 300 and "phApp.ddo" not in response.text:
                        return description_text, detail_meta

    phenom_job = _phenom_job_detail(response.text)
    if isinstance(phenom_job, dict):
        phenom_description = _decode_official_html_text(
            phenom_job.get("description") or phenom_job.get("descriptionHtml")
        )
        posted_raw = phenom_job.get("postedDate") or phenom_job.get("datePosted")
        posted = _normalize_iso_date(posted_raw) or (posted_raw if posted_raw not in (None, "") else None)
        phenom_location = _extract_phenom_location(phenom_job)
        if phenom_description:
            phenom_meta = {
                "detail_status": "fetched_json",
                "detail_payload": phenom_job,
                **({"detail_location": phenom_location} if phenom_location else {}),
                **({"date_posted": posted} if posted not in (None, "") else {}),
            }
            if jsonld_candidate is None or len(phenom_description) >= len(jsonld_candidate[0]):
                if len(phenom_description.strip()) >= 300:
                    return phenom_description, phenom_meta
                jsonld_candidate = (phenom_description, phenom_meta)
            elif jsonld_candidate is not None and posted not in (None, "") and not jsonld_candidate[1].get("date_posted"):
                jsonld_candidate[1]["date_posted"] = posted

    hostname = (urlparse(request_url).hostname or "").lower()
    if hostname.endswith(".tal.net") or hostname == "tal.net":
        tal_parser = _TalDetailParser()
        tal_parser.feed(response.text)
        fields = tal_parser.fields
        description = fields.get("job description") or fields.get("description")
        if not description:
            description = next(
                (value for label, value in fields.items()
                 if "description" in label or "overview" in label),
                None,
            )
        location = fields.get("location") or _tal_inline_field(description, "location") or fields.get("country")
        # Jefferies and some other TAL tenants publish an explicit
        # "Business Unit(s)" label instead of "Department". Treat it as a
        # department only because the field is explicitly labelled by the ATS.
        department = (
            fields.get("department")
            or fields.get("group")
            or fields.get("division")
            or fields.get("business unit(s)")
            or fields.get("business unit")
        )
        if description:
            return description, {
                "detail_status": "fetched_html",
                "detail_location": location,
                "detail_department": department,
                "detail_request_url": request_url,
            }
    text_parser = _VisibleTextParser()
    text_parser.feed(response.text)
    text = text_parser.text
    if _looks_like_page_chrome(text):
        text = ""
    if len(text) >= 300 and (jsonld_candidate is None or len(text) > len(jsonld_candidate[0])):
        return text, {"detail_status": "fetched_html"}
    if jsonld_candidate is not None:
        return jsonld_candidate
    return (text if len(text) >= 300 else None), {"detail_status": "fetched_html" if len(text) >= 300 else "detail_partial"}

class PhenomConnector(Connector):
    """Read Phenom's server-rendered public search result payload."""

    default_page_size = 10
    default_max_pages = 500

    @staticmethod
    def _ddo(text: str) -> dict[str, Any]:
        return _phenom_ddo(text)

    @staticmethod
    def _location_label(value: Any) -> str | None:
        if isinstance(value, dict):
            for key in ("location", "cityStateCountry", "cityCountry", "cityState"):
                label = value.get(key)
                if label not in (None, "", ".", "-"):
                    return str(label).strip()
            return None
        if isinstance(value, list):
            return None
        text = str(value).strip() if value not in (None, "") else ""
        if not text or text in {".", "-"} or text.startswith("{") or text.startswith("["):
            return None
        return text

    @classmethod
    def _location(cls, job: dict[str, Any]) -> str | None:
        values: list[str] = []
        for key in ("location", "cityStateCountry"):
            label = cls._location_label(job.get(key))
            if label:
                values.append(label)
                break
        for key in ("multi_location", "multi_location_array"):
            value = job.get(key)
            if not isinstance(value, list):
                continue
            for item in value:
                label = cls._location_label(item)
                if label:
                    values.append(label)
        return "; ".join(dict.fromkeys(item for item in values if item)) or None

    @staticmethod
    def _slug(value: Any) -> str:
        return re.sub(r"[^a-z0-9]+", "-", str(value or "job").lower()).strip("-") or "job"

    @classmethod
    def _raw_job(cls, source_url: str, job: dict[str, Any], config: dict[str, Any], total: int | None) -> RawJob:
        sequence = str(job.get("jobSeqNo") or job.get("jobId") or job.get("reqId") or "").strip() or None
        job_id = str(job.get("jobId") or job.get("reqId") or sequence or "").strip() or None
        title = str(job.get("title") or "Untitled").strip()
        template = config.get("detail_url_template")
        if template and sequence:
            url = str(template).format(job_seq_no=sequence, job_id=job_id or sequence, slug=cls._slug(title))
        else:
            url = unescape(str(job.get("applyUrl") or source_url))
        categories = job.get("multi_category") or job.get("multi_category_array") or []
        department = str(job.get("category") or (categories[0] if categories else "")).strip() or None
        description = job.get("descriptionTeaser")
        if not description and isinstance(job.get("ml_job_parser"), dict):
            description = job["ml_job_parser"].get("descriptionTeaser")
        # Listing teasers are not official details. Cisco teasers often exceed
        # 300 characters and must still be repaired from jobDetail.
        payload = _official_listing_payload(job, None)
        if description not in (None, "") and str(description).strip():
            payload.setdefault("description_source", "official_listing_teaser")
            payload.setdefault("description_status", "listing_teaser_only")
        posted = job.get("postedDate") or job.get("datePosted")
        if posted not in (None, "") and payload.get("date_posted") in (None, ""):
            payload["date_posted"] = posted
        employment = job.get("type") or job.get("employmentType")
        if employment not in (None, "") and payload.get("employment_type") in (None, ""):
            payload["employment_type"] = employment
        workplace = job.get("RemoteType") or job.get("workplaceType") or job.get("workplace_type")
        if workplace not in (None, "") and payload.get("workplace_type") in (None, ""):
            payload["workplace_type"] = workplace
        payload.update({
            "phenom_job_id": job_id,
            "phenom_job_seq_no": sequence,
            "phenom_apply_url": unescape(str(job.get("applyUrl") or "")),
            "source_provider_total": total,
            "source_scope": config.get("source_scope", "global"),
        })
        return RawJob(sequence or job_id, title, url, cls._location(job), department,
                       str(description) if description not in (None, "") else None, payload)

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        page_size = max(1, min(int(config.get("page_size", self.default_page_size)), 50))
        max_pages = max(1, min(int(config.get("max_pages", self.default_max_pages)), 1000))
        params = dict(config.get("params") or {})
        raw_rows: list[dict[str, Any]] = []
        reported_total: int | None = None
        headers = {
            "User-Agent": str(config.get("user_agent") or "Mozilla/5.0 (compatible; GlobalJobsPlatform/1.0)"),
            "Accept": "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
        }
        async with httpx.AsyncClient(headers=headers, timeout=float(config.get("timeout", 45)), follow_redirects=True) as client:
            for page in range(max_pages):
                page_params = dict(params)
                if page > 0:
                    page_params.update({"from": page * page_size, "s": "1"})
                response = await client.get(source_url, params=page_params or None)
                response.raise_for_status()
                ddo = self._ddo(response.text)
                search = ddo.get("eagerLoadRefineSearch") or {}
                data = search.get("data") if isinstance(search, dict) else None
                rows = data.get("jobs") if isinstance(data, dict) else None
                if not isinstance(rows, list):
                    raise ValueError("Phenom DDO did not contain eagerLoadRefineSearch.data.jobs")
                if reported_total is None:
                    try:
                        reported_total = int(search.get("totalHits")) if search.get("totalHits") is not None else None
                    except (TypeError, ValueError):
                        reported_total = None
                raw_rows.extend(row for row in rows if isinstance(row, dict))
                if not rows:
                    break
                if reported_total is not None and len(raw_rows) >= reported_total:
                    break
                if len(rows) < page_size and reported_total is None:
                    break
            else:
                raise ValueError(f"Phenom pagination exceeded max_pages={max_pages}")
        if reported_total is not None and len(raw_rows) < reported_total:
            raise ValueError(f"Phenom pagination ended early: fetched={len(raw_rows)}, reported={reported_total}")
        jobs_by_id: dict[str, RawJob] = {}
        seen_urls: set[str] = set()
        invalid = 0
        for row in raw_rows:
            job = self._raw_job(source_url, row, config, reported_total)
            if not job.external_job_id:
                invalid += 1
                continue
            norm_url = str(job.url or "").strip().lower()
            if job.external_job_id in jobs_by_id or (norm_url and norm_url in seen_urls):
                continue
            jobs_by_id[job.external_job_id] = job
            if norm_url:
                seen_urls.add(norm_url)
        jobs = list(jobs_by_id.values())
        if not jobs:
            raise ValueError("Phenom returned an empty job snapshot")
        duplicate = max(len(raw_rows) - len(jobs) - invalid, 0)
        complete = reported_total is None or len(jobs) >= reported_total
        for job in jobs:
            job.payload.update({
                "source_reported_count": len(jobs),
                "source_expected_count": reported_total or len(jobs),
                "source_complete": complete,
                "source_invalid_count": invalid,
                "source_duplicate_count": duplicate,
                "source_missing_count": max((reported_total or len(jobs)) - len(jobs), 0),
            })
        return jobs


class OfficialConnector(Connector):
    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        async with httpx.AsyncClient(headers={"User-Agent": get_settings().crawler_user_agent}, timeout=30, follow_redirects=True) as client:
            response = await client.get(source_url)
            response.raise_for_status()
        parser = _JsonLdParser(); parser.feed(response.text)
        documents: list[dict[str, Any]] = []
        for document in parser.documents:
            candidates = document if isinstance(document, list) else [document]
            documents.extend(item for item in candidates if isinstance(item, dict))
        jobs = [item for item in documents if item.get("@type") in ("JobPosting", ["JobPosting"])]
        return [RawJob(str(job.get("identifier", {}).get("value") or job.get("url") or job.get("title")), job.get("title", "Untitled"),
                       job.get("url") or source_url, self._location(job), job.get("industry"), self._description(job), job) for job in jobs]

    @staticmethod
    def _location(job: dict[str, Any]) -> str | None:
        location = job.get("jobLocation") or {}
        address = location.get("address", {}) if isinstance(location, dict) else {}
        return ", ".join(str(value) for value in (address.get("addressLocality"), address.get("addressCountry")) if value)

    @staticmethod
    def _description(job: dict[str, Any]) -> str | None:
        return job.get("description")


class GoldmanSachsConnector(Connector):
    endpoint = "https://api-higher.gs.com/gateway/api/v1/graphql"
    query = """query GetRoles($searchQueryInput: RoleSearchQueryInput!) {
      roleSearch(searchQueryInput: $searchQueryInput) {
        totalCount
        items {
          roleId corporateTitle jobTitle jobFunction division
          locations { primary country city state }
          jobType { code description }
          externalSource { sourceId }
        }
      }
    }"""

    def request_payload(self, page_number: int, page_size: int, experiences: list[str]) -> dict[str, Any]:
        return {
            "operationName": "GetRoles",
            "variables": {"searchQueryInput": {"page": {"pageSize": page_size, "pageNumber": page_number}, "sort": {"sortStrategy": "RELEVANCE", "sortOrder": "DESC"}, "filters": [], "experiences": experiences, "searchTerm": ""}},
            "query": self.query,
        }

    async def early_career_role_ids(self, client: httpx.AsyncClient, page_size: int) -> set[str]:
        """Retrieve the public Early Career category separately for reliable filtering."""
        role_ids: set[str] = set()
        page_number = 0
        while True:
            response = await client.post(self.endpoint, json=self.request_payload(page_number, page_size, ["EARLY_CAREER"]))
            response.raise_for_status()
            result = response.json().get("data", {}).get("roleSearch", {})
            page = result.get("items", [])
            role_ids.update(str(job["roleId"]) for job in page if job.get("roleId"))
            if not page or len(role_ids) >= int(result.get("totalCount") or 0) or len(page) < page_size:
                return role_ids
            page_number += 1

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        page_size = 100
        page_number = 0
        raw_jobs: list[RawJob] = []
        async with httpx.AsyncClient(headers={"User-Agent": get_settings().crawler_user_agent, "Content-Type": "application/json"}, timeout=30) as client:
            early_career_ids = await self.early_career_role_ids(client, page_size)
            while True:
                response = await client.post(self.endpoint, json=self.request_payload(page_number, page_size, ["EARLY_CAREER", "PROFESSIONAL"]))
                response.raise_for_status()
                result = response.json().get("data", {}).get("roleSearch", {})
                page = result.get("items", [])
                if not page:
                    break
                for job in page:
                    role_id = job.get("roleId") or job.get("externalSource", {}).get("sourceId")
                    source_id = job.get("externalSource", {}).get("sourceId") or role_id
                    locations = job.get("locations") or []
                    location = "; ".join(
                        ", ".join(str(value) for value in (item.get("city"), item.get("state"), item.get("country")) if value)
                        for item in locations
                    ) or None
                    raw_jobs.append(RawJob(str(role_id) if role_id else None, job.get("jobTitle", "Untitled"),
                                           f"https://higher.gs.com/roles/{source_id}", location, job.get("division"),
                                           None, {**job, "experienceCategory": "EARLY_CAREER" if str(role_id) in early_career_ids else "PROFESSIONAL"}))
                page_number += 1
                if len(raw_jobs) >= int(result.get("totalCount") or 0) or len(page) < page_size:
                    break
        return raw_jobs


class TalentBrewConnector(Connector):
    """Fetch public job listings from TalentBrew-powered career sites."""

    @staticmethod
    def _request_params(search: dict[str, str], filters: dict[str, str], page: int) -> dict[str, str | int]:
        return {
            "ActiveFacetID": search.get("data-active-facet-id", "0"),
            "CurrentPage": page,
            "RecordsPerPage": search.get("data-records-per-page", "10"),
            "Distance": search.get("data-distance", "50"),
            "RadiusUnitType": filters.get("data-radius-unit-type", "2"),
            "Keywords": search.get("data-keywords", ""), "Location": search.get("data-location", ""),
            "Latitude": search.get("data-latitude", ""), "Longitude": search.get("data-longitude", ""),
            "ShowRadius": search.get("data-show-radius", "False"), "IsPagination": "False",
            "CustomFacetName": search.get("data-custom-facet-name", ""), "FacetTerm": search.get("data-facet-term", ""),
            "FacetType": search.get("data-facet-type", "0"), "FacetFilters": "", "StaticFacets": "",
            "SearchResultsModuleName": search.get("data-search-results-module-name", ""),
            "SearchFiltersModuleName": filters.get("data-search-filters-module-name", ""),
            "SortCriteria": search.get("data-sort-criteria", "0"), "SortDirection": search.get("data-sort-direction", "0"),
            "SearchType": search.get("data-search-type", "1"),
            "CategoryFacetTerm": search.get("data-category-facet-term", ""), "CategoryFacetType": search.get("data-category-facet-type", ""),
            "LocationFacetTerm": search.get("data-location-facet-term", ""), "LocationFacetType": search.get("data-location-facet-type", ""),
            "KeywordType": search.get("data-keyword-type", ""), "LocationType": search.get("data-location-type", ""),
            "LocationPath": search.get("data-location-path", ""), "OrganizationIds": search.get("data-organization-ids", ""),
            "RefinedKeywords": "", "PostalCode": search.get("data-postal-code", ""), "ResultsType": search.get("data-results-type", "0"),
            "fc": filters.get("data-filtered-categories", ""), "fl": filters.get("data-filtered-locations", ""),
            "fcf": filters.get("data-filtered-custom-facet", ""), "afc": filters.get("data-filtered-advanced-categories", ""),
            "afl": filters.get("data-filtered-advanced-locations", ""), "afcf": filters.get("data-filtered-advanced-custom-facet", ""),
        }

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        ua = str(config.get("user_agent") or "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        max_pages = max(1, min(int(config.get("max_pages", 600)), 1000))
        headers = {"User-Agent": ua, "Accept": "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8", "Accept-Language": "en-US,en;q=0.9"}
        async with httpx.AsyncClient(headers=headers, timeout=float(config.get("timeout", 45)), follow_redirects=True) as client:
            response = await client.get(source_url)
            response.raise_for_status()
            parser = _TalentBrewParser(); parser.feed(response.text)
            if not parser.search_attrs:
                raise ValueError("TalentBrew search page did not contain public search-result metadata")
            pages = min(max(int(parser.search_attrs.get("data-total-pages") or 1), 1), max_pages)
            expected_raw = parser.search_attrs.get("data-total-results")
            expected = int(expected_raw) if expected_raw and expected_raw.isdigit() else None
            all_jobs = list(parser.jobs)
            results_url = config.get("results_url") or f"{str(response.url).rstrip('/')}/results"
            start_page = 1 if not all_jobs else 2
            ajax_headers = {"X-Requested-With": "XMLHttpRequest", "Referer": str(response.url), "Accept": "application/json, text/javascript, */*; q=0.01"}
            for page in range(start_page, pages + 1):
                result_response = await client.get(results_url, params=self._request_params(parser.search_attrs, parser.filter_attrs, page), headers=ajax_headers)
                result_response.raise_for_status()
                fragment = result_response.json().get("results", "")
                page_parser = _TalentBrewParser(); page_parser.feed(fragment)
                if not page_parser.jobs:
                    break
                all_jobs.extend(page_parser.jobs)
        unique: dict[str, dict[str, str]] = {job.get("id") or job["url"]: job for job in all_jobs}
        total = len(unique)
        base_url = str(response.url)
        return [RawJob(job.get("id") or None, job["title"], urljoin(base_url, job["url"]), job.get("location") or None,
                       job.get("department") or None, None, {
                           "talentbrew_job_id": job.get("id"),
                           "source_reported_count": total,
                           "source_expected_count": expected or total,
                           "source_complete": expected is None or total >= int(expected * 0.9),
                       }) for job in unique.values()]


def _greenhouse_metadata_value(metadata: Any, pattern: str) -> str | None:
    """Read a labelled Greenhouse metadata value. Booleans are skipped."""

    if not isinstance(metadata, list):
        return None
    matcher = re.compile(pattern, re.IGNORECASE)
    for item in metadata:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or item.get("key") or item.get("label") or "")
        if not matcher.search(name):
            continue
        value = item.get("value")
        if isinstance(value, bool) or value in (None, "", [], {}):
            continue
        text = str(value).strip()
        if text:
            return text
    return None


def _greenhouse_amount(value: Any) -> int | None:
    """Turn Greenhouse's stringified float (``"320000.0"``) into an int."""

    try:
        number = float(str(value).strip())
    except (TypeError, ValueError):
        return None
    if number <= 0:
        return None
    return round(number)


def _greenhouse_metadata_currency(metadata: Any) -> str | None:
    """Read Greenhouse's structured pay range out of ``metadata``.

    Pay-transparency states require the board to publish the band, and Greenhouse
    exposes it as a ``currency_range`` metadata entry. Live shape (datadog,
    2026-12-14, 221 of 405 postings):

        {"name": "Pay Transparency Range", "value_type": "currency_range",
         "value": {"unit": "USD", "min_value": "320000.0", "max_value": "400000.0"}}

    Returns ``"USD 320,000 - 400,000"``; an entry with neither bound, or with a
    zero/negative bound only, is skipped rather than turned into a fake range.
    """

    if not isinstance(metadata, list):
        return None
    for item in metadata:
        if not isinstance(item, dict):
            continue
        if str(item.get("value_type") or "").strip().lower() != "currency_range":
            continue
        value = item.get("value")
        if not isinstance(value, dict):
            continue
        low = _greenhouse_amount(value.get("min_value"))
        high = _greenhouse_amount(value.get("max_value"))
        if low is not None and high is not None and low > high:
            low, high = high, low
        if low is None and high is None:
            continue
        if low is not None and high is not None:
            span = f"{low:,} - {high:,}"
        else:
            span = f"{low if low is not None else high:,}"
        unit = str(value.get("unit") or "").strip().upper()
        return f"{unit} {span}".strip()
    return None


class GreenhouseConnector(Connector):
    @staticmethod
    def _build_raw_job(board: str, source_url: str, j: dict[str, Any]) -> RawJob | None:
        external_id = str(j.get("id")) if j.get("id") is not None else None
        if not external_id:
            return None
        location = j.get("location") or {}
        location_name = location.get("name") if isinstance(location, dict) else location
        departments = j.get("departments") or []
        department_names = [
            str(item.get("name")).strip()
            for item in departments
            if isinstance(item, dict) and item.get("name") not in (None, "")
        ]
        description = j.get("content")
        payload = _official_listing_payload(j, description)
        posted = j.get("first_published") or j.get("firstPublished")
        if posted not in (None, "") and payload.get("date_posted") in (None, ""):
            payload["date_posted"] = _normalize_iso_date(posted) or posted
        workplace = _greenhouse_metadata_value(j.get("metadata"), r"workplace|remote|location\s*type")
        # "Time Type" is how Greenhouse labels full-time/contract work on
        # most boards; without it every datadog row had employment null
        # while the payload said "Full time" 405/405 times.
        employment = _greenhouse_metadata_value(
            j.get("metadata"),
            r"employment|job\s*type|commitment|schedule|time\s*type|worker\s*type",
        )
        pay = _greenhouse_metadata_currency(j.get("metadata"))
        if workplace and payload.get("workplace_type") in (None, ""):
            payload["workplace_type"] = workplace
        if employment and payload.get("employment_type") in (None, ""):
            payload["employment_type"] = employment
        if pay and payload.get("salary_range") in (None, ""):
            payload["salary_range"] = pay
        deadline = j.get("application_deadline") or j.get("valid_through")
        if deadline not in (None, "") and payload.get("valid_through") in (None, ""):
            payload["valid_through"] = _normalize_iso_date(deadline) or deadline
        sources = dict(payload.get("structured_field_sources") or {})
        if location_name not in (None, ""):
            sources.setdefault("location", "official_payload")
        if department_names:
            sources.setdefault("department", "official_payload")
        if payload.get("date_posted") not in (None, ""):
            sources.setdefault("date_posted", "official_payload")
        if payload.get("workplace_type") not in (None, ""):
            sources.setdefault("workplace_type", "official_payload")
        if payload.get("employment_type") not in (None, ""):
            sources.setdefault("employment_type", "official_payload")
        if payload.get("salary_range") not in (None, ""):
            sources.setdefault("salary_range", "official_payload")
        if payload.get("valid_through") not in (None, ""):
            sources.setdefault("valid_through", "official_payload")
        if description not in (None, ""):
            sources.setdefault("description", "official_description")
        payload["structured_field_sources"] = sources
        payload["greenhouse_board"] = board
        return RawJob(
            external_id,
            j.get("title", "Untitled"),
            j.get("absolute_url") or source_url,
            location_name,
            ", ".join(department_names) if department_names else None,
            description,
            payload,
        )

    async def fetch_job_details(
        self,
        board: str,
        source_url: str,
        job_ids: list[str],
        concurrency: int = 6,
        timeout: float = 20.0,
    ) -> dict[str, RawJob]:
        """X1-2 (O3): fetch full Greenhouse job details only for delta job IDs."""
        clean_ids = list(dict.fromkeys(str(jid).strip() for jid in job_ids if str(jid).strip()))
        if not clean_ids:
            return {}
        sem = asyncio.Semaphore(max(1, int(concurrency or 6)))
        results: dict[str, RawJob] = {}

        async def _fetch_one(jid: str) -> None:
            async with sem:
                token = set_conditional_get({"timeout": timeout})
                try:
                    data = await self.get_json(f"https://boards-api.greenhouse.io/v1/boards/{board}/jobs/{jid}")
                    if isinstance(data, dict):
                        raw = self._build_raw_job(board, source_url, data)
                        if raw and raw.external_job_id:
                            results[str(raw.external_job_id)] = raw
                except Exception:  # noqa: BLE001 - single disappeared job must not fail the board
                    return
                finally:
                    reset_conditional_get(token)

        await asyncio.gather(*(_fetch_one(jid) for jid in clean_ids))
        return results

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        raw_boards = config.get("board_tokens", config.get("board_token"))
        if raw_boards in (None, "", []):
            raw_boards = source_url.rstrip("/").split("/")[-1]
        if isinstance(raw_boards, str):
            boards = [raw_boards.strip()]
        else:
            boards = [str(item).strip() for item in raw_boards if str(item).strip()]
        boards = list(dict.fromkeys(item for item in boards if item))
        if not boards:
            raise ValueError("Greenhouse requires board_token or board_tokens")

        jobs_by_id: dict[str, RawJob] = {}
        invalid = 0
        raw_count = 0
        fetch_content = bool(config.get("fetch_content", True))
        for board in boards:
            suffix = "?content=true" if fetch_content else ""
            data = await self.get_json(f"https://boards-api.greenhouse.io/v1/boards/{board}/jobs{suffix}")
            listings = data.get("jobs") if isinstance(data, dict) else None
            if not isinstance(listings, list):
                raise ValueError(f"Greenhouse board {board} did not return a job list")
            for j in listings:
                if not isinstance(j, dict):
                    invalid += 1
                    continue
                raw_count += 1
                raw = self._build_raw_job(board, source_url, j)
                if not raw or not raw.external_job_id:
                    invalid += 1
                    continue
                jobs_by_id.setdefault(raw.external_job_id, raw)

        jobs = list(jobs_by_id.values())
        if not jobs:
            # A board answering 200 with an empty list is a legitimate empty
            # board (the company has no open roles today), not a failure:
            # counting it as one paused the board forever, and nothing ever
            # revives a paused board. Only an empty result parsed out of a
            # NON-empty payload is a real parse failure.
            if raw_count == 0 and invalid == 0:
                return []
            raise ValueError("Greenhouse returned an empty job snapshot")
        official_count = len(jobs)
        duplicate = max(raw_count - official_count - invalid, 0)
        for job in jobs:
            job.payload.setdefault("source_reported_count", official_count)
            job.payload.setdefault("source_expected_count", official_count)
            job.payload.setdefault("source_complete", True)
            job.payload.setdefault("source_invalid_count", invalid)
            job.payload.setdefault("source_duplicate_count", duplicate)
            job.payload.setdefault("source_missing_count", 0)
            job.payload.setdefault("source_count_basis", "complete_official_list")
            job.payload.setdefault("source_board_count", len(boards))
        return jobs


class LeverConnector(Connector):
    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        site = config.get("site") or source_url.rstrip("/").split("/")[-1]
        data = await self.get_json(f"https://api.lever.co/v0/postings/{site}?mode=json")
        jobs: list[RawJob] = []
        for j in data:
            categories = j.get("categories") or {}
            parts: list[str] = []
            base_desc = j.get("descriptionPlain") or j.get("descriptionBodyPlain") or _decode_official_html_text(j.get("description"))
            if base_desc and str(base_desc).strip():
                parts.append(str(base_desc).strip())
            for block in (j.get("lists") or []):
                if not isinstance(block, dict):
                    continue
                heading = str(block.get("text") or "").strip()
                content = _decode_official_html_text(block.get("content")) or ""
                if heading or content:
                    section = f"{heading}\n{content}".strip() if heading else content
                    if section and section not in "\n\n".join(parts):
                        parts.append(section)
            additional = j.get("additionalPlain") or _decode_official_html_text(j.get("additional"))
            if additional and str(additional).strip() and str(additional).strip() not in "\n\n".join(parts):
                parts.append(str(additional).strip())
            description = "\n\n".join(parts) or None
            payload = _official_listing_payload(j, description)
            sources = dict(payload.get("structured_field_sources") or {})
            posted = _normalize_iso_date(j.get("createdAt") or j.get("publishedAt"))
            if posted:
                payload["date_posted"] = posted
                sources.setdefault("date_posted", "official_payload")
            commitment = categories.get("commitment")
            if commitment not in (None, "") and payload.get("employment_type") in (None, ""):
                payload["employment_type"] = str(commitment).strip()
                sources["employment_type"] = "official_payload"
            workplace = j.get("workplaceType")
            if workplace not in (None, "") and payload.get("workplace_type") in (None, ""):
                payload["workplace_type"] = str(workplace).strip()
                sources["workplace_type"] = "official_payload"
            all_locs = categories.get("allLocations")
            if isinstance(all_locs, list):
                clean_locs = [str(loc).strip() for loc in all_locs if str(loc).strip()]
                if clean_locs:
                    payload["additional_locations"] = clean_locs
                    sources["additional_locations"] = "official_payload"
            if sources:
                payload["structured_field_sources"] = sources
            jobs.append(RawJob(
                j.get("id"), j.get("text", "Untitled"), j.get("hostedUrl") or source_url,
                categories.get("location"), categories.get("team") or categories.get("department"),
                description, payload,
            ))
        return jobs


class AshbyConnector(Connector):
    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        board = config.get("board_name") or source_url.rstrip("/").split("/")[-1]
        data = await self.get_json(f"https://api.ashbyhq.com/posting-api/job-board/{board}")
        jobs: list[RawJob] = []
        for j in data["jobs"]:
            payload = dict(j)
            sources = dict(payload.get("structured_field_sources") or {})
            posted_raw = j.get("publishedDate") or j.get("publishedAt") or j.get("listedAt") or j.get("datePosted")
            posted = _normalize_iso_date(posted_raw)
            if posted:
                payload["date_posted"] = posted
                sources.setdefault("date_posted", "official_payload")
            elif posted_raw not in (None, "") and payload.get("date_posted") in (None, ""):
                payload["date_posted"] = posted_raw
            workplace = j.get("workplaceType") or ("Remote" if j.get("isRemote") is True else None)
            if workplace not in (None, "") and payload.get("workplace_type") in (None, ""):
                payload["workplace_type"] = str(workplace).strip()
                sources["workplace_type"] = "official_payload"
            emp_type = j.get("employmentType")
            if emp_type not in (None, "") and payload.get("employment_type") in (None, ""):
                payload["employment_type"] = str(emp_type).strip()
                sources["employment_type"] = "official_payload"
            sec_locs = j.get("secondaryLocations")
            if isinstance(sec_locs, list):
                clean_locs: list[str] = []
                for item in sec_locs:
                    if isinstance(item, dict) and str(item.get("location") or "").strip():
                        clean_locs.append(str(item["location"]).strip())
                    elif isinstance(item, str) and item.strip():
                        clean_locs.append(item.strip())
                if clean_locs:
                    payload["additional_locations"] = list(dict.fromkeys(clean_locs))
                    sources["additional_locations"] = "official_payload"
            if j.get("team") and not payload.get("team"):
                payload["team"] = str(j.get("team")).strip()
            if sources:
                payload["structured_field_sources"] = sources
            jobs.append(RawJob(
                j.get("id"), j.get("title", "Untitled"), j.get("jobUrl") or source_url,
                j.get("location"), j.get("department") or j.get("team"), j.get("descriptionHtml"), payload,
            ))
        return jobs


_SMARTRECRUITERS_COMPANY_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_-]{1,79}$")


def smartrecruiters_company(source_url: str, config: dict[str, Any] | None = None) -> str:
    """Return a board identifier, never a marketing query string."""
    raw = str((config or {}).get("company") or "").strip()
    parsed = urlparse(source_url or "")
    parts = [part for part in parsed.path.split("/") if part and part.lower() not in {"jobs", "job"}]
    candidate = raw.split("?")[0].split("&")[0].strip("/") or (parts[0] if parts else "")
    if not _SMARTRECRUITERS_COMPANY_RE.fullmatch(candidate):
        raise ValueError(f"SmartRecruiters company identifier is invalid: {candidate!r} from {source_url}")
    return candidate


class SmartRecruitersConnector(Connector):
    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        company = smartrecruiters_company(source_url, config)
        page_size = min(max(int(config.get("page_size", 100)), 1), 100)
        endpoint = f"https://api.smartrecruiters.com/v1/companies/{company}/postings"
        jobs: list[dict[str, Any]] = []
        seen_ids: set[str] = set()
        offset = 0
        total: int | None = None
        while True:
            data = await self.get_json(f"{endpoint}?limit={page_size}&offset={offset}")
            page = data.get("content", []) if isinstance(data, dict) else []
            if not isinstance(page, list) or not page:
                break
            page_ids = [str(item.get("id")) for item in page if isinstance(item, dict) and item.get("id") is not None]
            if page_ids and all(item_id in seen_ids for item_id in page_ids):
                raise ValueError("SmartRecruiters pagination repeated a page; source coverage is unverified")
            seen_ids.update(page_ids)
            jobs.extend(item for item in page if isinstance(item, dict))
            if total is None:
                metadata = data.get("totalFound") or data.get("total") or (data.get("meta") or {}).get("totalFound")
                try:
                    total = int(metadata) if metadata is not None else None
                except (TypeError, ValueError):
                    total = None
            offset += len(page)
            if total is not None and offset >= total:
                break
            if len(page) < page_size:
                break
        if total is not None and len(jobs) < total:
            raise ValueError(f"SmartRecruiters returned {len(jobs)} of {total} postings")
        mapped: list[RawJob] = []
        for job in jobs:
            location = job.get("location") if isinstance(job.get("location"), dict) else {}
            department = job.get("department") if isinstance(job.get("department"), dict) else {}
            job_id = str(job.get("id") or "").strip()
            ref = job.get("ref")
            public_url = f"https://jobs.smartrecruiters.com/{company}/{job_id}" if job_id else source_url
            if isinstance(ref, str) and "jobs.smartrecruiters.com" in ref:
                public_url = ref
            elif isinstance(ref, dict) and isinstance(ref.get("url"), str) and "jobs.smartrecruiters.com" in str(ref.get("url")):
                public_url = str(ref.get("url"))
            city = str(location.get("city") or "").strip()
            region = str(location.get("region") or "").strip()
            country = str(location.get("country") or "").strip()
            full_location = str(location.get("fullLocation") or "").strip()
            location_text = ", ".join(part for part in [city, region, country] if part) or (full_location or None)
            payload = dict(job)
            payload["company_identifier"] = company
            posted_iso = _normalize_iso_date(job.get("releasedDate"))
            if posted_iso:
                payload["posted_date"] = posted_iso
            emp_obj = job.get("typeOfEmployment") if isinstance(job.get("typeOfEmployment"), dict) else {}
            emp_label = str(emp_obj.get("label") or "").strip()
            if emp_label:
                payload["employment_type"] = emp_label
            exp_obj = job.get("experienceLevel") if isinstance(job.get("experienceLevel"), dict) else {}
            exp_label = str(exp_obj.get("label") or "").strip()
            if exp_label:
                payload["experience_level"] = exp_label
            if location.get("remote") is True:
                payload["workplace_type"] = "Remote"
            elif location.get("hybrid") is True:
                payload["workplace_type"] = "Hybrid"
            mapped.append(RawJob(
                job_id or str(job.get("uuid") or ""),
                job.get("name", "Untitled"),
                public_url,
                location_text,
                department.get("label"),
                None,
                payload,
            ))
        return mapped

    @classmethod
    async def fetch_detail(
        cls,
        client: httpx.AsyncClient,
        raw: RawJob,
        config: dict[str, Any],
    ) -> RawJob:
        """Fetch full structured job ad directly from SmartRecruiters public JSON detail API."""
        company = (
            str(raw.payload.get("company_identifier") or "").strip()
            or smartrecruiters_company(raw.url, config)
        )
        job_id = str(raw.external_job_id or "").strip()
        if not company or not job_id:
            return raw
        detail_url = f"https://api.smartrecruiters.com/v1/companies/{company}/postings/{job_id}"
        response = await client.get(detail_url, timeout=25)
        if response.status_code in (404, 410):
            return RawJob(
                raw.external_job_id,
                raw.title,
                raw.url,
                raw.location,
                raw.department,
                "This job is no longer available.",
                {**raw.payload, "detail_status": "detail_unavailable", "detail_http_status": response.status_code},
            )
        response.raise_for_status()
        data = response.json()
        if not isinstance(data, dict):
            return raw
        job_ad = data.get("jobAd") if isinstance(data.get("jobAd"), dict) else {}
        sections = job_ad.get("sections") if isinstance(job_ad.get("sections"), dict) else {}
        parts: list[str] = []
        for sec_key in ("companyDescription", "jobDescription", "qualifications", "additionalInformation"):
            sec = sections.get(sec_key)
            if not isinstance(sec, dict):
                continue
            title = str(sec.get("title") or "").strip()
            body = _decode_official_html_text(sec.get("text")) or ""
            if body:
                parts.append(f"{title}\n{body}" if title else body)
        description = "\n\n".join(parts).strip() or raw.description
        payload = {**raw.payload}
        posted_iso = _normalize_iso_date(data.get("releasedDate"))
        if posted_iso:
            payload["posted_date"] = posted_iso
        emp_obj = data.get("typeOfEmployment") if isinstance(data.get("typeOfEmployment"), dict) else {}
        if emp_obj.get("label"):
            payload["employment_type"] = str(emp_obj["label"]).strip()
        exp_obj = data.get("experienceLevel") if isinstance(data.get("experienceLevel"), dict) else {}
        if exp_obj.get("label"):
            payload["experience_level"] = str(exp_obj["label"]).strip()
        loc_obj = data.get("location") if isinstance(data.get("location"), dict) else {}
        if loc_obj.get("remote") is True:
            payload["workplace_type"] = "Remote"
        elif loc_obj.get("hybrid") is True:
            payload["workplace_type"] = "Hybrid"
        if data.get("applyUrl"):
            payload["apply_url"] = str(data["applyUrl"]).strip()
        payload["detail_source"] = "smartrecruiters_api"
        return RawJob(
            raw.external_job_id,
            str(data.get("name") or raw.title),
            raw.url,
            raw.location,
            raw.department,
            description,
            payload,
        )

    async def fetch_job_details(
        self,
        raw_jobs: list[RawJob],
        concurrency: int = 5,
        timeout: float = 25.0,
    ) -> dict[str, RawJob]:
        """U8-2: Batch-hydrate SmartRecruiters posting bodies via official JSON detail API."""
        if not raw_jobs:
            return {}
        sem = asyncio.Semaphore(max(1, int(concurrency or 5)))
        results: dict[str, RawJob] = {}
        headers = {
            "User-Agent": get_settings().crawler_user_agent,
            "Accept": "application/json, text/plain, */*",
        }
        async with httpx.AsyncClient(headers=headers, timeout=timeout, follow_redirects=True) as client:
            async def _fetch_one(raw: RawJob) -> None:
                ext_id = str(raw.external_job_id or "").strip()
                if not ext_id:
                    return
                async with sem:
                    try:
                        hydrated = await self.fetch_detail(client, raw, {})
                        if hydrated.payload.get("detail_status") == "detail_unavailable":
                            return
                        desc = str(hydrated.description or "").strip()
                        if not desc:
                            return
                        merged = _official_listing_payload(hydrated.payload, desc)
                        sources = dict(merged.get("structured_field_sources") or {})
                        sources["description"] = "official_description"
                        for field in ("posted_date", "employment_type", "experience_level", "workplace_type"):
                            if merged.get(field):
                                sources.setdefault(field, "official_payload")
                        merged["structured_field_sources"] = sources
                        results[ext_id] = RawJob(
                            hydrated.external_job_id,
                            hydrated.title,
                            hydrated.url,
                            hydrated.location,
                            hydrated.department,
                            desc,
                            merged,
                        )
                    except Exception:  # noqa: BLE001 - single disappeared posting must not fail board
                        return

            await asyncio.gather(*(_fetch_one(raw) for raw in raw_jobs))
        return results


class SymphonyTalentConnector(Connector):
    """Fetch jobs from Symphony Talent's public Talent Cloud search API."""

    @staticmethod
    def _decode_jsonp(payload: str) -> dict[str, Any]:
        start = payload.find("(")
        end = payload.rfind(")")
        if start < 0 or end <= start:
            raise ValueError("Symphony Talent response was not valid JSONP")
        data = json.loads(payload[start + 1:end])
        if not isinstance(data, dict):
            raise ValueError("Symphony Talent response did not contain an object")
        return data

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        api_url = config.get("api_url")
        company_name = config.get("company_name")
        if not api_url or not company_name:
            raise ValueError("Symphony Talent requires connector_config.api_url and company_name")
        page_size = min(int(config.get("page_size", 100)), 100)
        headers = {"User-Agent": get_settings().crawler_user_agent, "Referer": source_url}
        raw_jobs: list[dict[str, Any]] = []
        offset = 0
        total: int | None = None
        async with httpx.AsyncClient(headers=headers, timeout=45, follow_redirects=True) as client:
            while True:
                response = await client.get(api_url, params={
                    "companyName": company_name, "pageSize": page_size, "offset": offset,
                    "orderBy": "posting_publish_time desc", "callback": "global_jobs_callback",
                })
                response.raise_for_status()
                data = self._decode_jsonp(response.text)
                if total is None:
                    total = int(data.get("totalHits") or 0)
                page = [item.get("job", item) for item in data.get("searchResults", []) if isinstance(item, dict)]
                if not page:
                    break
                raw_jobs.extend(item for item in page if isinstance(item, dict))
                offset += len(page)
                if total is not None and offset >= total:
                    break
        jobs: list[RawJob] = []
        for job in raw_jobs:
            location = ", ".join(str(value) for value in (job.get("primary_city"), job.get("primary_state"), job.get("primary_country")) if value)
            description = job.get("description")
            jobs.append(RawJob(str(job.get("id") or job.get("ref")) if job.get("id") or job.get("ref") else None,
                               job.get("title", "Untitled"), job.get("seo_url") or job.get("url") or source_url,
                               location or None, job.get("primary_category"), description,
                               _official_listing_payload(job, description)))
        return jobs


class OracleHCMConnector(Connector):
    """Fetch jobs from Oracle HCM Candidate Experience's public REST endpoint."""

    @staticmethod
    def resource_base_url(api_base_url: str) -> str:
        """Return Oracle's public Candidate Experience REST resource base."""
        base = str(api_base_url or "").rstrip("/")
        if base.endswith("/hcmRestApi/resources/latest"):
            return base
        if base.endswith("/hcmRestApi"):
            return f"{base}/resources/latest"
        return f"{base}/hcmRestApi/resources/latest"

    @staticmethod
    def detail_finder(job_id: str, site_number: str) -> str:
        # This is the finder shape emitted by Oracle's Candidate Experience
        # frontend. The quoted Id is accepted with or without URL encoding.
        return f'ById;Id="{job_id}",siteNumber={site_number}'

    @staticmethod
    def _plain_text(value: Any) -> str | None:
        if value in (None, ""):
            return None
        parser = _VisibleTextParser()
        parser.feed(str(value))
        text = parser.text.strip()
        return text or str(value).strip() or None

    @classmethod
    def _detail_location(cls, detail: dict[str, Any]) -> str | None:
        values: list[str] = []
        for key in ("PrimaryLocation",):
            if detail.get(key):
                values.append(str(detail[key]))
        for key in ("secondaryLocations", "otherWorkLocations"):
            entries = detail.get(key) or []
            if isinstance(entries, dict):
                entries = [entries]
            for entry in entries:
                if not isinstance(entry, dict):
                    continue
                value = entry.get("Name") or entry.get("LocationName") or entry.get("TownOrCity")
                if value:
                    values.append(str(value))
        work_location = detail.get("workLocation")
        if isinstance(work_location, dict):
            value = work_location.get("LocationName") or work_location.get("Name")
            if value:
                values.append(str(value))
        return "; ".join(dict.fromkeys(value.strip() for value in values if value.strip())) or None

    @staticmethod
    def _detail_department(detail: dict[str, Any]) -> str | None:
        for key in ("Department", "JobFamily", "JobFunction", "Category", "BusinessUnit", "Organization"):
            value = detail.get(key)
            if value:
                return str(value)
        return None

    @classmethod
    def _detail_description(cls, detail: dict[str, Any]) -> tuple[str | None, dict[str, Any]]:
        description_html = detail.get("ExternalDescriptionStr") or detail.get("ExternalResponsibilitiesStr")
        description = cls._plain_text(description_html)
        sections: list[tuple[str, str | None]] = [("Description", description)]
        responsibilities = cls._plain_text(detail.get("ExternalResponsibilitiesStr"))
        qualifications = cls._plain_text(detail.get("ExternalQualificationsStr"))
        if responsibilities and responsibilities != description:
            sections.append(("Responsibilities", responsibilities))
        if qualifications:
            sections.append(("Qualifications", qualifications))
        if not description:
            short = cls._plain_text(detail.get("ShortDescriptionStr"))
            if short:
                sections[0] = ("Description", short)
        merged = "\n\n".join(f"{label}:\n{value}" for label, value in sections if value)
        normalized = {
            "description_html": str(description_html) if description_html else None,
            "responsibilities": responsibilities,
            "qualifications": qualifications,
            "education": cls._plain_text(detail.get("StudyLevel")),
            "experience": cls._plain_text(detail.get("Experience")),
            "employment_type": detail.get("JobSchedule") or detail.get("WorkerType") or detail.get("JobType"),
            "workplace_type": detail.get("WorkplaceType") or detail.get("WorkplaceTypeCode"),
            "date_posted": detail.get("ExternalPostedStartDate"),
            "valid_through": detail.get("ExternalPostedEndDate"),
            "additional_locations": detail.get("secondaryLocations") or detail.get("otherWorkLocations") or [],
        }
        return merged or None, normalized

    @classmethod
    async def fetch_detail(cls, client: httpx.AsyncClient, raw: RawJob, config: dict[str, Any]) -> RawJob:
        api_base_url = str(config.get("api_base_url") or "").rstrip("/")
        site_number = str(config.get("site_number") or "")
        job_id = str(raw.external_job_id or raw.payload.get("Id") or "")
        if not api_base_url or not site_number or not job_id:
            raise ValueError("Oracle HCM detail requires api_base_url, site_number and job ID")
        endpoint = f"{cls.resource_base_url(api_base_url)}/recruitingCEJobRequisitionDetails"
        headers = {
            "Accept": "application/json",
            "Accept-Language": str(config.get("language", "en")),
            "Ora-Irc-Language": str(config.get("language", "en")),
        }
        attempts = max(1, min(int(config.get("detail_retry_attempts", 3)), 5))
        response: httpx.Response | None = None
        for attempt in range(attempts):
            response = await client.get(endpoint, params={
                "expand": "all",
                "onlyData": "true",
                "finder": cls.detail_finder(job_id, site_number),
            }, headers=headers)
            if response.status_code < 500 and response.status_code != 429:
                break
            if attempt < attempts - 1:
                await asyncio.sleep(0.5 * (attempt + 1))
        if response is None:
            raise RuntimeError("Oracle HCM detail request did not return a response")
        response.raise_for_status()
        data = response.json()
        items = data.get("items", []) if isinstance(data, dict) else []
        if not items or not isinstance(items[0], dict):
            raise ValueError("Oracle HCM detail response did not contain a requisition")
        detail = items[0]
        description, normalized = cls._detail_description(detail)
        payload = dict(raw.payload or {})
        payload.update(normalized)
        payload.update({
            "detail_status": "fetched",
            "detail_url": str(response.url),
            "detail_payload": detail,
            "oracle_requisition_id": detail.get("RequisitionId"),
        })
        return RawJob(
            raw.external_job_id,
            str(detail.get("Title") or raw.title),
            raw.url,
            raw.location or cls._detail_location(detail),
            raw.department or cls._detail_department(detail),
            description or raw.description,
            payload,
        )

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        api_base_url = str(config.get("api_base_url") or "").rstrip("/")
        site_number = config.get("site_number")
        if not api_base_url or not site_number:
            raise ValueError("Oracle HCM requires connector_config.api_base_url and site_number")
        page_size = max(1, min(int(config.get("page_size", 100)), 100))
        request_retries = max(1, min(int(config.get("listing_retry_attempts", 4)), 6))
        # A few Workday tenants return a transient empty page at a valid
        # offset (often around the 1,000th result). Treat it as a transport
        # boundary and retry with backoff before declaring the feed partial.
        pagination_retries = max(0, min(int(config.get("pagination_retry_attempts", 6)), 8))
        coverage_retry_passes = max(0, min(int(config.get("coverage_retry_passes", 1)), 3))
        endpoint = (
            f"{self.resource_base_url(api_base_url)}/recruitingCEJobRequisitions"
            "?onlyData=true&expand=requisitionList.workLocation,requisitionList.otherWorkLocations,"
            "requisitionList.secondaryLocations,requisitionList.requisitionFlexFields&finder=findReqs"
        )
        headers = {
            "User-Agent": get_settings().crawler_user_agent, "Accept-Language": str(config.get("language", "en")),
            "Ora-Irc-Language": str(config.get("language", "en")),
        }
        raw_jobs: list[dict[str, Any]] = []
        seen_keys: set[str] = set()
        duplicate_count = 0
        invalid_count = 0
        total: int | None = None
        source_complete = False
        jobs_base_url = source_url.rstrip("/")
        if jobs_base_url.endswith("/jobs"):
            jobs_base_url = jobs_base_url[:-5]

        async def fetch_page(client: httpx.AsyncClient, offset: int) -> tuple[list[dict[str, Any]], int | None]:
            response: httpx.Response | None = None
            for attempt in range(request_retries):
                try:
                    response = await client.get(f"{endpoint};siteNumber={site_number},limit={page_size},offset={offset}")
                    if response.status_code < 500 and response.status_code != 429:
                        break
                except httpx.HTTPError:
                    if attempt == request_retries - 1:
                        raise
                if attempt < request_retries - 1:
                    await asyncio.sleep(0.5 * (attempt + 1))
            if response is None:
                raise RuntimeError("Oracle HCM listing request did not return a response")
            response.raise_for_status()
            items = response.json().get("items", [])
            if not isinstance(items, list) or not items or not isinstance(items[0], dict):
                return [], None
            result = items[0]
            reported = result.get("TotalJobsCount")
            try:
                page_total = int(reported or 0) or None
            except (TypeError, ValueError):
                page_total = None
            page = result.get("requisitionList", [])
            return ([item for item in page if isinstance(item, dict)] if isinstance(page, list) else []), page_total

        async with httpx.AsyncClient(headers=headers, timeout=45, follow_redirects=True) as client:
            for pass_number in range(coverage_retry_passes + 1):
                offset = 0
                boundary_retries = 0
                pass_complete = False
                pass_seen_keys: set[str] = set()
                pass_duplicate_count = 0
                pass_invalid_count = 0
                while True:
                    page, page_total = await fetch_page(client, offset)
                    if page_total:
                        total = max(total or 0, page_total)
                    if not page:
                        if total is not None and offset < total and boundary_retries < pagination_retries:
                            boundary_retries += 1
                            await asyncio.sleep(0.5 * boundary_retries)
                            continue
                        break
                    for item in page:
                        job_id = item.get("Id") or item.get("RequisitionId") or item.get("JobId")
                        if not job_id:
                            pass_invalid_count += 1
                            continue
                        key = str(job_id)
                        if key in pass_seen_keys:
                            pass_duplicate_count += 1
                        pass_seen_keys.add(key)
                        if key in seen_keys:
                            continue
                        seen_keys.add(key)
                        raw_jobs.append(item)
                    offset += len(page)
                    if total is not None and offset >= total:
                        pass_complete = True
                        break
                    if len(page) < page_size:
                        if total is not None and offset < total and boundary_retries < pagination_retries:
                            boundary_retries += 1
                            await asyncio.sleep(0.5 * boundary_retries)
                            continue
                        break
                    boundary_retries = 0
                # Oracle's reported total includes duplicate listings. A short
                # final page is complete when this pass has accounted for the
                # reported rows, even if the canonical ID count is smaller.
                if total is not None and len(pass_seen_keys) + pass_duplicate_count >= total:
                    pass_complete = True
                duplicate_count = max(duplicate_count, pass_duplicate_count)
                invalid_count = max(invalid_count, pass_invalid_count)
                source_complete = source_complete or pass_complete
                if (
                    total is None
                    or len(seen_keys) >= total
                    # A publisher total may count duplicate listings. Once
                    # this complete pass accounts for those rows, another
                    # full retry pass only adds latency without coverage.
                    or (pass_complete and len(seen_keys) + pass_duplicate_count >= total)
                    or pass_number >= coverage_retry_passes
                ):
                    break
                # Oracle can change the result set while it is being paged. A
                # complete retry pass recovers IDs omitted by a transient page
                # response without treating a small mismatch as an empty feed.
                await asyncio.sleep(0.75 * (pass_number + 1))

        canonical_count = len(raw_jobs)
        # A source total is a publisher-reported count, not a guaranteed
        # stable snapshot. Preserve the usable rows and expose the exact
        # mismatch instead of failing the whole company crawl and losing the
        # records that were returned.
        coverage_complete = bool(
            total is not None
            and canonical_count + duplicate_count >= total
            and source_complete
        )
        if total is not None:
            for item in raw_jobs:
                item["source_reported_count"] = total
                item["source_expected_count"] = canonical_count
                item["source_complete"] = coverage_complete
                item["source_invalid_count"] = invalid_count
                item["source_duplicate_count"] = duplicate_count
                item["source_missing_count"] = max(total - canonical_count, 0)
        jobs: list[RawJob] = []
        for job in raw_jobs:
            # The listing de-duplication above accepts Oracle's alternate
            # requisition identifiers too. Preserve the same stable key when
            # constructing the canonical URL, otherwise records without
            # ``Id`` collapse into the source URL during remote ingest.
            job_id = job.get("Id") or job.get("RequisitionId") or job.get("JobId")
            locations = [job.get("PrimaryLocation")]
            locations.extend(item.get("Name") for item in job.get("secondaryLocations", []) if isinstance(item, dict))
            locations.extend(item.get("TownOrCity") for item in job.get("otherWorkLocations", []) if isinstance(item, dict))
            location = "; ".join(str(value) for value in dict.fromkeys(locations) if value)
            description = job.get("ShortDescriptionStr") or job.get("ExternalResponsibilitiesStr") or job.get("ExternalQualificationsStr")
            jobs.append(RawJob(str(job_id) if job_id else None, job.get("Title", "Untitled"),
                               f"{jobs_base_url}/job/{job_id}" if job_id else source_url, location or None,
                               job.get("JobFamily") or job.get("JobFunction"), description, job))
        return jobs


class AvatureConnector(Connector):
    """Fetch the public, server-rendered job listings from an Avature portal."""

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        page_size = int(config.get("page_size", 10))
        if page_size < 1:
            raise ValueError("Avature page_size must be positive")
        params = dict(config.get("params", {}))
        params.setdefault("jobSort", "relevancy")
        page_size_param = str(config.get("page_size_param", "jobRecordsPerPage"))
        offset_param = str(config.get("offset_param", "jobOffset"))
        headers = {"User-Agent": get_settings().crawler_user_agent}
        total: int | None = None
        raw_jobs: list[dict[str, str]] = []

        async with httpx.AsyncClient(headers=headers, timeout=45, follow_redirects=True) as client:
            async def fetch_page(offset: int) -> tuple[int, list[dict[str, str]], int | None]:
                response: httpx.Response | None = None
                for attempt in range(3):
                    try:
                        response = await client.get(source_url, params={**params, page_size_param: page_size, offset_param: offset})
                        response.raise_for_status()
                        break
                    except httpx.HTTPError:
                        if attempt == 2:
                            raise
                if response is None:
                    raise RuntimeError("Avature request did not return a response")
                parser = _AvatureJobParser(); parser.feed(response.text)
                page_total: int | None = None
                match = re.search(r'data-total="(\d+)(\+)?"', response.text)
                if match and not match.group(2):
                    page_total = int(match.group(1))
                else:
                    match = re.search(r"\b\d+\s*-\s*\d+\s+of\s+(\d+)\s+results?\b", response.text, re.IGNORECASE)
                    if match:
                        page_total = int(match.group(1))
                return offset, parser.jobs, page_total

            # Large Avature boards expose `999+` instead of an exact total.
            # Fetch offset pages in bounded concurrent batches and stop on an
            # empty or repeated page instead of silently stopping at page one.
            next_offset = 0
            seen_urls: set[str] = set()
            while True:
                offsets = list(range(next_offset, next_offset + page_size * 8, page_size))
                pages = await asyncio.gather(*(fetch_page(offset) for offset in offsets))
                stop = False
                for offset, jobs, page_total in pages:
                    if page_total is not None:
                        total = page_total
                    if not jobs:
                        stop = True
                        break
                    page_urls = {job.get("url") for job in jobs if job.get("url")}
                    if page_urls and page_urls.issubset(seen_urls):
                        stop = True
                        break
                    raw_jobs.extend(job for job in jobs if job.get("url") and job.get("url") not in seen_urls)
                    seen_urls.update(page_urls)
                    if total is not None and offset + len(jobs) >= total:
                        stop = True
                        break
                if stop:
                    break
                next_offset += page_size * 8

        unique = {job["url"]: job for job in raw_jobs if job.get("url")}
        jobs: list[RawJob] = []
        for job in unique.values():
            external_id = job["url"].rstrip("/").rsplit("/", 1)[-1]
            parts = [part.strip() for part in job.get("subtitle", "").split("|") if part.strip()]
            location = job.get("location") or (parts[-1] if parts else None)
            # Avature portals such as TSMC render "Posted: Mar 17, 2026" and
            # MetLife renders bare dates like "22-Dec-2025" / "31-Oct-2026" in
            # the subtitle slot where other tenants render location; never emit
            # a date or req-id string as a job location, and capture the
            # official posted date when present.
            posted_iso: str | None = None
            if location and (
                re.match(r"^\s*(?:posted|date\s*posted|updated|req(?:uisition)?|job\s*id)\s*[:#]", location, re.IGNORECASE)
                or re.match(
                    r"^\s*(?:\d{1,2}[-/\s](?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*[-/\s]\d{2,4}|\d{4}-\d{2}-\d{2}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+\d{1,2},?\s+\d{4})\s*$",
                    location,
                    re.IGNORECASE,
                )
            ):
                posted_iso = _normalize_iso_date(location)
                location = None
            if not posted_iso:
                for part in parts:
                    if re.match(r"^\s*(?:posted|date\s*posted)\s*[:\-]?\s+", part, re.IGNORECASE):
                        posted_iso = _normalize_iso_date(part)
                        if posted_iso:
                            break
            # Deloitte's US Avature portal uses this label for US roles whose
            # listing covers more than one domestic office.
            if location == "Multiple Locations" and "apply.deloitte.com" in source_url:
                location = "United States (Multiple Locations)"
            payload: dict[str, Any] = {
                "avature_subtitle": job.get("subtitle") or None,
                "avature_location": location,
            }
            if posted_iso:
                payload["date_posted"] = posted_iso
                payload["structured_field_sources"] = {"date_posted": "official_payload"}
            jobs.append(RawJob(external_id, job["title"], urljoin(source_url, job["url"]),
                               location, parts[-2] if len(parts) > 1 else None,
                               None, payload))
        return jobs


class BeesiteConnector(Connector):
    """Fetch jobs from a public Milch & Zucker Beesite search endpoint."""

    matched_object_descriptor = [
        "PositionID", "PositionTitle", "PositionURI", "ApplyURI",
        "PositionLocation.CityName", "PositionLocation.CountryName",
        "PositionLocation.CountryCode", "ProfessionName",
        "ProfessionCategoryName", "JobCategory.Name", "CareerLevel.Name",
        "PublicationStartDate",
    ]

    @staticmethod
    def valid_listing(item: Any) -> bool:
        """Return whether a Beesite row has an identity usable by the feed."""
        if not isinstance(item, dict):
            return False
        if item.get("MatchedObjectId") not in (None, "", []):
            return True
        descriptor = item.get("MatchedObjectDescriptor")
        return isinstance(descriptor, dict) and any(
            descriptor.get(key) not in (None, "", [])
            for key in ("PositionID", "PositionTitle", "PositionURI", "ApplyURI")
        )

    @classmethod
    def raw_job(cls, item: dict[str, Any], source_url: str, detail_url_template: str | None = None) -> RawJob:
        descriptor = item.get("MatchedObjectDescriptor", item)
        position_id = descriptor.get("PositionID") or item.get("MatchedObjectId")
        apply_urls = descriptor.get("ApplyURI") or []
        if isinstance(apply_urls, str):
            apply_urls = [apply_urls]
        position_url = (
            detail_url_template.format(job_id=position_id)
            if detail_url_template and position_id
            else apply_urls[0] if apply_urls else descriptor.get("PositionURI")
        )
        locations = descriptor.get("PositionLocation") or []
        if isinstance(locations, dict):
            locations = [locations]
        location = "; ".join(
            ", ".join(str(place.get(key)) for key in ("CityName", "CountryName") if place.get(key))
            for place in locations if isinstance(place, dict)
        ) or None
        career_levels = descriptor.get("CareerLevel") or []
        if isinstance(career_levels, dict):
            career_levels = [career_levels]
        categories = descriptor.get("JobCategory") or []
        if isinstance(categories, dict):
            categories = [categories]
        department = (
            descriptor.get("ProfessionCategoryName")
            or descriptor.get("ProfessionName")
            or next((category.get("Name") for category in categories if isinstance(category, dict) and category.get("Name")), None)
            or next((level.get("Name") for level in career_levels if isinstance(level, dict) and level.get("Name")), None)
        )
        return RawJob(
            str(position_id) if position_id else None,
            descriptor.get("PositionTitle", "Untitled"),
            urljoin(source_url, position_url) if position_url else source_url,
            location,
            department,
            None,
            descriptor,
        )

    @classmethod
    async def fetch_detail(cls, client: httpx.AsyncClient, raw: RawJob, config: dict[str, Any]) -> RawJob:
        """Fetch the official Beesite JSON detail resource for a position."""
        position_id = raw.payload.get("PositionID") or raw.external_job_id
        if not position_id:
            raise ValueError("Beesite listing has no PositionID for detail fetch")
        template = config.get("detail_api_url_template")
        if template:
            detail_url = str(template).format(job_id=position_id, position_id=position_id)
        else:
            parsed = urlparse(str(config.get("api_url") or ""))
            if not parsed.scheme or not parsed.netloc:
                raise ValueError("Beesite requires api_url or detail_api_url_template for detail fetch")
            detail_url = f"{parsed.scheme}://{parsed.netloc}/jobhtml/{position_id}.json"
        response = await client.get(detail_url)
        response.raise_for_status()
        payload = response.json()
        if not isinstance(payload, dict):
            raise ValueError("Beesite detail response was not an object")
        description = payload.get("html") or payload.get("description")
        detail_payload = dict(raw.payload or {})
        detail_payload["detail_url"] = detail_url
        detail_payload["detail_payload"] = payload
        if description:
            detail_payload["detail_status"] = "fetched_json"
        else:
            detail_payload["detail_status"] = "detail_unavailable"
            detail_payload["detail_status_reason"] = "Beesite detail JSON contained no public HTML"
        department = raw.department or payload.get("pro_div_name") or payload.get("profession_category")
        return RawJob(raw.external_job_id, raw.title, raw.url, raw.location, department,
                      str(description) if description else None, detail_payload)

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        page_size = int(config.get("page_size", 100))
        if page_size < 1:
            raise ValueError("Beesite page_size must be positive")
        language_code = str(config.get("language_code", "EN")).upper()
        endpoint = config.get("api_url") or source_url
        raw_jobs: list[dict[str, Any]] = []
        first_item = 1
        total: int | None = None
        headers = {"User-Agent": get_settings().crawler_user_agent}
        async with httpx.AsyncClient(headers=headers, timeout=45, follow_redirects=True) as client:
            while True:
                payload = {
                    "LanguageCode": language_code,
                    "SearchParameters": {
                        "FirstItem": first_item,
                        "CountItem": page_size,
                        "MatchedObjectDescriptor": self.matched_object_descriptor,
                        "Sort": [{"Criterion": "PublicationStartDate", "Direction": "DESC"}],
                    },
                    "SearchCriteria": config.get("search_criteria", []),
                }
                response = await client.get(f"{endpoint.rstrip('/')}/", params={"data": json.dumps(payload, separators=(",", ":"))})
                response.raise_for_status()
                result = response.json().get("SearchResult", {})
                page = result.get("SearchResultItems", [])
                if not isinstance(page, list) or not page:
                    break
                # Beesite wraps the stable id and title inside
                # ``MatchedObjectDescriptor`` rather than returning the flat
                # Workday fields. Keep only rows with a usable Beesite
                # identity; malformed placeholders must not be treated as a
                # complete source.
                raw_jobs.extend(
                    item for item in page
                    if self.valid_listing(item)
                )
                if total is None:
                    total = int(result.get("SearchResultCountAll") or result.get("SearchResultCount") or 0)
                first_item += len(page)
                if total and len(raw_jobs) >= total:
                    break
        return [self.raw_job(item, source_url, config.get("detail_url_template")) for item in raw_jobs]


class TalentGatewayConnector(Connector):
    """Fetch jobs from the public Talent Gateway search flow."""

    @staticmethod
    def _hidden_value(page: str, field_name: str) -> str:
        match = re.search(
            rf'<input[^>]+(?:id|name)=["\']{re.escape(field_name)}["\'][^>]*?value=["\']([^"\']*)',
            page,
            re.IGNORECASE,
        )
        if not match:
            raise ValueError(f"Talent Gateway page did not contain {field_name}")
        return unescape(match.group(1))

    @classmethod
    def _preload_data(cls, page: str) -> dict[str, Any]:
        value = cls._hidden_value(page, "preLoadJSON")
        data = json.loads(value)
        if not isinstance(data, dict):
            raise ValueError("Talent Gateway preload payload was not an object")
        search = data.get("SmartSearchJSONValue")
        if isinstance(search, str):
            data["SmartSearchJSONValue"] = json.loads(search)
        return data

    @staticmethod
    def _question_values(job: dict[str, Any]) -> dict[str, str]:
        return {
            str(question.get("QuestionName", "")).lower(): str(question.get("Value", "")).strip()
            for question in job.get("Questions", [])
            if isinstance(question, dict) and question.get("QuestionName") and question.get("Value") is not None
        }

    @classmethod
    def raw_job(cls, job: dict[str, Any], source_url: str) -> RawJob:
        values = cls._question_values(job)
        job_id = values.get("reqid")
        location = values.get("location") or values.get("formtext23") or values.get("country")
        description = values.get("jobdescription") or None
        return RawJob(
            job_id or None,
            values.get("jobtitle") or "Untitled",
            job.get("Link") or source_url,
            location or None,
            values.get("department") or values.get("formtext21") or None,
            description,
            _official_listing_payload(job, description),
        )

    @staticmethod
    def _page_jobs(data: dict[str, Any]) -> list[dict[str, Any]]:
        jobs_container = data.get("Jobs") or {}
        jobs = jobs_container.get("Job", []) if isinstance(jobs_container, dict) else []
        return jobs if isinstance(jobs, list) else []

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        headers = {"User-Agent": get_settings().crawler_user_agent, "Referer": source_url}
        async with httpx.AsyncClient(headers=headers, timeout=45, follow_redirects=True) as client:
            response = await client.get(source_url)
            response.raise_for_status()
            preload = self._preload_data(response.text)
            search = preload.get("SmartSearchJSONValue", {})
            first_page = preload.get("searchResultsResponse", {})
            if not isinstance(search, dict) or not isinstance(first_page, dict):
                raise ValueError("Talent Gateway preload response was incomplete")
            token = self._hidden_value(response.text, "__RequestVerificationToken")
            page_size = max(1, len(self._page_jobs(first_page)))
            total = int(first_page.get("JobsCount") or preload.get("TotalCount") or 0)
            raw_jobs = self._page_jobs(first_page)
            if total <= 0:
                return []
            page_count = (total + page_size - 1) // page_size
            endpoint = str(config.get("pagination_endpoint") or "/TgNewUI/Search/Ajax/ProcessSortAndShowMoreJobs")
            endpoint_url = urljoin(source_url, endpoint)
            link_id = str(config.get("link_id") or parse_qs(urlparse(source_url).query).get("LinkID", [""])[0] or search.get("LinkID") or "")
            for page_number in range(2, page_count + 1):
                payload = {
                    "partnerId": search.get("PartnerId"), "siteId": search.get("SiteId"),
                    "keyword": search.get("Keyword") or "", "location": search.get("Location") or "",
                    "keywordCustomSolrFields": search.get("KeywordCustomSolrFields"),
                    "locationCustomSolrFields": search.get("LocationCustomSolrFields"),
                    "facetfilterfields": search.get("FacetFilterFields") or {"Facet": []},
                    "powersearchoptions": search.get("PowerSearchOptions") or {"PowerSearchOption": []},
                    "linkId": link_id, "Latitude": search.get("Latitude") or 0,
                    "Longitude": search.get("Longitude") or 0, "SortType": search.get("SortType") or "LastUpdated",
                    "pageNumber": page_number, "encryptedSessionValue": search.get("EncryptedSessionValue"),
                }
                page_response = await client.post(endpoint_url, json=payload, headers={"RFT": token})
                page_response.raise_for_status()
                page_jobs = self._page_jobs(page_response.json())
                if not page_jobs:
                    break
                raw_jobs.extend(page_jobs)
        unique = {
            self._question_values(job).get("reqid") or str(index): job
            for index, job in enumerate(raw_jobs)
            if isinstance(job, dict)
        }
        return [self.raw_job(job, source_url) for job in unique.values()]


class RssConnector(Connector):
    """Fetch a public RSS job feed published by an employer portal."""

    @staticmethod
    def _request_targets(source_url: str, config: dict[str, Any]) -> list[dict[str, Any]]:
        """Build ordered official request targets for restricted deployments.

        A target may be a URL string or an object with per-target headers and TLS
        settings. The canonical source URL remains the provenance URL; alternate
        targets are only transport addresses for the same official feed.
        """
        base_headers: dict[str, str] = {"User-Agent": get_settings().crawler_user_agent}
        configured_headers = config.get("headers", {})
        if isinstance(configured_headers, dict):
            base_headers.update({str(key): str(value) for key, value in configured_headers.items()})
        base_verify = config.get("verify_tls", True)
        configured_targets = config.get("fetch_targets")
        if isinstance(configured_targets, list) and configured_targets:
            targets: list[dict[str, Any]] = []
            for item in configured_targets:
                if isinstance(item, str) and item.strip():
                    targets.append({"url": item.strip(), "headers": dict(base_headers), "verify": base_verify})
                elif isinstance(item, dict) and str(item.get("url") or "").strip():
                    headers = dict(base_headers)
                    item_headers = item.get("headers", {})
                    if isinstance(item_headers, dict):
                        headers.update({str(key): str(value) for key, value in item_headers.items()})
                    targets.append({
                        "url": str(item["url"]).strip(),
                        "headers": headers,
                        "verify": item.get("verify_tls", base_verify),
                    })
            if targets:
                return targets
        urls = [str(config.get("fetch_url") or source_url)]
        fallback_urls = config.get("fallback_fetch_urls", [])
        if isinstance(fallback_urls, list):
            urls.extend(str(url).strip() for url in fallback_urls if str(url).strip())
        unique_urls = list(dict.fromkeys(urls))
        return [{"url": url, "headers": dict(base_headers), "verify": base_verify} for url in unique_urls]

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        timeout = float(config.get("timeout", 45))
        retry_attempts = max(1, min(int(config.get("retry_attempts", 2)), 4))
        # A source may publish a canonical hostname while a permitted fixed
        # endpoint is needed from a restricted network. TLS verification is
        # enabled by default and must be explicitly disabled for such a source.
        response = None
        request_url = source_url
        target_errors: list[str] = []
        for target in self._request_targets(source_url, config):
            request_url = str(target["url"])
            try:
                async with httpx.AsyncClient(
                    headers=target["headers"], timeout=timeout, follow_redirects=True, verify=target["verify"]
                ) as client:
                    for attempt in range(retry_attempts):
                        try:
                            candidate = await client.get(request_url)
                            candidate.raise_for_status()
                            response = candidate
                            break
                        except httpx.HTTPStatusError as exc:
                            # Client errors such as 403 are deterministic for a
                            # target; retry only transient 5xx responses.
                            status_code = exc.response.status_code if exc.response is not None else None
                            if status_code is not None and status_code < 500:
                                raise
                            if attempt == retry_attempts - 1:
                                raise
                            await asyncio.sleep(0.5 * (attempt + 1))
                        except httpx.HTTPError:
                            if attempt == retry_attempts - 1:
                                raise
                            await asyncio.sleep(0.5 * (attempt + 1))
                if response is not None:
                    break
            except Exception as exc:
                target_errors.append(f"{request_url}: {type(exc).__name__}")
        if response is None:
            detail = "; ".join(target_errors)
            raise RuntimeError(f"RSS source did not return a response{': ' + detail if detail else ''}")
        record_endpoint = request_url != source_url or bool(config.get("fetch_url")) or bool(config.get("fetch_targets"))
        root = ET.fromstring(response.content)
        # Oleeo/TAL publishes Atom feeds while several other ATSs publish RSS
        # 2.0. Keep one adapter for both public XML formats.
        atom_entries = [node for node in root if node.tag.rsplit("}", 1)[-1] == "entry"]
        if atom_entries:
            jobs: list[RawJob] = []
            for entry in atom_entries:
                children = {node.tag.rsplit("}", 1)[-1]: node for node in entry}
                title = (children.get("title").text if children.get("title") is not None else None) or "Untitled"
                link_node = children.get("link")
                url = ((link_node.get("href") if link_node is not None else None)
                       or (children.get("id").text if children.get("id") is not None else None)
                       or source_url).strip()
                match = re.search(r"/opp/(\d+)(?:-|/)", url)
                job_id = match.group(1) if match else url.rstrip("/").rsplit("/", 1)[-1]
                description_node = children.get("summary")
                if description_node is None:
                    description_node = children.get("content")
                description = "".join(description_node.itertext()).strip() if description_node is not None else None
                published_raw = children.get("published").text if children.get("published") is not None else None
                published_iso = _normalize_iso_date(published_raw)
                jobs.append(RawJob(job_id or None, title.strip(), url, None, None, description or None, {
                    "published_at": published_raw,
                    **({"date_posted": published_iso} if published_iso else {}),
                    "updated_at": (children.get("updated").text if children.get("updated") is not None else None),
                    "rss_guid": (children.get("id").text if children.get("id") is not None else None),
                }))
            if record_endpoint:
                for job in jobs:
                    job.payload["fetch_endpoint"] = request_url
            return jobs
        # Employer job-board XML feeds (<source><job>...</job></source>, used by
        # SAP, ServiceNow, and similar Radancy/Indeed-compatible official feeds).
        xml_job_nodes = [node for node in root if node.tag.rsplit("}", 1)[-1].lower() == "job"]
        if xml_job_nodes:
            jobs: list[RawJob] = []
            for node in xml_job_nodes:
                fields = {
                    child.tag.rsplit("}", 1)[-1].lower(): (child.text or "").strip()
                    for child in node
                }
                title = fields.get("title") or "Untitled"
                url = fields.get("url") or fields.get("link") or source_url
                job_id = (
                    fields.get("apijobid")
                    or fields.get("requisitionid")
                    or fields.get("referencenumber")
                    or fields.get("id")
                    or url.rstrip("/").rsplit("/", 1)[-1]
                )
                loc_parts: list[str] = []
                for key in ("city", "state", "country"):
                    val = fields.get(key)
                    if val and val.lower() not in {p.lower() for p in loc_parts}:
                        loc_parts.append(val)
                location = ", ".join(loc_parts) or fields.get("location") or None
                department = fields.get("category") or fields.get("department") or fields.get("function") or None
                raw_desc = fields.get("description") or ""
                description = _decode_official_html_text(raw_desc) if raw_desc else None
                pub_raw = fields.get("date") or fields.get("pubdate") or None
                pub_iso = _normalize_iso_date(pub_raw)
                payload: dict[str, Any] = {
                    "published_at": pub_raw,
                    **({"date_posted": pub_iso} if pub_iso else {}),
                    **({"employment_type": fields["jobtype"]} if fields.get("jobtype") else {}),
                    **({"workplace_type": fields["remotetype"]} if fields.get("remotetype") else {}),
                    **({"experience_level": fields["experience"]} if fields.get("experience") else {}),
                    **({"salary_range": fields["salary"]} if fields.get("salary") else {}),
                    **({"requisition_id": fields["requisitionid"]} if fields.get("requisitionid") else {}),
                    **({"country": fields["country"]} if fields.get("country") else {}),
                    **({"city": fields["city"]} if fields.get("city") else {}),
                }
                if description:
                    payload["official_description"] = description
                jobs.append(RawJob(job_id or None, title, url, location, department, description, payload))
            if record_endpoint:
                for job in jobs:
                    job.payload["fetch_endpoint"] = request_url
            return jobs
        jobs: list[RawJob] = []
        for item in root.findall("./channel/item"):
            title = (item.findtext("title") or "Untitled").strip()
            url = (item.findtext("link") or item.findtext("guid") or source_url).strip()
            job_id = url.rstrip("/").rsplit("/", 1)[-1]
            raw_desc = (item.findtext("description") or "").strip()
            explicit_loc = (
                item.findtext("location")
                or item.findtext("job_location")
                or item.findtext("city")
                or ""
            ).strip() or None
            # Some legacy RSS feeds store only a short city string inside <description>,
            # while standard RSS 2.0 job feeds store the full HTML job description there.
            # Never stuff a JD body into `location`.
            looks_like_short_location = (
                not explicit_loc
                and bool(raw_desc)
                and len(raw_desc) <= 100
                and "<" not in raw_desc
                and "\n" not in raw_desc
                and not re.search(r"[.!?]", raw_desc)
                and len(raw_desc.split()) <= 10
            )
            if looks_like_short_location:
                location = raw_desc
                description = None
            else:
                location = explicit_loc
                description = _decode_official_html_text(raw_desc) if raw_desc else None
            pub_raw = item.findtext("pubDate")
            pub_iso = _normalize_iso_date(pub_raw)
            jobs.append(RawJob(job_id or None, title, url, location, None, description, {
                "published_at": pub_raw,
                **({"date_posted": pub_iso} if pub_iso else {}),
                "rss_guid": item.findtext("guid"),
            }))
        if record_endpoint:
            for job in jobs:
                job.payload["fetch_endpoint"] = request_url
        return jobs


class SitemapConnector(Connector):
    """Read roles exposed in an employer's official XML sitemap.

    Some career sites protect the listing page but publish a crawlable career
    sitemap. The sitemap URL and slug are still official, verifiable job
    records; optional title/location rules are kept in source configuration.
    """

    @staticmethod
    def _slug_title(url: str) -> str:
        slug = urlparse(url).path.rstrip("/").rsplit("/", 1)[-1]
        return re.sub(r"\s+", " ", slug.replace("-", " ").replace("_", " ")).strip().title() or "Untitled"

    @staticmethod
    def _infer_location(url: str, config: dict[str, Any]) -> str | None:
        """Infer only a region explicitly encoded in the official URL slug.

        This is intentionally conservative: a missing location stays missing;
        the connector never invents a city from an unrelated job title.
        """
        slug = urlparse(url).path.rstrip("/").rsplit("/", 1)[-1].lower()
        configured = config.get("location_map", {})
        if isinstance(configured, dict):
            for token, label in configured.items():
                if re.search(rf"(?:^|-){re.escape(str(token).lower())}(?:-|$)", slug):
                    return str(label)
        for token, label in (
            ("new-york", "New York"), ("hong-kong", "Hong Kong"),
            ("san-francisco", "San Francisco"), ("singapore", "Singapore"),
            ("london", "London"), ("chicago", "Chicago"),
            ("miami", "Miami"), ("toronto", "Toronto"),
            ("shanghai", "Shanghai"), ("zurich", "Zurich"),
            ("dubai", "Dubai"), ("paris", "Paris"),
            ("emea", "EMEA"),
            ("asia", "Asia"), ("europe", "Europe"),
            ("americas", "Americas"), ("us", "United States"),
        ):
            if re.search(rf"(?:^|-){re.escape(token)}(?:-|$)", slug):
                return label
        return None

    @staticmethod
    def _infer_department(url: str, config: dict[str, Any]) -> str | None:
        slug = urlparse(url).path.rstrip("/").rsplit("/", 1)[-1].lower()
        configured = config.get("department_map", {})
        if isinstance(configured, dict):
            for prefix, label in configured.items():
                if slug.startswith(str(prefix).lower()):
                    return str(label)
        for prefix, label in (
            ("global-quantitative-strategies", "Global Quantitative Strategies"),
            ("international-equities", "International Equities"),
            ("investment-trading", "Investment & Trading"),
            ("commodities", "Commodities"), ("equities", "Equities"),
            ("operations", "Operations"), ("campus-referrals", "Campus Recruiting"),
        ):
            if slug.startswith(prefix):
                return label
        return None

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        timeout = float(config.get("timeout", 45))
        retry_attempts = max(1, min(int(config.get("retry_attempts", 2)), 4))
        request_headers = {"User-Agent": get_settings().crawler_user_agent}
        configured_headers = config.get("headers", {})
        if isinstance(configured_headers, dict):
            request_headers.update({str(key): str(value) for key, value in configured_headers.items()})
        async with httpx.AsyncClient(headers=request_headers, timeout=timeout, follow_redirects=True) as client:
            response: httpx.Response | None = None
            for attempt in range(retry_attempts):
                try:
                    candidate = await client.get(source_url)
                    candidate.raise_for_status()
                    response = candidate
                    break
                except httpx.HTTPStatusError as exc:
                    status_code = exc.response.status_code if exc.response is not None else None
                    if status_code is not None and status_code < 500:
                        raise
                    if attempt == retry_attempts - 1:
                        raise
                    await asyncio.sleep(0.5 * (attempt + 1))
                except httpx.HTTPError:
                    if attempt == retry_attempts - 1:
                        raise
                    await asyncio.sleep(0.5 * (attempt + 1))
            if response is None:
                raise RuntimeError("Sitemap source did not return a response")
        root = ET.fromstring(response.content)
        urls = []
        for node in root.iter():
            if node.tag.rsplit("}", 1)[-1] == "url":
                loc = next((child.text.strip() for child in node if child.tag.rsplit("}", 1)[-1] == "loc" and child.text), None)
                lastmod = next((child.text.strip() for child in node if child.tag.rsplit("}", 1)[-1] == "lastmod" and child.text), None)
                if loc:
                    urls.append((loc, lastmod))
        prefix = str(config.get("url_prefix", ""))
        if prefix:
            urls = [(url, lastmod) for url, lastmod in urls if url.startswith(prefix)]
        max_jobs = max(1, int(config.get("max_jobs", 1000)))
        urls = urls[:max_jobs]
        title_template = config.get("title_template")
        jobs: list[RawJob] = []
        for url, lastmod in urls:
            title = str(title_template).format(url=url) if title_template else self._slug_title(url)
            external_id = url.rstrip("/").rsplit("/", 1)[-1]
            location = config.get("location") or self._infer_location(url, config)
            department = config.get("department") or self._infer_department(url, config)
            jobs.append(RawJob(external_id or None, title, url, location, department, None,
                               {"sitemap_url": source_url, "sitemap_lastmod": lastmod,
                                "metadata_quality": "sitemap_only",
                                "detail_status": "not_fetched",
                                "detail_status_reason": "Official detail page is protected by upstream access control"}))
        return jobs


class _RothschildListingParser(HTMLParser):
    """Parse Rothschild & Co's public career listing cards."""

    void_tags = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}

    def __init__(self) -> None:
        super().__init__()
        self.in_card = False
        self.depth = 0
        self.field: str | None = None
        self.current: dict[str, str] = {}
        self.jobs: list[dict[str, str]] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        values = {key: value or "" for key, value in attrs}
        classes = values.get("class", "").split()
        if tag == "article" and "roths-career-office-event-card" in classes:
            self.in_card, self.depth, self.field, self.current = True, 1, None, {}
            return
        if not self.in_card:
            return
        if tag not in self.void_tags:
            self.depth += 1
        if tag == "h3" and "roths-career-office-event-card-title" in classes:
            self.field = "title"
        elif tag == "span" and "roths-career-office-event-card-tag" in classes:
            self.field = "department"
        elif tag == "li" and "roths-career-office-event-card-detail" in classes:
            self.field = "location"
        elif tag == "a" and "uid-clickable" in classes and values.get("href"):
            self.current["url"] = values["href"]

    def handle_data(self, data: str) -> None:
        if self.in_card and self.field:
            value = " ".join(data.split())
            if value:
                self.current[self.field] = f"{self.current.get(self.field, '')} {value}".strip()

    def handle_endtag(self, tag: str) -> None:
        if not self.in_card:
            return
        if tag in {"h3", "span", "li"}:
            self.field = None
        if tag != "article" and tag not in self.void_tags:
            self.depth -= 1
        if tag == "article" and self.depth == 1:
            if self.current.get("title") and self.current.get("url"):
                self.jobs.append(self.current)
            self.in_card, self.depth, self.field, self.current = False, 0, None, {}


class RothschildWebConnector(Connector):
    """Fetch public Rothschild & Co opportunity cards from its official site."""

    @staticmethod
    def raw_job(item: dict[str, str], source_url: str) -> RawJob:
        original_url = urljoin(source_url, item["url"])
        external_id = original_url.rstrip("/").rsplit("/", 1)[-1]
        # Tal links intermittently time out from server/cloud egress. Keep a
        # stable, clickable official listing fallback when no first-party
        # opportunity page exists; the original link remains auditable.
        if "tal.net" in (urlparse(original_url).netloc or "").lower():
            url = f"{source_url.split('?', 1)[0]}?{urlencode({'job': external_id})}"
            payload = {**item, "original_job_url": original_url,
                       "link_repaired": True, "link_repair_reason": "official_listing_fallback"}
        else:
            url = original_url
            payload = item
        return RawJob(external_id or None, item.get("title", "Untitled"), url,
                      item.get("location"), item.get("department"), None, payload)

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        page_size = max(1, int(config.get("page_size", 50)))
        max_pages = max(1, int(config.get("max_pages", 20)))
        attempts = max(1, int(config.get("retry_attempts", 2)))
        page_number = max(1, int(config.get("start_page", 1)))
        raw_jobs: list[dict[str, str]] = []
        async with httpx.AsyncClient(headers={"User-Agent": get_settings().crawler_user_agent}, timeout=float(config.get("timeout", 30)), follow_redirects=True) as client:
            for _ in range(max_pages):
                response: httpx.Response | None = None
                for attempt in range(attempts):
                    try:
                        response = await client.get(source_url, params={"page": page_number})
                        response.raise_for_status()
                        break
                    except httpx.HTTPError:
                        if attempt == attempts - 1:
                            raise
                        await asyncio.sleep(0.5 * (attempt + 1))
                if response is None:
                    raise RuntimeError("Rothschild request did not return a response")
                parser = _RothschildListingParser()
                parser.feed(response.text)
                if not parser.jobs:
                    break
                raw_jobs.extend(parser.jobs)
                if len(parser.jobs) < page_size:
                    break
                page_number += 1
        # A role can be published twice: once on the official Rothschild page
        # and once on Tal. Prefer the first-party URL for the same title/location
        # so a later crawl cannot reopen a duplicate dead-link record.
        unique: dict[str, dict[str, str]] = {}
        for item in raw_jobs:
            if not item.get("url"):
                continue
            key = re.sub(r"\s+", " ", f"{item.get('title', '')}\x00{item.get('location', '')}".casefold()).strip()
            previous = unique.get(key)
            if previous is None or ("tal.net" in str(previous.get("url", "")) and "tal.net" not in str(item.get("url", ""))):
                unique[key] = item
        return [self.raw_job(item, source_url) for item in unique.values()]


class BainConnector(Connector):
    """Fetch roles from Bain & Company's public careers JSON endpoint."""

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        page_size = min(max(int(config.get("page_size", 100)), 1), 100)
        raw_jobs: list[dict[str, Any]] = []
        page_number = int(config.get("start", 0))
        total: int | None = None
        params = {"results": page_size, "filters": str(config.get("filters", "")), "searchValue": str(config.get("search_value", ""))}
        async with httpx.AsyncClient(headers={
            "User-Agent": get_settings().crawler_user_agent,
            "Accept": "application/json",
            "Referer": str(config.get("referer") or "https://www.bain.com/careers/find-a-role/"),
        }, timeout=45, follow_redirects=True) as client:
            while True:
                response = await client.get(source_url, params={**params, "start": page_number})
                response.raise_for_status()
                data = response.json()
                page = data.get("results", []) if isinstance(data, dict) else []
                if not isinstance(page, list) or not page:
                    break
                raw_jobs.extend(item for item in page if isinstance(item, dict))
                total = total if total is not None else int(data.get("totalResults") or 0)
                page_number += 1
                if total and len(raw_jobs) >= total:
                    break
                if len(page) < page_size:
                    break
        jobs: list[RawJob] = []
        for item in raw_jobs:
            job_id = item.get("JobId")
            location = item.get("Location")
            if isinstance(location, list):
                location = "; ".join(str(value) for value in location if value)
            category = item.get("Categories")
            if isinstance(category, list):
                category = "; ".join(str(value) for value in category if value)
            jobs.append(RawJob(str(job_id) if job_id is not None else None,
                               item.get("JobTitle", "Untitled"), item.get("Link") or source_url,
                               location or None, category or item.get("EmployeeType"),
                               item.get("JobDescription"), item))
        unique = {str(job.external_job_id or job.url): job for job in jobs}
        return list(unique.values())


class McKinseyConnector(Connector):
    """Fetch roles from McKinsey's public careers search API."""

    @staticmethod
    def listing_description(item: dict[str, Any]) -> str | None:
        """Join the official listing body fields McKinsey already publishes.

        The gateway search JSON includes whoYouWillWorkWith, whatYouWillDo and
        yourBackground. Avature application pages are a login shell, so this
        listing payload is the public detail body.
        """

        parts: list[str] = []
        seen: set[str] = set()
        for key in ("whoYouWillWorkWith", "whatYouWillDo", "yourBackground"):
            value = item.get(key)
            if value in (None, "", []):
                continue
            text = unescape(str(value)).strip()
            normalized = re.sub(r"\s+", " ", text).casefold()
            if not text or normalized in seen:
                continue
            seen.add(normalized)
            parts.append(text)
        return "\n\n".join(parts) or None

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        page_size = min(max(int(config.get("page_size", 100)), 1), 100)
        language = str(config.get("language", "en"))
        raw_jobs: list[dict[str, Any]] = []
        start = int(config.get("start", 1))
        total: int | None = None
        fetched = 0
        query = str(config.get("query", ""))
        async with httpx.AsyncClient(headers={
            "User-Agent": get_settings().crawler_user_agent,
            "Accept": "application/json",
            "Referer": "https://www.mckinsey.com/careers/search-jobs",
        }, timeout=45, follow_redirects=True) as client:
            while True:
                params: dict[str, Any] = {"pageSize": page_size, "start": start, "lang": language}
                if query:
                    params["query"] = query
                response = await client.get(source_url, params=params)
                response.raise_for_status()
                data = response.json()
                page = data.get("docs", []) if isinstance(data, dict) else []
                if not isinstance(page, list) or not page:
                    break
                raw_jobs.extend(item for item in page if isinstance(item, dict))
                total = total if total is not None else int(data.get("numFound") or 0)
                fetched += len(page)
                start += 1
                if total and fetched >= total:
                    break
                if len(page) < page_size:
                    break
        jobs: list[RawJob] = []
        for item in raw_jobs:
            job_id = item.get("jobID")
            cities = item.get("cities") or []
            countries = item.get("countries") or []
            locations = cities if isinstance(cities, list) else [cities]
            location = "; ".join(str(value) for value in locations if value)
            department = item.get("interest") or item.get("interestCategory")
            url = item.get("jobApplyURL") or (f"https://www.mckinsey.com/careers/search-jobs/jobs/{item.get('friendlyURL')}" if item.get("friendlyURL") else source_url)
            description = self.listing_description(item)
            jobs.append(RawJob(str(job_id) if job_id is not None else None,
                               item.get("title", "Untitled"), url, location or None,
                               department, description, _official_listing_payload(item, description)))
        unique = {str(job.external_job_id or job.url): job for job in jobs}
        return list(unique.values())


class EightfoldConnector(Connector):
    """Fetch public positions embedded in an Eightfold career page."""

    @staticmethod
    def _page_data(page: str) -> dict[str, Any]:
        match = re.search(r'<code id=["\']smartApplyData["\'][^>]*>(.*?)</code>', page, re.IGNORECASE | re.DOTALL)
        if not match:
            raise ValueError("Eightfold page did not contain smartApplyData")
        data = json.loads(unescape(match.group(1)))
        if not isinstance(data, dict):
            raise ValueError("Eightfold smartApplyData was not an object")
        return data

    @staticmethod
    def _posted(*values: Any) -> str | None:
        from datetime import datetime, timezone
        for value in values:
            if value in (None, "", [], {}):
                continue
            if isinstance(value, (int, float)) and not isinstance(value, bool):
                timestamp = float(value)
                if timestamp > 10_000_000_000:
                    timestamp = timestamp / 1000.0
                if 946684800 <= timestamp <= 4102444800:
                    return datetime.fromtimestamp(timestamp, timezone.utc).date().isoformat()
                continue
            text = str(value).strip()
            if text:
                return text
        return None

    @staticmethod
    def _location(position: dict[str, Any]) -> str | None:
        direct = position.get("location")
        if isinstance(direct, str) and direct.strip():
            return direct.strip()
        values = position.get("locations") or []
        if isinstance(values, str):
            values = [values]
        if not isinstance(values, list):
            return None
        labels: list[str] = []
        for value in values:
            label = None
            if isinstance(value, str):
                label = value.strip()
            elif isinstance(value, dict):
                raw = value.get("name") or value.get("label") or value.get("location")
                label = str(raw).strip() if raw not in (None, "", [], {}) else None
            if label and label not in labels:
                labels.append(label)
        return "; ".join(labels) or None

    @staticmethod
    def _public_url(position: dict[str, Any], source_url: str) -> str:
        parsed = urlparse(source_url)
        host = parsed.hostname or "morganstanley.eightfold.ai"
        origin = f"{parsed.scheme or 'https'}://{host}"
        public = position.get("publicUrl") or position.get("canonicalPositionUrl")
        if isinstance(public, str) and public.strip():
            return public.strip() if public.strip().startswith("http") else urljoin(origin, public.strip())
        path = position.get("positionUrl")
        if isinstance(path, str) and path.strip():
            return urljoin(origin, path.strip())
        position_id = position.get("id")
        if position_id not in (None, ""):
            return f"{origin}/careers/job/{position_id}"
        return source_url

    @classmethod
    def raw_job(cls, position: dict[str, Any], source_url: str) -> RawJob:
        location = cls._location(position)
        external_id = (
            position.get("ats_job_id")
            or position.get("atsJobId")
            or position.get("display_job_id")
            or position.get("displayJobId")
            or position.get("id")
        )
        description = (
            position.get("job_description")
            or position.get("jobDescription")
            or position.get("description")
        )
        payload = _official_listing_payload(position, description)
        workplace = position.get("workLocationOption") or position.get("work_location_option") or position.get("workplace_type")
        if workplace not in (None, "", [], {}) and payload.get("workplace_type") in (None, ""):
            payload["workplace_type"] = workplace
        posted = cls._posted(
            position.get("date_posted"),
            position.get("postedTs"),
            position.get("posted_ts"),
            position.get("postedDate"),
        )
        if posted and payload.get("date_posted") in (None, ""):
            payload["date_posted"] = posted
        return RawJob(
            str(external_id) if external_id is not None else None,
            position.get("posting_name") or position.get("name") or "Untitled",
            cls._public_url(position, source_url),
            location,
            position.get("department") or position.get("business_unit"),
            str(description).strip() if description not in (None, "") and str(description).strip() else None,
            payload,
        )

    @classmethod
    async def fetch_detail(cls, client: httpx.AsyncClient, raw: RawJob, config: dict[str, Any]) -> RawJob:
        """Fetch Eightfold PCS position details from the public JSON endpoint."""
        position_id = raw.payload.get("id") or raw.payload.get("position_id") or raw.external_job_id
        domain = str(config.get("domain") or "")
        api_host = str(config.get("api_host") or urlparse(raw.url).hostname or "").rstrip("/")
        if not position_id or not api_host or not domain:
            raise ValueError("Eightfold detail requires position ID, api_host and domain")
        raw_template = str(config.get("detail_api_url") or f"https://{api_host}/api/pcsx/position_details")
        if "{position_id}" in raw_template:
            endpoint = raw_template.format(position_id=position_id)
            params: dict[str, Any] = {"domain": domain}
        else:
            endpoint = raw_template
            params = {"position_id": position_id, "domain": domain, "hl": str(config.get("language") or "en")}
        response = await client.get(endpoint, params=params)
        response.raise_for_status()
        body = response.json()
        data = body.get("data") if isinstance(body, dict) and isinstance(body.get("data"), dict) else body
        if not isinstance(data, dict):
            raise ValueError("Eightfold detail response did not contain a position")
        payload = dict(raw.payload or {})
        payload.update(data)
        payload["detail_status"] = "fetched_json"
        payload["detail_url"] = endpoint
        description = data.get("jobDescription") or data.get("job_description") or data.get("description")
        workplace = data.get("workLocationOption") or data.get("work_location_option") or payload.get("workplace_type")
        if workplace not in (None, "", [], {}) and payload.get("workplace_type") in (None, ""):
            payload["workplace_type"] = workplace
        posted = cls._posted(payload.get("date_posted"), data.get("postedTs"), data.get("posted_ts"), data.get("postedDate"))
        if posted and payload.get("date_posted") in (None, ""):
            payload["date_posted"] = posted
        location = data.get("location") or cls._location(data) or raw.location
        return RawJob(
            raw.external_job_id,
            data.get("name") or raw.title,
            data.get("publicUrl") or raw.url,
            location,
            data.get("department") or raw.department,
            description,
            payload,
        )

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        page_size = max(1, int(config.get("page_size", 10)))
        max_pages_raw = config.get("max_pages")
        try:
            max_pages = int(max_pages_raw) if max_pages_raw not in (None, "", 0, "0") else 0
        except (TypeError, ValueError):
            max_pages = 0
        raw_positions: list[dict[str, Any]] = []
        offset = 0
        total: int | None = None
        truncated = False
        parsed = urlparse(source_url)
        headers = {
            "User-Agent": str(config.get("user_agent") or get_settings().crawler_user_agent),
            "Accept": "application/json,text/html;q=0.9,*/*;q=0.8",
        }
        if parsed.scheme and parsed.netloc:
            headers["Referer"] = source_url
            headers["Origin"] = f"{parsed.scheme}://{parsed.netloc}"
        async with httpx.AsyncClient(headers=headers, timeout=float(config.get("timeout", 45)), follow_redirects=True) as client:
            api_url = config.get("api_url")
            if api_url:
                # Eightfold PCS search is offset/limit, but `num` is capped at 10
                # and timestamp/relevance windows can skip rows if we stop on an
                # empty page or chain start from the previous page length.
                api_params = dict(config.get("params", {}))
                api_params.setdefault("domain", config.get("domain") or urlparse(source_url).hostname or "")
                sort_order = [str(config.get("sort_by") or "timestamp")]
                for extra_sort in ("timestamp", "relevance"):
                    if extra_sort not in sort_order:
                        sort_order.append(extra_sort)
                page_step = 10
                seen_ids: set[str] = set()
                pages = 0

                request_retries = max(1, min(int(config.get("listing_retry_attempts", 4)), 6))
                request_delay = float(config.get("request_delay") or 0)

                async def fetch_page(start: int, sort_by: str) -> tuple[list[dict[str, Any]], int | None]:
                    last_error: Exception | None = None
                    for attempt in range(request_retries):
                        if request_delay:
                            await asyncio.sleep(request_delay)
                        try:
                            response = await client.get(
                                api_url,
                                params={**api_params, "start": start, "num": page_step, "sort_by": sort_by},
                            )
                            retryable_status = response.status_code >= 500 or response.status_code in {408, 425, 429}
                            if retryable_status:
                                raise httpx.HTTPStatusError(
                                    f"Eightfold listing returned {response.status_code}",
                                    request=response.request,
                                    response=response,
                                )
                            response.raise_for_status()
                            envelope = response.json()
                            data = envelope.get("data", envelope) if isinstance(envelope, dict) else envelope
                            page = data.get("positions", []) if isinstance(data, dict) else []
                            reported = None
                            if isinstance(data, dict) and data.get("count") is not None:
                                try:
                                    reported = int(data.get("count") or 0)
                                except (TypeError, ValueError):
                                    reported = None
                            jobs = [item for item in page if isinstance(item, dict)] if isinstance(page, list) else []
                            if not jobs and attempt < request_retries - 1:
                                await asyncio.sleep(min(6.0, 1.0 * (2 ** attempt)))
                                continue
                            return jobs, reported
                        except (httpx.HTTPStatusError, httpx.TransportError, httpx.TimeoutException) as exc:
                            last_error = exc
                            if attempt >= request_retries - 1:
                                raise
                            await asyncio.sleep(min(6.0, 1.0 * (2 ** attempt)))
                    if last_error:
                        raise last_error
                    return [], None

                for sort_by in sort_order:
                    first_page, reported = await fetch_page(0, sort_by)
                    pages += 1
                    if total is None:
                        total = reported
                    elif reported:
                        total = max(total, reported)
                    for position in first_page:
                        key = str(position.get("id") or position.get("atsJobId") or position.get("ats_job_id") or "")
                        if not key or key in seen_ids:
                            continue
                        seen_ids.add(key)
                        raw_positions.append(position)
                    start = page_step
                    bound = total or 0
                    while bound and start < bound:
                        if max_pages and pages >= max_pages:
                            truncated = True
                            break
                        page, reported = await fetch_page(start, sort_by)
                        pages += 1
                        if reported:
                            total = max(total or 0, reported)
                            bound = total
                        for position in page:
                            key = str(position.get("id") or position.get("atsJobId") or position.get("ats_job_id") or "")
                            if not key or key in seen_ids:
                                continue
                            seen_ids.add(key)
                            raw_positions.append(position)
                        start += page_step
                        if total and len(seen_ids) >= total:
                            break
                    if total and len(seen_ids) >= total:
                        break
                    if truncated:
                        break
            else:
                pages = 0
                while True:
                    response = await client.get(source_url, params={"start": offset} if offset else None)
                    response.raise_for_status()
                    data = self._page_data(response.text)
                    page = data.get("positions", [])
                    if not isinstance(page, list) or not page:
                        break
                    raw_positions.extend(position for position in page if isinstance(position, dict))
                    total = total if total is not None else int(data.get("count") or 0)
                    offset += len(page)
                    pages += 1
                    if total and offset >= total:
                        break
                    if max_pages and pages >= max_pages:
                        truncated = True
                        break
                    if len(page) < page_size:
                        break
        unique = {str(position.get("id") or position.get("atsJobId") or position.get("ats_job_id") or index): position for index, position in enumerate(raw_positions)}
        jobs = [self.raw_job(position, source_url) for position in unique.values()]
        complete = (not truncated) and total is not None and len(unique) >= total
        for job in jobs:
            job.payload.update({
                "source_reported_count": total if total else len(jobs),
                "source_expected_count": total if total else len(jobs),
                "source_complete": complete,
                "source_duplicate_count": max(len(raw_positions) - len(unique), 0),
                "source_missing_count": max((total or len(jobs)) - len(jobs), 0),
            })
            if truncated:
                job.payload["source_coverage_note"] = "Eightfold pagination stopped at configured max_pages before the reported total."
        return jobs


class WorkdayConnector(Connector):
    # Workday's listing response is not consistent across tenants. Some
    # tenants expose an explicit department/job-family field, while others
    # only expose ``bulletFields`` containing a requisition id plus a human
    # readable classification. Keep this extraction deliberately conservative:
    # a missing department is preferable to turning an id, date, or city into
    # a misleading department.
    _CLASSIFICATION_KEYS = (
        "department", "jobFamily", "jobFunction", "jobCategory", "category",
        "businessUnit", "businessUnitName", "division", "organization",
        "jobProfile",
    )
    _CLASSIFICATION_STOPWORDS = {
        "featured job", "spotlight job", "new job", "hot job", "remote",
        "hybrid", "on-site", "onsite", "full time", "part time", "temporary",
        "regular", "contract", "location negotiable",
    }

    @staticmethod
    def _text_values(value: Any):
        """Yield human-readable values from Workday scalar/list/object fields."""
        if isinstance(value, (list, tuple, set)):
            for item in value:
                yield from WorkdayConnector._text_values(item)
            return
        if isinstance(value, dict):
            for key in ("descriptor", "displayValue", "name", "value", "text"):
                if value.get(key) not in (None, "", []):
                    yield from WorkdayConnector._text_values(value[key])
            return
        if value not in (None, ""):
            yield str(value)

    @staticmethod
    def _normalized(value: str) -> str:
        return re.sub(r"\s+", " ", value).strip().casefold()

    @classmethod
    def _location_values(cls, job: dict[str, Any], location: str | None) -> set[str]:
        values: list[str] = []
        for key in (
            "location", "locationsText", "primaryLocation", "locationDescriptor",
            "jobRequisitionLocation", "additionalLocations", "locations",
        ):
            values.extend(cls._text_values(job.get(key)))
        if location:
            values.append(location)
        normalized: set[str] = set()
        for value in values:
            for part in re.split(r"[;|]", value):
                item = cls._normalized(part)
                if item:
                    normalized.add(item)
        return normalized

    @classmethod
    def _valid_classification(cls, value: str, location_values: set[str]) -> str | None:
        cleaned = re.sub(r"\s+", " ", value).strip(" ,;|")
        if not cleaned or len(cleaned) > 255:
            return None
        normalized = cls._normalized(cleaned)
        if normalized in cls._CLASSIFICATION_STOPWORDS:
            return None
        if normalized in location_values:
            return None
        # Requisition ids and date/status markers are common bullet fields.
        # Reject any numeric or URL-like value rather than guessing its meaning.
        if re.search(r"\d|https?://|www\.|@", cleaned, re.IGNORECASE):
            return None
        if re.search(r"posting\s+end\s+date|posted\s+\d+|^location\b", normalized):
            return None
        if not re.search(r"[A-Za-z]", cleaned):
            return None
        return cleaned

    @classmethod
    def extract_department(cls, job: dict[str, Any], location: str | None = None) -> str | None:
        """Extract only an explicit, non-id Workday classification label."""
        sources = [job]
        detail_payload = job.get("detail_payload")
        if isinstance(detail_payload, dict):
            sources.append(detail_payload)
        location_values = cls._location_values(job, location)
        # Explicit fields are authoritative and are checked before the
        # less-structured bullet list.
        for source in sources:
            for key in cls._CLASSIFICATION_KEYS:
                for value in cls._text_values(source.get(key)):
                    valid = cls._valid_classification(value, location_values)
                    if valid:
                        return valid
        for source in sources:
            for value in cls._text_values(source.get("bulletFields")):
                valid = cls._valid_classification(value, location_values)
                if valid:
                    return valid
        return None

    @staticmethod
    def detail_api_url(api_url: str, external_path: str | None) -> str | None:
        if not external_path:
            return None
        base = api_url.rstrip("/")
        if base.endswith("/jobs"):
            base = base[:-5]
        path = str(external_path).strip()
        return f"{base}/{path.lstrip('/')}"

    @staticmethod
    def public_job_url(source_url: str, external_path: str | None) -> str:
        if not external_path:
            return source_url
        parsed_path = urlparse(external_path)
        if parsed_path.scheme and parsed_path.netloc:
            return external_path
        source = urlparse(source_url)
        parts = [part for part in source.path.split("/") if part]
        if parts and parts[-1].lower() in {"login", "userhome"}:
            parts.pop()
        base = f"{source.scheme}://{source.netloc}"
        if parts:
            base = f"{base}/{'/'.join(parts)}"
        return f"{base}/{external_path.lstrip('/')}"

    @staticmethod
    def url_path_location(external_path: str | None) -> str | None:
        """Read a location only from Workday's explicit ``/job/<location>/`` path."""

        if not external_path:
            return None
        parts = [unquote(part).strip() for part in str(external_path).split("/") if part.strip()]
        if len(parts) < 3 or parts[0].casefold() != "job":
            return None
        candidate = parts[1]
        if candidate.casefold() in {"login", "userhome", "jobs"}:
            return None
        return candidate.replace("-", " ")

    @staticmethod
    def _apply_workday_structured_fields(payload: dict[str, Any], info: dict[str, Any]) -> None:
        """Promote zero-extra-request Workday structured fields to canonical keys."""
        sources = dict(payload.get("structured_field_sources") or {})
        remote_type = info.get("remoteType") or payload.get("remoteType")
        if remote_type not in (None, "") and payload.get("workplace_type") in (None, ""):
            payload["workplace_type"] = str(remote_type).strip()
            sources["workplace_type"] = "official_payload"
        time_type = info.get("timeType") or payload.get("timeType")
        if time_type not in (None, "") and payload.get("employment_type") in (None, ""):
            payload["employment_type"] = str(time_type).strip()
            sources["employment_type"] = "official_payload"
        posted_raw = info.get("startDate") or info.get("postedOn") or payload.get("postedOn") or payload.get("startDate")
        posted_iso = _normalize_iso_date(posted_raw)
        if posted_iso and payload.get("date_posted") in (None, ""):
            payload["date_posted"] = posted_iso
            sources["date_posted"] = "official_payload"
        end_raw = info.get("endDate") or info.get("postingEndDate") or payload.get("endDate")
        end_iso = _normalize_iso_date(end_raw)
        if end_iso and payload.get("valid_through") in (None, ""):
            payload["valid_through"] = end_iso
            sources["valid_through"] = "official_payload"
        add_locs = info.get("additionalLocations") or payload.get("additionalLocations")
        if isinstance(add_locs, list):
            clean = [str(x).strip() for x in add_locs if str(x).strip()]
            if clean and not payload.get("additional_locations"):
                payload["additional_locations"] = list(dict.fromkeys(clean))
                sources["additional_locations"] = "official_payload"
        if sources:
            payload["structured_field_sources"] = sources

    @staticmethod
    def raw_job(job: dict[str, Any], api_url: str, source_url: str) -> RawJob:
        external_path = job.get("externalPath") or job.get("url")
        external_id = job.get("jobPostingId") or job.get("id") or external_path
        # Workday's bulletFields are requisition labels (often just the ID),
        # not the job description. Details are fetched from the public posting
        # endpoint by the repair task when the listing payload has no body.
        description = job.get("jobDescription") or job.get("description")
        location = job.get("locationsText") or job.get("location")
        payload = dict(job)
        if not location:
            path_location = WorkdayConnector.url_path_location(external_path)
            if path_location:
                location = path_location
                payload["location_source"] = "official_url_path"
        WorkdayConnector._apply_workday_structured_fields(payload, job)
        department = WorkdayConnector.extract_department(job, location=location)
        return RawJob(str(external_id) if external_id else None, job.get("title", "Untitled"),
                      WorkdayConnector.public_job_url(source_url, external_path),
                      location, department,
                      description, payload)

    @classmethod
    async def fetch_detail(cls, client: httpx.AsyncClient, raw: RawJob, config: dict[str, Any]) -> RawJob:
        detail_url = cls.detail_api_url(str(config.get("api_url") or ""), raw.payload.get("externalPath"))
        if not detail_url:
            raise ValueError("Workday listing has no externalPath for detail fetch")
        response = None
        attempts = max(1, min(int(config.get("detail_retry_attempts", 3)), 5))
        for attempt in range(attempts):
            response = await paced_workday_request(client, "GET", detail_url)
            retryable_client_error = config.get("detail_retry_client_errors", True) and response.status_code == 400
            if (response.status_code < 500 and not retryable_client_error) or attempt == attempts - 1:
                break
                await asyncio.sleep(min(6.0, 1.0 * (2 ** attempt)))
        response.raise_for_status()
        payload = response.json()
        info = payload.get("jobPostingInfo") if isinstance(payload, dict) else None
        if not isinstance(info, dict):
            raise ValueError("Workday detail response did not contain jobPostingInfo")
        detail_payload = dict(raw.payload)
        detail_payload["detail_status"] = "fetched"
        detail_payload["detail_url"] = detail_url
        detail_payload["detail_payload"] = info
        cls._apply_workday_structured_fields(detail_payload, info)
        description = info.get("jobDescription") or info.get("description")
        location = raw.location or info.get("primaryLocation") or info.get("location")
        department = raw.department or cls.extract_department({**raw.payload, **info}, location=location)
        return RawJob(raw.external_job_id, str(info.get("title") or raw.title), raw.url,
                      location, department, str(description) if description else None, detail_payload)

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        if urlparse(source_url).path.rstrip("/").lower().endswith("/login"):
            raise ValueError("Workday login URLs are not listing sources; use the career site path without /login")
        api_url = config.get("api_url")
        if not api_url:
            raise ValueError("Workday requires connector_config.api_url for the tenant's public CXS endpoint")
        # Workday tenants commonly reject limits above 20 with HTTP 400.
        page_size = max(1, min(int(config.get("page_size", config.get("limit", 20))), 20))
        request_retries = max(1, min(int(config.get("listing_retry_attempts", 4)), 6))
        pagination_retries = max(0, min(int(config.get("pagination_retry_attempts", 3)), 6))
        concurrency = max(1, min(int(config.get("listing_concurrency", 4)), 8))
        body = {**config.get("request_body", {}), "limit": page_size, "offset": 0, "searchText": ""}
        source = urlparse(source_url)
        origin = f"{source.scheme}://{source.netloc}" if source.netloc else None
        headers = {
            "User-Agent": get_settings().crawler_user_agent,
            "Accept": "application/json, text/plain, */*",
            "Content-Type": "application/json",
        }
        if origin:
            headers.update({"Origin": origin, "Referer": source_url})

        async with httpx.AsyncClient(headers=headers, timeout=30, follow_redirects=True) as client:
            async def fetch_page(offset: int, expected_total: int | None = None,
                                 request_body: dict[str, Any] | None = None) -> tuple[int, dict[str, Any]]:
                empty_attempts = 0
                for attempt in range(request_retries):
                    response: httpx.Response | None = None
                    try:
                        response = await paced_workday_request(
                            client, "POST",
                            api_url,
                            json={**(request_body or body), "offset": offset},
                        )
                        retryable_status = response.status_code >= 500 or response.status_code in {400, 408, 425}
                        if retryable_status:
                            raise httpx.HTTPStatusError(
                                f"Workday listing returned {response.status_code}",
                                request=response.request,
                                response=response,
                            )
                        response.raise_for_status()
                        data = response.json()
                        if not isinstance(data, dict):
                            raise ValueError("Workday listing response was not an object")
                        page = data.get("jobPostings", data.get("jobs", []))
                        if not isinstance(page, list):
                            raise ValueError("Workday listing response did not contain a job list")
                        if not page and expected_total is not None and offset < expected_total and empty_attempts < pagination_retries:
                            empty_attempts += 1
                            await asyncio.sleep(min(6.0, 0.75 * (2 ** (empty_attempts - 1))))
                            continue
                        return offset, data
                    except (httpx.HTTPError, ValueError):
                        if attempt >= request_retries - 1:
                            if response is not None:
                                response.raise_for_status()
                            raise
                        await asyncio.sleep(min(6.0, 0.75 * (attempt + 1)))
                raise RuntimeError("Workday listing page did not return")

            async def collect_query(request_body: dict[str, Any],
                                    first_data: dict[str, Any] | None = None) -> tuple[list[dict[str, Any]], int | None, bool, int]:
                """Collect one Workday query, returning rows, total, completeness and invalid rows."""
                first_offset, initial = (0, first_data) if first_data is not None else await fetch_page(0, request_body=request_body)
                reported = int(initial.get("total") or 0)
                query_total: int | None = reported if reported > 0 else None
                pages: dict[int, list[Any]] = {
                    first_offset: initial.get("jobPostings", initial.get("jobs", [])) or []
                }
                query_complete = bool(pages[0]) or query_total == 0
                if query_total is not None:
                    offsets = list(range(page_size, query_total, page_size))
                    for index in range(0, len(offsets), concurrency):
                        batch = offsets[index:index + concurrency]
                        results = await asyncio.gather(*(
                            fetch_page(offset, query_total, request_body) for offset in batch
                        ))
                        for offset, data in results:
                            page = data.get("jobPostings", data.get("jobs", [])) or []
                            pages[offset] = page
                            page_total = int(data.get("total") or 0)
                            if page_total > 0 and page_total != query_total:
                                query_total = max(query_total, page_total)
                        if index // concurrency > 1250:
                            query_complete = False
                            break
                    expected_lengths = {
                        offset: min(page_size, max(query_total - offset, 0))
                        for offset in offsets
                    }
                    query_complete = query_complete and all(
                        len(pages.get(offset, [])) == expected_length
                        for offset, expected_length in expected_lengths.items()
                    )
                else:
                    offset = len(pages[0])
                    page_count = 1
                    seen_page_keys: set[tuple[str, ...]] = set()
                    while pages[offset - len(pages.get(offset, []))] and page_count < 5000:
                        _, data = await fetch_page(offset, request_body=request_body)
                        page = data.get("jobPostings", data.get("jobs", [])) or []
                        if not page:
                            query_complete = True
                            break
                        keys = tuple(str(item.get("jobPostingId") or item.get("externalPath") or item.get("id") or "") for item in page if isinstance(item, dict))
                        if keys in seen_page_keys:
                            query_complete = False
                            break
                        seen_page_keys.add(keys)
                        pages[offset] = page
                        offset += len(page)
                        page_count += 1
                        if len(page) < page_size:
                            query_complete = True
                            break

                rows: list[dict[str, Any]] = []
                invalid_count = 0
                for page in pages.values():
                    for item in page:
                        if isinstance(item, dict) and any(item.get(key) not in (None, "", []) for key in ("externalPath", "url", "jobPostingId", "id")):
                            rows.append(item)
                        else:
                            invalid_count += 1
                return rows, query_total, query_complete, invalid_count

            def find_facet(values: Any, parameter: str) -> dict[str, Any] | None:
                if isinstance(values, dict):
                    if values.get("facetParameter") == parameter and isinstance(values.get("values"), list):
                        return values
                    for child in values.values():
                        found = find_facet(child, parameter)
                        if found:
                            return found
                elif isinstance(values, list):
                    for child in values:
                        found = find_facet(child, parameter)
                        if found:
                            return found
                return None

            first_offset, first_data = await fetch_page(0)
            reported_total = int(first_data.get("total") or 0)
            partition_facets = config.get("partition_facets") or []
            if isinstance(partition_facets, str):
                partition_facets = [partition_facets]
            partition_facets = list(dict.fromkeys(
                str(parameter).strip() for parameter in partition_facets if str(parameter).strip()
            ))
            # A Workday tenant normally reports its result cap as its total.
            # Treat a result at that boundary as ambiguous until it has been
            # split into smaller queries. This is deliberately conservative:
            # an ambiguous branch may add or update rows, but can never close
            # a role that was absent from that branch.
            partition_cap = max(page_size, int(config.get("partition_cap", 2000)))

            if not partition_facets and reported_total >= partition_cap:
                # Preserve the existing best-effort behavior for tenants that
                # have not been configured yet. Large tenants should provide an
                # ordered list so they can be split recursively.
                for facet in first_data.get("facets", []) if isinstance(first_data.get("facets"), list) else []:
                    if not isinstance(facet, dict) or not facet.get("facetParameter"):
                        continue
                    values = [item for item in facet.get("values", [])
                              if isinstance(item, dict) and item.get("id") and int(item.get("count") or 0) > 0]
                    if sum(int(item.get("count") or 0) for item in values) > reported_total:
                        partition_facets = [str(facet["facetParameter"])]
                        break

            def facet_values(data: dict[str, Any], parameter: str) -> list[dict[str, Any]]:
                facet = find_facet(data.get("facets"), parameter)
                return [
                    item for item in (facet or {}).get("values", [])
                    if isinstance(item, dict) and item.get("id") and int(item.get("count") or 0) > 0
                ]

            def with_facet(request_body: dict[str, Any], parameter: str, value_id: Any) -> dict[str, Any]:
                applied = {
                    str(key): list(value) if isinstance(value, (list, tuple, set)) else [value]
                    for key, value in (request_body.get("appliedFacets") or {}).items()
                }
                applied[parameter] = [str(value_id)]
                return {**request_body, "appliedFacets": applied}

            async def collect_partitioned(
                request_body: dict[str, Any],
                first: dict[str, Any] | None = None,
                facet_index: int = 0,
            ) -> tuple[list[dict[str, Any]], int | None, bool, int, set[str]]:
                """Collect a query, recursively splitting every capped branch."""
                initial = first if first is not None else (await fetch_page(0, request_body=request_body))[1]
                query_total = int(initial.get("total") or 0)
                is_capped = query_total >= partition_cap

                if is_capped:
                    for index in range(facet_index, len(partition_facets)):
                        parameter = partition_facets[index]
                        values = facet_values(initial, parameter)
                        if not values:
                            continue
                        rows: list[dict[str, Any]] = []
                        totals: list[int] = []
                        complete = True
                        invalid_count = 0
                        used_facets: set[str] = {parameter}
                        for value in values:
                            child_rows, child_total, child_complete, child_invalid, child_facets = await collect_partitioned(
                                with_facet(request_body, parameter, value["id"]),
                                facet_index=index + 1,
                            )
                            rows.extend(child_rows)
                            if child_total is not None:
                                totals.append(child_total)
                            complete = complete and child_complete
                            invalid_count += child_invalid
                            used_facets.update(child_facets)
                        return rows, (sum(totals) if totals else None), complete, invalid_count, used_facets

                    # The visible pages are still useful for additions and
                    # updates, but a capped leaf cannot prove that omitted
                    # existing roles are closed.
                    rows, total, _complete, invalid_count = await collect_query(request_body, initial)
                    return rows, total, False, invalid_count, set()

                rows, total, complete, invalid_count = await collect_query(request_body, initial)
                return rows, total, complete, invalid_count, set()

            raw_jobs, total, source_complete, invalid_count, used_partition_facets = await collect_partitioned(
                body, first_data
            )
            partition_name = ">".join(
                parameter for parameter in partition_facets if parameter in used_partition_facets
            ) or None

        jobs = [self.raw_job(job, api_url, source_url) for job in raw_jobs]
        if total is not None:
            unique_keys = {
                job.external_job_id or job.url
                for job in jobs
                if job.external_job_id or job.url != source_url
            }
            canonical_count = len(unique_keys)
            duplicate_count = max(len(jobs) - canonical_count, 0)
            # Partitioned Workday queries can legitimately overlap at facet
            # boundaries. If unique rows plus overlapping copies cover the
            # publisher total, the unique ID count is the official snapshot.
            overlap_accounted = canonical_count + duplicate_count >= total
            coverage_complete = bool(source_complete) if partition_name else bool(source_complete and canonical_count >= total)
            if partition_name and overlap_accounted and canonical_count > 0:
                coverage_complete = True
            official_count = canonical_count if partition_name and overlap_accounted else total
            for job in jobs:
                job.payload.setdefault("source_reported_count", official_count)
                job.payload.setdefault("source_expected_count", canonical_count)
                job.payload.setdefault("source_complete", coverage_complete)
                job.payload.setdefault("source_invalid_count", invalid_count)
                job.payload.setdefault("source_duplicate_count", duplicate_count)
                job.payload.setdefault(
                    "source_missing_count",
                    0 if (partition_name and overlap_accounted) else max(total - canonical_count, 0),
                )
                if partition_name:
                    job.payload.setdefault("source_partition_facet", partition_name)
                    if overlap_accounted:
                        job.payload.setdefault(
                            "source_coverage_note",
                            "Workday partition totals overlapped; official count is unique job IDs.",
                        )
        return jobs


class ICIMSConnector(Connector):
    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        api_url = config.get("api_url")
        if not api_url:
            raise ValueError("iCIMS requires connector_config.api_url for the tenant's public API")
        data = await self.get_json(api_url)
        jobs = data.get("jobs", data.get("results", data if isinstance(data, list) else []))
        return [RawJob(str(j.get("id") or j.get("jobId")), j.get("title", "Untitled"), j.get("url") or source_url,
                       j.get("location"), j.get("department"), j.get("description"), j) for j in jobs]


class AmazonJobsConnector(Connector):
    """Fetch Amazon's public ``amazon.jobs`` JSON search feed.

    The endpoint is offset based and reports a capped ``hits`` value.  The
    cap is retained as explicit source metadata so a capped result cannot
    close roles from an earlier complete crawl.
    """

    default_page_size = 100
    default_max_results = 10_000

    @staticmethod
    def _facet_buckets(facets: Any, key: str) -> list[tuple[str, int]]:
        """Return ``(bucket_id, count)`` pairs from Amazon facet payloads."""
        if not isinstance(facets, dict):
            return []
        buckets = facets.get(key)
        if not isinstance(buckets, list):
            return []
        items: list[tuple[str, int]] = []
        for bucket in buckets:
            if not isinstance(bucket, dict) or not bucket:
                continue
            name, raw_count = next(iter(bucket.items()))
            try:
                count = int(raw_count)
            except (TypeError, ValueError):
                continue
            if name not in (None, "") and count > 0:
                items.append((str(name), count))
        return items

    @classmethod
    def _facet_total(cls, facets: Any, key: str) -> int | None:
        """Sum one official facet dimension when the API exposes buckets."""
        buckets = cls._facet_buckets(facets, key)
        return sum(count for _name, count in buckets) if buckets else None

    @staticmethod
    def _location(job: dict[str, Any]) -> str | None:
        value = job.get("location") or job.get("normalized_location")
        if isinstance(value, str) and value.strip():
            return value.strip()
        locations = job.get("locations")
        if not isinstance(locations, list):
            return None
        values: list[str] = []
        for item in locations:
            if isinstance(item, dict):
                item_value = item.get("normalizedLocation") or item.get("location")
                if item_value:
                    values.append(str(item_value))
                continue
            if not isinstance(item, str):
                continue
            try:
                decoded = json.loads(item)
            except json.JSONDecodeError:
                decoded = None
            if isinstance(decoded, dict):
                item_value = decoded.get("normalizedLocation") or decoded.get("location")
                if item_value:
                    values.append(str(item_value))
            elif item.strip():
                values.append(item.strip())
        return "; ".join(dict.fromkeys(values)) or None

    @staticmethod
    def _url(source_url: str, job: dict[str, Any], external_id: str | None) -> str:
        path = job.get("job_path") or job.get("jobPath") or job.get("url")
        if path:
            return urljoin(source_url, str(path))
        if external_id:
            return urljoin(source_url, f"/en/jobs/{external_id}")
        return source_url

    @classmethod
    def raw_job(cls, source_url: str, job: dict[str, Any]) -> RawJob:
        external_id = job.get("id_icims") or job.get("id") or job.get("job_path")
        external_id = str(external_id) if external_id is not None else None
        description = job.get("description") or job.get("description_short")
        payload = _official_listing_payload(job, description)
        # Normalize fields used by the AI feature store while retaining the
        # original Amazon payload for provenance and future extraction.
        for target, key in (
            ("date_posted", "posted_date"),
            ("employment_type", "job_schedule_type"),
            ("qualifications", "basic_qualifications"),
            ("preferred_qualifications", "preferred_qualifications"),
        ):
            if payload.get(target) in (None, "", []) and payload.get(key) not in (None, "", []):
                payload[target] = payload[key]
        return RawJob(
            external_id,
            str(job.get("title") or "Untitled"),
            cls._url(source_url, job, external_id),
            cls._location(job),
            job.get("job_category") or job.get("job_family") or job.get("business_category"),
            description,
            payload,
        )

    async def _request_json(
        self,
        client: httpx.AsyncClient,
        source_url: str,
        params: list[tuple[str, Any]],
        retries: int,
    ) -> dict[str, Any]:
        data: dict[str, Any] | None = None
        for attempt in range(retries):
            try:
                response = await client.get(source_url, params=params)
                response.raise_for_status()
                payload = response.json()
                if not isinstance(payload, dict):
                    raise ValueError("Amazon jobs response must be a JSON object")
                data = payload
                break
            except (httpx.HTTPError, ValueError):
                if attempt == retries - 1:
                    raise
                await asyncio.sleep(0.5 * (attempt + 1))
        if data is None:
            raise RuntimeError("Amazon jobs request did not return JSON")
        return data

    async def _paginate_query(
        self,
        client: httpx.AsyncClient,
        source_url: str,
        base_params: list[tuple[str, Any]],
        page_size: int,
        retries: int,
        max_results: int,
    ) -> tuple[list[dict[str, Any]], int | None, bool, bool]:
        raw_jobs: list[dict[str, Any]] = []
        offset = 0
        reported_total: int | None = None
        boundary_complete = False
        while len(raw_jobs) < max_results:
            params = [*base_params, ("result_limit", page_size), ("offset", offset)]
            data = await self._request_json(client, source_url, params, retries)
            page = data.get("jobs")
            if reported_total is None:
                try:
                    reported_total = int(data["hits"]) if data.get("hits") is not None else None
                except (TypeError, ValueError):
                    reported_total = None
            if page is None:
                raise ValueError("Amazon jobs response did not contain a jobs list")
            if not isinstance(page, list):
                raise ValueError("Amazon jobs response jobs field was not a list")
            if not page:
                boundary_complete = reported_total in (None, offset)
                break
            raw_jobs.extend(item for item in page if isinstance(item, dict))
            offset += len(page)
            if reported_total is not None and offset >= reported_total:
                boundary_complete = True
                break
            if len(page) < page_size:
                boundary_complete = reported_total is None or offset >= reported_total
                break
            await asyncio.sleep(0.12)
        provider_cap = bool(
            reported_total is not None
            and reported_total >= max_results
            and len(raw_jobs) >= max_results
        )
        return raw_jobs, reported_total, boundary_complete, provider_cap

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        page_size = min(max(int(config.get("page_size", self.default_page_size)), 1), self.default_page_size)
        max_results = max(page_size, int(config.get("max_results", self.default_max_results)))
        retries = max(1, int(config.get("retry_attempts", 3)))
        timeout = float(config.get("timeout", 45))
        base_params = [
            (str(key), value)
            for key, value in dict(config.get("params") or {}).items()
        ]
        request_delay = float(config.get("partition_delay_seconds", 0.15))
        raw_jobs: list[dict[str, Any]] = []
        official_facet_total: int | None = None
        any_partition_capped = False
        all_boundaries_complete = True
        async with httpx.AsyncClient(
            headers={
                "User-Agent": str(config.get("user_agent") or get_settings().crawler_user_agent),
                "Accept": "application/json",
                "Referer": "https://www.amazon.jobs/en/",
            },
            timeout=timeout,
            follow_redirects=True,
        ) as client:
            facet_params = [
                *base_params,
                ("result_limit", 1),
                ("offset", 0),
                ("facets[]", "normalized_country_code"),
                ("facets[]", "business_category"),
            ]
            try:
                facet_data = await self._request_json(client, source_url, facet_params, retries)
                country_buckets = self._facet_buckets(facet_data.get("facets"), "normalized_country_code_facet")
                category_total = self._facet_total(facet_data.get("facets"), "business_category_facet")
                country_total = sum(count for _name, count in country_buckets) if country_buckets else None
                if country_total and category_total and country_total == category_total:
                    official_facet_total = country_total
                elif country_total:
                    official_facet_total = country_total
            except (httpx.HTTPError, ValueError, TypeError, RuntimeError):
                country_buckets = []
                official_facet_total = None

            partitions: list[list[tuple[str, Any]]] = []
            if country_buckets:
                for country, country_count in country_buckets:
                    country_filter = [("normalized_country_code[]", country)]
                    if country_count < max_results:
                        partitions.append(country_filter)
                        continue
                    category_params = [
                        *base_params,
                        *country_filter,
                        ("result_limit", 1),
                        ("offset", 0),
                        ("facets[]", "business_category"),
                    ]
                    try:
                        category_data = await self._request_json(client, source_url, category_params, retries)
                        category_buckets = self._facet_buckets(
                            category_data.get("facets"), "business_category_facet"
                        )
                    except (httpx.HTTPError, ValueError, TypeError, RuntimeError):
                        category_buckets = []
                    if not category_buckets:
                        partitions.append([*country_filter, ("__capped", "1")])
                        continue
                    for category, category_count in category_buckets:
                        item = [*country_filter, ("business_category[]", category)]
                        if category_count >= max_results:
                            item.append(("__capped", "1"))
                        partitions.append(item)
                    await asyncio.sleep(request_delay)
            else:
                partitions.append([])

            for partition in partitions:
                marked_capped = any(key == "__capped" for key, _value in partition)
                query_params = [(key, value) for key, value in partition if key != "__capped"]
                page_jobs, reported_total, boundary_complete, provider_cap = await self._paginate_query(
                    client,
                    source_url,
                    [*base_params, *query_params],
                    page_size,
                    retries,
                    max_results,
                )
                raw_jobs.extend(page_jobs)
                if marked_capped or provider_cap:
                    any_partition_capped = True
                all_boundaries_complete = all_boundaries_complete and boundary_complete and not provider_cap
                await asyncio.sleep(request_delay)

        jobs_by_key: dict[str, RawJob] = {}
        invalid_count = 0
        for item in raw_jobs:
            job = self.raw_job(source_url, item)
            if not job.external_job_id and job.url == source_url:
                invalid_count += 1
                continue
            jobs_by_key.setdefault(job.external_job_id or job.url, job)
        jobs = list(jobs_by_key.values())
        canonical_count = len(jobs)
        duplicate_count = max(len(raw_jobs) - canonical_count - invalid_count, 0)
        coverage_complete = bool(
            official_facet_total is not None
            and all_boundaries_complete
            and not any_partition_capped
            and canonical_count >= official_facet_total
        )
        for job in jobs:
            job.payload.setdefault("source_reported_count", official_facet_total)
            job.payload.setdefault("source_expected_count", official_facet_total or canonical_count)
            job.payload.setdefault("source_count_basis", "publisher_facet" if official_facet_total is not None else "connector_canonical_count")
            job.payload.setdefault("source_count_source", "amazon:country+business_category")
            job.payload.setdefault("source_complete", coverage_complete)
            job.payload.setdefault("source_invalid_count", invalid_count)
            job.payload.setdefault("source_duplicate_count", duplicate_count)
            job.payload.setdefault("source_missing_count", max((official_facet_total or canonical_count) - canonical_count, 0))
            if any_partition_capped and official_facet_total is None:
                job.payload.setdefault(
                    "source_coverage_note",
                    "Amazon public search reports a 10,000-result ceiling; additional roles require partitioned queries.",
                )
            elif any_partition_capped:
                job.payload.setdefault(
                    "source_coverage_note",
                    "Amazon list pagination is capped at 10,000 in at least one country/category partition.",
                )
            elif official_facet_total is not None and canonical_count < official_facet_total:
                job.payload.setdefault(
                    "source_coverage_note",
                    "Amazon partitioned fetch has not yet reached the agreeing country/category facet total.",
                )
        return jobs


class GoogleCareersConnector(Connector):
    """Read Google Careers' public server data service job result pages."""

    _DATA_RE = re.compile(
        r"AF_initDataCallback\(\{key:\s*['\"]ds:1['\"].*?data:(.*?),\s*sideChannel:",
        re.IGNORECASE | re.DOTALL,
    )
    default_page_size = 20
    default_max_pages = 500

    @classmethod
    def _page_data(cls, body: str) -> tuple[list[list[Any]], int | None, int]:
        match = cls._DATA_RE.search(body)
        if not match:
            raise ValueError("Google Careers response did not contain ds:1 job data")
        try:
            data = json.loads(match.group(1).strip())
        except json.JSONDecodeError as exc:
            raise ValueError("Google Careers ds:1 job data was not valid JSON") from exc
        if not isinstance(data, list) or not data or not isinstance(data[0], list):
            raise ValueError("Google Careers ds:1 job data had an unexpected shape")
        total: int | None = None
        if len(data) > 2 and data[2] is not None:
            try:
                total = int(data[2])
            except (TypeError, ValueError):
                total = None
        page_size = self_size = cls.default_page_size
        if len(data) > 3 and data[3] is not None:
            try:
                page_size = max(1, int(data[3]))
            except (TypeError, ValueError):
                page_size = self_size
        return [row for row in data[0] if isinstance(row, list)], total, page_size

    @staticmethod
    def _location(row: list[Any]) -> str | None:
        locations = row[9] if len(row) > 9 else None
        values: list[str] = []
        if isinstance(locations, list):
            for item in locations:
                if isinstance(item, list) and item and item[0]:
                    values.append(str(item[0]))
                elif isinstance(item, str) and item.strip():
                    values.append(item.strip())
        return "; ".join(dict.fromkeys(values)) or None

    @staticmethod
    def _body_value(value: Any) -> str | None:
        if isinstance(value, list):
            for item in reversed(value):
                if isinstance(item, str) and item.strip():
                    return item
        return value if isinstance(value, str) and value.strip() else None

    @classmethod
    def raw_job(cls, source_url: str, row: list[Any]) -> RawJob:
        external_id = str(row[0]) if row and row[0] not in (None, "") else None
        title = str(row[1] or "Untitled") if len(row) > 1 else "Untitled"
        responsibilities = cls._body_value(row[3]) if len(row) > 3 else None
        qualifications = cls._body_value(row[4]) if len(row) > 4 else None
        description = cls._body_value(row[10]) if len(row) > 10 else None
        if not description:
            description = "\n".join(value for value in (responsibilities, qualifications) if value) or None
        payload: dict[str, Any] = {
            "google_job_id": external_id,
            "google_company_path": row[5] if len(row) > 5 else None,
            "google_company": row[7] if len(row) > 7 else None,
            "google_language": row[8] if len(row) > 8 else None,
            "google_locations": row[9] if len(row) > 9 else None,
            "responsibilities": responsibilities,
            "qualifications": qualifications,
        }
        payload = {key: value for key, value in payload.items() if value not in (None, "", [])}
        if qualifications:
            payload["qualification"] = qualifications
        payload = {**(row[20] if len(row) > 20 and isinstance(row[20], dict) else {}), **payload}
        payload = _official_listing_payload(payload, description)
        url = urljoin(source_url, f"/about/careers/applications/jobs/results/{external_id}") if external_id else source_url
        return RawJob(external_id, title, url, cls._location(row), row[7] if len(row) > 7 else None, description, payload)

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        start_page = max(1, int(config.get("start_page", 1)))
        max_pages = max(1, int(config.get("max_pages", self.default_max_pages)))
        retries = max(1, int(config.get("retry_attempts", 3)))
        timeout = float(config.get("timeout", 45))
        base_params = dict(config.get("params") or {})
        raw_jobs: list[RawJob] = []
        reported_total: int | None = None
        page_size = self.default_page_size
        boundary_complete = False
        async with httpx.AsyncClient(
            headers={
                "User-Agent": str(config.get("user_agent") or get_settings().crawler_user_agent),
                "Accept": "text/html,application/xhtml+xml",
                "Referer": "https://www.google.com/about/careers/applications/jobs/results/",
            },
            timeout=timeout,
            follow_redirects=True,
        ) as client:
            for page_number in range(start_page, start_page + max_pages):
                response = None
                for attempt in range(retries):
                    try:
                        response = await client.get(source_url, params={**base_params, "page": page_number})
                        response.raise_for_status()
                        rows, total, page_size = self._page_data(response.text)
                        break
                    except (httpx.HTTPError, ValueError):
                        if attempt == retries - 1:
                            raise
                        await asyncio.sleep(0.5 * (attempt + 1))
                if reported_total is None:
                    reported_total = total
                if not rows:
                    boundary_complete = reported_total in (None, len(raw_jobs))
                    break
                raw_jobs.extend(self.raw_job(source_url, row) for row in rows if row)
                if reported_total is not None and len(raw_jobs) >= reported_total:
                    boundary_complete = True
                    break
                if len(rows) < page_size:
                    boundary_complete = reported_total is None or len(raw_jobs) >= reported_total
                    break

        jobs_by_key: dict[str, RawJob] = {}
        invalid_count = 0
        for job in raw_jobs:
            if not job.external_job_id or job.url == source_url:
                invalid_count += 1
                continue
            jobs_by_key.setdefault(job.external_job_id, job)
        jobs = list(jobs_by_key.values())
        canonical_count = len(jobs)
        duplicate_count = max(len(raw_jobs) - canonical_count - invalid_count, 0)
        provider_cap = bool(reported_total is not None and len(raw_jobs) < reported_total and len(jobs) >= max_pages * page_size)
        coverage_complete = bool(
            reported_total is not None
            and boundary_complete
            and not provider_cap
            and canonical_count >= reported_total
        )
        for job in jobs:
            job.payload.setdefault("source_reported_count", reported_total)
            job.payload.setdefault("source_expected_count", canonical_count)
            job.payload.setdefault("source_complete", coverage_complete)
            job.payload.setdefault("source_invalid_count", invalid_count)
            job.payload.setdefault("source_duplicate_count", duplicate_count)
            job.payload.setdefault("source_missing_count", max((reported_total or canonical_count) - canonical_count, 0))
            if provider_cap:
                job.payload.setdefault("source_coverage_note", "Google Careers pagination reached connector max_pages before the reported total.")
        return jobs


class MicrosoftCareersConnector(Connector):
    """Fetch Microsoft's official public PCS/Eightfold search API."""

    default_page_size = 10
    default_max_results = 5_000
    search_endpoint = "https://apply.careers.microsoft.com/api/pcsx/search"
    detail_endpoint = "https://apply.careers.microsoft.com/api/pcsx/position_details"

    @staticmethod
    def _location(position: dict[str, Any]) -> str | None:
        values = position.get("locations") or position.get("standardizedLocations") or []
        if isinstance(values, str):
            values = [values]
        if not isinstance(values, list):
            return None
        return "; ".join(dict.fromkeys(str(value).strip() for value in values if str(value).strip())) or None

    @classmethod
    def raw_job(cls, source_url: str, position: dict[str, Any], domain: str) -> RawJob:
        external_id = position.get("id") or position.get("atsJobId") or position.get("displayJobId")
        external_id = str(external_id) if external_id is not None else None
        path = position.get("positionUrl") or (f"/careers/job/{external_id}" if external_id else None)
        url = urljoin("https://apply.careers.microsoft.com", str(path)) if path else source_url
        payload = dict(position)
        payload["microsoft_position_id"] = external_id
        payload["microsoft_domain"] = domain
        return RawJob(
            external_id,
            str(position.get("name") or "Untitled"),
            url,
            cls._location(position),
            position.get("department"),
            None,
            payload,
        )

    @classmethod
    async def fetch_detail(cls, client: httpx.AsyncClient, raw: RawJob, config: dict[str, Any]) -> RawJob:
        position_id = raw.payload.get("microsoft_position_id") or raw.external_job_id
        if not position_id:
            raise ValueError("Microsoft listing has no position ID for detail fetch")
        domain = str(config.get("domain") or "microsoft.com")
        endpoint = str(config.get("detail_api_url") or cls.detail_endpoint)
        response = await client.get(endpoint, params={"position_id": position_id, "domain": domain, "hl": str(config.get("language") or "en")})
        response.raise_for_status()
        body = response.json()
        data = body.get("data") if isinstance(body, dict) else None
        if not isinstance(data, dict):
            raise ValueError("Microsoft detail response did not contain a position")
        description = data.get("jobDescription") or data.get("description")
        if not description:
            raise ValueError("Microsoft detail response did not contain a job description")
        payload = _official_listing_payload(data, description)
        payload["microsoft_position_id"] = str(position_id)
        payload["microsoft_domain"] = domain
        return RawJob(
            raw.external_job_id,
            str(data.get("name") or raw.title),
            raw.url,
            cls._location(data) or raw.location,
            data.get("department") or raw.department,
            description,
            payload,
        )

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        api_url = str(config.get("api_url") or self.search_endpoint)
        domain = str(config.get("domain") or "microsoft.com")
        page_size = max(1, int(config.get("page_size", self.default_page_size)))
        max_results = max(page_size, int(config.get("max_results", self.default_max_results)))
        retries = max(1, int(config.get("retry_attempts", 3)))
        timeout = float(config.get("timeout", 45))
        offset = max(0, int(config.get("offset", 0)))
        query = str(config.get("query") or "")
        location = str(config.get("location") or "")
        filters = config.get("filters") or {}
        raw_positions: list[dict[str, Any]] = []
        reported_total: int | None = None
        boundary_complete = False
        async with httpx.AsyncClient(
            headers={
                "User-Agent": str(config.get("user_agent") or get_settings().crawler_user_agent),
                "Accept": "application/json",
                "Referer": "https://apply.careers.microsoft.com/careers",
            },
            timeout=timeout,
            follow_redirects=True,
        ) as client:
            while len(raw_positions) < max_results:
                params: dict[str, Any] = {"domain": domain, "query": query, "location": location, "start": offset}
                if config.get("sort_by"):
                    params["sort_by"] = config["sort_by"]
                for key, values in filters.items():
                    for value in values if isinstance(values, list) else [values]:
                        filter_name = re.sub(r"[^a-z0-9]+", "_", str(key).lower()).strip("_")
                        params[f"filter_{filter_name}"] = value
                response = None
                for attempt in range(retries):
                    try:
                        response = await client.get(api_url, params=params)
                        response.raise_for_status()
                        body = response.json()
                        break
                    except (httpx.HTTPError, ValueError):
                        if attempt == retries - 1:
                            raise
                        await asyncio.sleep(0.5 * (attempt + 1))
                data = body.get("data") if isinstance(body, dict) else None
                if not isinstance(data, dict):
                    raise ValueError("Microsoft search response did not contain data")
                page = data.get("positions")
                if reported_total is None:
                    try:
                        reported_total = int(data.get("count")) if data.get("count") is not None else None
                    except (TypeError, ValueError):
                        reported_total = None
                if page is None:
                    raise ValueError("Microsoft search response did not contain positions")
                if not isinstance(page, list):
                    raise ValueError("Microsoft search positions field was not a list")
                if not page:
                    boundary_complete = reported_total in (None, offset)
                    break
                raw_positions.extend(position for position in page if isinstance(position, dict))
                offset += len(page)
                if reported_total is not None and offset >= reported_total:
                    boundary_complete = True
                    break
                if len(page) < page_size:
                    boundary_complete = reported_total is None or offset >= reported_total
                    break

        jobs_by_key: dict[str, RawJob] = {}
        invalid_count = 0
        for position in raw_positions:
            job = self.raw_job(source_url, position, domain)
            if not job.external_job_id or job.url == source_url:
                invalid_count += 1
                continue
            jobs_by_key.setdefault(job.external_job_id, job)
        jobs = list(jobs_by_key.values())
        canonical_count = len(jobs)
        duplicate_count = max(len(raw_positions) - canonical_count - invalid_count, 0)
        provider_cap = bool(reported_total is not None and reported_total > max_results and len(raw_positions) >= max_results)
        coverage_complete = bool(
            reported_total is not None
            and boundary_complete
            and not provider_cap
            and canonical_count >= reported_total
        )
        for job in jobs:
            job.payload.setdefault("source_reported_count", reported_total)
            job.payload.setdefault("source_expected_count", canonical_count)
            job.payload.setdefault("source_complete", coverage_complete)
            job.payload.setdefault("source_invalid_count", invalid_count)
            job.payload.setdefault("source_duplicate_count", duplicate_count)
            job.payload.setdefault("source_missing_count", max((reported_total or canonical_count) - canonical_count, 0))
            if provider_cap:
                job.payload.setdefault("source_coverage_note", "Microsoft public search was limited by connector max_results before the reported total.")
        return jobs



class AppleCareersConnector(Connector):
    """Fetch Apple's public Jobs API for North American locations.

    Apple exposes a public, offset-free page API. The endpoint accepts a
    location code in ``filters.locations`` and reports the total for that
    location. We crawl the US and Canada scopes separately, then de-duplicate
    multi-location roles by Apple's stable position ID.
    """

    search_endpoint = "https://jobs.apple.com/api/v1/search"
    default_locations = ("postLocation-USA", "postLocation-CANC")
    default_page_size = 20
    default_max_pages = 500

    @staticmethod
    def _location(job: dict[str, Any]) -> str | None:
        values: list[str] = []
        locations = job.get("locations")
        if isinstance(locations, list):
            for item in locations:
                if not isinstance(item, dict):
                    continue
                name = item.get("name") or item.get("city")
                region = item.get("stateProvince") or item.get("region")
                country = item.get("countryName")
                value = ", ".join(str(part).strip() for part in (name, region, country) if str(part or "").strip())
                if value:
                    values.append(value)
        return "; ".join(dict.fromkeys(values)) or None

    @staticmethod
    def _team(job: dict[str, Any]) -> str | None:
        team = job.get("team")
        if isinstance(team, dict):
            return str(team.get("teamName") or team.get("teamCode") or "").strip() or None
        return None

    @classmethod
    def raw_job(cls, source_url: str, job: dict[str, Any], locale: str) -> RawJob:
        external_id = job.get("positionId") or job.get("id") or job.get("jobPositionId")
        external_id = str(external_id) if external_id not in (None, "") else None
        slug = str(job.get("transformedPostingTitle") or "job").strip("/")
        url = f"https://jobs.apple.com/{locale}/details/{external_id}/{slug}" if external_id else source_url
        summary = job.get("jobSummary")
        payload = _official_listing_payload(job, summary)
        payload.update({
            "apple_job_id": external_id,
            "apple_job_type": job.get("type"),
            "apple_req_id": job.get("reqId"),
            "apple_team": job.get("team"),
            "apple_posting_date": job.get("postingDate"),
            "apple_post_date_gmt": job.get("postDateInGMT"),
            **({"date_posted": job.get("postDateInGMT") or job.get("postingDate")}
               if (job.get("postDateInGMT") or job.get("postingDate")) not in (None, "")
               and payload.get("date_posted") in (None, "") else {}),
            "apple_country_ids": [
                item.get("countryID")
                for item in (job.get("locations") or [])
                if isinstance(item, dict) and item.get("countryID")
            ],
        })
        return RawJob(
            external_id,
            str(job.get("postingTitle") or "Untitled"),
            url,
            cls._location(job),
            cls._team(job),
            str(summary) if summary not in (None, "") else None,
            payload,
        )

    @classmethod
    async def fetch_detail(cls, client: httpx.AsyncClient, raw: RawJob, config: dict[str, Any]) -> RawJob:
        """Fetch Apple's official JSON detail resource for a requisition."""
        job_id = str(raw.external_job_id or raw.payload.get('apple_job_id') or '').strip()
        if not job_id:
            raise ValueError('Apple Careers detail requires a job ID')
        template = str(config.get('detail_api_url_template') or 'https://jobs.apple.com/api/v1/jobDetails/{job_id}')
        endpoint = template.format(job_id=job_id, position_id=job_id)
        headers = {
            'User-Agent': str(config.get('user_agent') or 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'),
            'Accept': 'application/json, text/plain, */*',
            'Origin': 'https://jobs.apple.com',
            'Referer': 'https://jobs.apple.com/en-us/search',
        }
        response = await client.get(endpoint, headers=headers)
        response.raise_for_status()
        body = response.json()
        detail = body.get('res') if isinstance(body, dict) else None
        if not isinstance(detail, dict):
            raise ValueError('Apple Careers detail response did not contain res')
        def clean(value: Any) -> str:
            if isinstance(value, list):
                return '\n'.join(clean(item) for item in value if clean(item))
            return str(value or '').strip()
        sections: list[str] = []
        for label, key in (('Description', 'description'), ('Responsibilities', 'responsibilities'), ('Minimum Qualifications', 'minimumQualifications'), ('Preferred Qualifications', 'preferredQualifications')):
            value = clean(detail.get(key))
            if value and value not in sections:
                sections.append(f'{label}:\n{value}')
        description = '\n\n'.join(sections) or raw.description
        payload = dict(raw.payload or {})
        team = clean(detail.get('teamNames')) or None
        payload.update({'detail_status': 'fetched_json', 'detail_url': str(response.url), 'detail_payload': detail, 'detail_location': cls._location(detail), 'detail_department': team})
        return RawJob(raw.external_job_id, clean(detail.get('postingTitle')) or raw.title, raw.url, raw.location or cls._location(detail), raw.department or team, description, payload)

    @staticmethod
    def _payload(location: str, page: int, locale: str, sort: str) -> dict[str, Any]:
        return {
            "query": "",
            "filters": {"locations": [location]},
            "page": page,
            "locale": locale,
            "sort": sort,
            "format": {"longDate": "MMMM D, YYYY", "mediumDate": "MMM D, YYYY"},
        }

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        endpoint = str(config.get("api_url") or source_url or self.search_endpoint)
        locale = str(config.get("locale") or "en-us").lower()
        page_size = max(1, min(int(config.get("page_size", self.default_page_size)), 100))
        max_pages = max(1, min(int(config.get("max_pages", self.default_max_pages)), 1000))
        retries = max(1, min(int(config.get("retry_attempts", 3)), 5))
        timeout = float(config.get("timeout", 45))
        sort = str(config.get("sort") or "newest")
        locations = config.get("locations") or self.default_locations
        if isinstance(locations, str):
            locations = [locations]
        location_codes = [str(item).strip() for item in locations if str(item).strip()]
        if not location_codes:
            raise ValueError("Apple Careers requires at least one location code")

        raw_jobs: list[dict[str, Any]] = []
        reported_by_location: dict[str, int] = {}
        async with httpx.AsyncClient(
            headers={
                # Apple rejects generic crawler identifiers with 403; use a browser-like
                # default while keeping an explicit per-source override available.
                "User-Agent": str(config.get("user_agent") or "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"),
                "Accept": "application/json, text/plain, */*",
                "Content-Type": "application/json",
                "Origin": "https://jobs.apple.com",
                "Referer": "https://jobs.apple.com/en-us/search",
            },
            timeout=timeout,
            follow_redirects=True,
        ) as client:
            for location in location_codes:
                page = 1
                location_jobs: list[dict[str, Any]] = []
                reported_total: int | None = None
                while page <= max_pages:
                    response: httpx.Response | None = None
                    body: Any = None
                    for attempt in range(retries):
                        try:
                            response = await client.post(endpoint, json=self._payload(location, page, locale, sort))
                            response.raise_for_status()
                            body = response.json()
                            break
                        except (httpx.HTTPError, ValueError):
                            if attempt == retries - 1:
                                raise
                            await asyncio.sleep(0.5 * (attempt + 1))
                    if not isinstance(body, dict):
                        raise ValueError("Apple Careers search response was not an object")
                    result = body.get("res")
                    if not isinstance(result, dict):
                        raise ValueError("Apple Careers search response did not contain res")
                    rows = result.get("searchResults")
                    if not isinstance(rows, list):
                        raise ValueError("Apple Careers search response did not contain searchResults")
                    if reported_total is None:
                        try:
                            reported_total = int(result.get("totalRecords")) if result.get("totalRecords") is not None else None
                        except (TypeError, ValueError):
                            reported_total = None
                    location_jobs.extend(row for row in rows if isinstance(row, dict))
                    if not rows:
                        if page == 1 and (reported_total or 0) > 0:
                            raise ValueError(f"Apple Careers returned an empty first page for {location}")
                        break
                    if reported_total is not None and len(location_jobs) >= reported_total:
                        break
                    if len(rows) < page_size:
                        if reported_total is None or len(location_jobs) >= reported_total:
                            break
                        raise ValueError(
                            f"Apple Careers pagination ended early for {location}: "
                            f"fetched={len(location_jobs)}, reported={reported_total}"
                        )
                    page += 1
                else:
                    raise ValueError(f"Apple Careers exceeded max_pages for {location}")
                if reported_total is None:
                    reported_total = len(location_jobs)
                if len(location_jobs) < reported_total:
                    raise ValueError(
                        f"Apple Careers did not reconcile {location}: "
                        f"fetched={len(location_jobs)}, reported={reported_total}"
                    )
                reported_by_location[location] = reported_total
                raw_jobs.extend(location_jobs)

        jobs_by_key: dict[str, RawJob] = {}
        invalid_count = 0
        for item in raw_jobs:
            job = self.raw_job(endpoint, item, locale)
            if not job.external_job_id or job.url == endpoint:
                invalid_count += 1
                continue
            jobs_by_key.setdefault(job.external_job_id, job)
        jobs = list(jobs_by_key.values())
        if not jobs:
            raise ValueError("Apple Careers returned an empty North America snapshot")
        duplicate_count = max(len(raw_jobs) - len(jobs) - invalid_count, 0)
        canonical_count = len(jobs)
        for job in jobs:
            job.payload.update({
                "source_reported_count": canonical_count,
                "source_expected_count": canonical_count,
                "source_complete": True,
                "source_invalid_count": invalid_count,
                "source_duplicate_count": duplicate_count,
                "source_missing_count": 0,
                "source_provider_total": sum(reported_by_location.values()),
                "source_reported_by_location": reported_by_location,
                "source_scope": "north_america",
            })
        return jobs


class MetaCareersConnector(Connector):
    """Fetch Meta Careers' anonymous public Relay job-search snapshot.

    Meta's public job-search page exposes the same query used by its web UI.
    The query returns the complete ``all_jobs`` list in one response (there is
    no cursor or page parameter).  The short-lived LSD token is read from the
    public landing page so scheduled server crawls do not depend on a browser
    session or a stored credential.
    """

    search_endpoint = "https://www.metacareers.com/graphql"
    landing_page = "https://www.metacareers.com/jobsearch/"
    default_doc_id = "27129360303422352"
    default_operation = "CareersJobSearchResultsV2DataQuery"

    @staticmethod
    def _token(html: str) -> str:
        match = re.search(r'\"LSD\",\[\],\{\"token\":\"([^\"]+)\"', html)
        if not match:
            raise ValueError("Meta Careers landing page did not expose an LSD token")
        return match.group(1)

    @staticmethod
    def _search_input(config: dict[str, Any]) -> dict[str, Any]:
        defaults: dict[str, Any] = {
            "q": None,
            "divisions": [],
            "offices": [],
            "roles": [],
            "leadership_levels": [],
            "saved_jobs": [],
            "saved_searches": [],
            "sub_teams": [],
            "teams": [],
            "is_leadership": False,
            "is_remote_only": False,
            "sort_by_new": False,
            "results_per_page": None,
        }
        supplied = config.get("search_input")
        if isinstance(supplied, dict):
            defaults.update(supplied)
        return defaults

    @staticmethod
    def _location(job: dict[str, Any]) -> str | None:
        values = job.get("locations")
        if isinstance(values, str):
            values = [values]
        if not isinstance(values, list):
            return None
        return "; ".join(dict.fromkeys(str(value).strip() for value in values if str(value).strip())) or None

    @classmethod
    def raw_job(cls, source_url: str, job: dict[str, Any]) -> RawJob:
        external_id = job.get("id")
        external_id = str(external_id) if external_id not in (None, "") else None
        url = (
            f"https://www.metacareers.com/profile/job_details/{external_id}/"
            if external_id else source_url
        )
        payload = {
            "meta_job_id": external_id,
            "meta_teams": job.get("teams") or [],
            "meta_sub_teams": job.get("sub_teams") or [],
            "detail_source": "meta_public_job_details",
        }
        return RawJob(
            external_id,
            str(job.get("title") or "Untitled"),
            url,
            cls._location(job),
            "; ".join(str(value) for value in (job.get("teams") or []) if value) or None,
            None,
            payload,
        )

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        endpoint = str(config.get("api_url") or source_url or self.search_endpoint)
        landing_url = str(config.get("landing_url") or self.landing_page)
        doc_id = str(config.get("doc_id") or self.default_doc_id)
        operation = str(config.get("operation_name") or self.default_operation)
        timeout = float(config.get("timeout", 60))
        retries = max(1, int(config.get("retry_attempts", 3)))
        user_agent = str(config.get("user_agent") or get_settings().crawler_user_agent)
        base_headers = {
            "User-Agent": user_agent,
            "Accept": "*/*",
            "Origin": "https://www.metacareers.com",
            "Referer": landing_url,
        }
        async with httpx.AsyncClient(headers=base_headers, timeout=timeout, follow_redirects=True) as client:
            landing_response = await client.get(landing_url)
            landing_response.raise_for_status()
            lsd = self._token(landing_response.text)
            variables = {
                "search_input": self._search_input(config),
                "viewasUserID": None,
                "isLoggedIn": False,
            }
            form = {
                "av": "0",
                "__user": "0",
                "__a": "1",
                "__comet_req": "31",
                "dpr": "1",
                "lsd": lsd,
                "fb_api_caller_class": "RelayModern",
                "fb_api_req_friendly_name": operation,
                "server_timestamps": "true",
                "variables": json.dumps(variables, separators=(",", ":")),
                "doc_id": doc_id,
            }
            response = None
            for attempt in range(retries):
                try:
                    response = await client.post(
                        endpoint,
                        data=form,
                        headers={
                            "Content-Type": "application/x-www-form-urlencoded",
                            "X-FB-Friendly-Name": operation,
                            "X-FB-LSD": lsd,
                            "X-ASBD-ID": str(config.get("asbd_id") or "359341"),
                        },
                    )
                    response.raise_for_status()
                    body = response.json()
                    break
                except (httpx.HTTPError, ValueError):
                    if attempt == retries - 1:
                        raise
                    await asyncio.sleep(0.75 * (attempt + 1))
            if not isinstance(body, dict):
                raise ValueError("Meta Careers GraphQL response was not an object")
            if body.get("errors"):
                raise ValueError(f"Meta Careers GraphQL returned errors: {body['errors']}")
            data = body.get("data") or {}
            result = data.get("job_search_with_featured_jobs_v2")
            raw_jobs = result.get("all_jobs") if isinstance(result, dict) else None
            if not isinstance(raw_jobs, list):
                raise ValueError("Meta Careers response did not contain all_jobs")

        jobs_by_key: dict[str, RawJob] = {}
        invalid_count = 0
        for item in raw_jobs:
            if not isinstance(item, dict):
                invalid_count += 1
                continue
            job = self.raw_job(endpoint, item)
            if not job.external_job_id or job.url == endpoint:
                invalid_count += 1
                continue
            jobs_by_key.setdefault(job.external_job_id, job)
        jobs = list(jobs_by_key.values())
        if not jobs:
            raise ValueError("Meta Careers returned an empty all_jobs snapshot")
        duplicate_count = max(len(raw_jobs) - len(jobs) - invalid_count, 0)
        count = len(jobs)
        for job in jobs:
            job.payload.update({
                "source_reported_count": count,
                "source_expected_count": count,
                "source_complete": True,
                "source_invalid_count": invalid_count,
                "source_duplicate_count": duplicate_count,
                "source_missing_count": 0,
                "source_snapshot_mode": "unpaginated_all_jobs",
                "meta_graphql_doc_id": doc_id,
            })
        return jobs


class AccentureConnector(Connector):
    """Read the public Accenture site feed, scoped to its visible country site.

    The site's public job search is backed by a separate Elastic endpoint.
    Accenture's global Workday tenant exposes a much larger internal/global
    facet inventory, so it must not be used as the completeness boundary for
    the USA public careers site.
    """

    default_api_url = "https://www.accenture.com/api/accenture/elastic/findjobs"
    default_page_size = 100

    @staticmethod
    def _text(value: Any) -> str | None:
        if isinstance(value, str) and value.strip():
            return value.strip()
        if isinstance(value, list):
            items = [str(item).strip() for item in value if str(item).strip()]
            return " | ".join(items) if items else None
        return None

    @classmethod
    def raw_job(cls, item: dict[str, Any], source_url: str, country_site: str, country: str) -> RawJob:
        external_id = item.get("requisitionId") or item.get("guid")
        raw_url = str(item.get("jobDetailUrl") or "").strip()
        url = raw_url.replace("{0}", country_site) if raw_url else source_url
        location = cls._text(item.get("location")) or cls._text(item.get("feedCity"))
        # The public endpoint is scoped by ``jobCountry`` but some listings
        # omit a location (or return only an internal location code). Preserve
        # that scope so downstream region filters do not discard valid roles.
        country_label = {"US": "United States", "USA": "United States"}.get(country.strip().upper(), country.strip())
        if country_label and country_label.casefold() not in (location or "").casefold():
            location = f"{location}, {country_label}" if location else country_label
        department = (
            cls._text(item.get("areaOfInterest"))
            or cls._text(item.get("function"))
            or cls._text(item.get("jobFamilyGroup"))
        )
        description = item.get("jobDescription") or item.get("jobDescriptionClean")
        payload = _official_listing_payload(item, description)
        payload["accenture_public_country_site"] = country_site
        return RawJob(
            str(external_id) if external_id else None,
            str(item.get("title") or "Untitled"),
            url,
            location,
            department,
            str(description) if description else None,
            payload,
        )

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        api_url = str(config.get("api_url") or self.default_api_url)
        country = str(config.get("job_country") or "USA")
        country_site = str(config.get("country_site") or "us-en")
        language = str(config.get("job_language") or "en")
        page_size = max(1, min(int(config.get("page_size", self.default_page_size)), 100))
        concurrency = max(1, min(int(config.get("listing_concurrency", 4)), 8))
        retries = max(1, min(int(config.get("listing_retry_attempts", 4)), 6))
        timeout = float(config.get("timeout", 45))
        base_form = {
            "jobKeyword": "",
            "jobCountry": country,
            "jobLanguage": language,
            "countrySite": country_site,
            "sortBy": str(config.get("sort_by", 2)),
            "searchType": str(config.get("search_type") or "vectorSearch"),
            "enableQueryBoost": "true",
            "minScore": str(config.get("min_score", "0.6")),
            "getFeedbackJudgmentEnabled": "true",
            "useCleanEmbedding": "true",
            "score": "true",
            "totalHits": "true",
            "debugQuery": "false",
            "jobFilters": "[]",
            **(config.get("request_form") or {}),
        }
        headers = {
            "User-Agent": str(config.get("user_agent") or get_settings().crawler_user_agent),
            "Referer": source_url,
            "Accept": "application/json, text/plain, */*",
        }

        async with httpx.AsyncClient(headers=headers, timeout=timeout, follow_redirects=True) as client:
            async def fetch_page(offset: int) -> dict[str, Any]:
                for attempt in range(retries):
                    try:
                        response = await client.post(
                            api_url,
                            data={**base_form, "startIndex": str(offset), "maxResultSize": str(page_size)},
                        )
                        retryable = response.status_code >= 500 or response.status_code in {408, 425, 429}
                        if retryable:
                            raise httpx.HTTPStatusError(
                                f"Accenture public feed returned {response.status_code}",
                                request=response.request,
                                response=response,
                            )
                        response.raise_for_status()
                        data = response.json()
                        if not isinstance(data, dict) or not isinstance(data.get("data"), list):
                            raise ValueError("Accenture public feed did not contain a job list")
                        return data
                    except (httpx.HTTPError, ValueError):
                        if attempt >= retries - 1:
                            raise
                        await asyncio.sleep(min(6.0, 0.75 * (attempt + 1)))
                raise RuntimeError("Accenture public feed page did not return")

            first = await fetch_page(0)
            total_hits = first.get("totalHits") if isinstance(first.get("totalHits"), dict) else {}
            total = int(total_hits.get("total") or 0)
            over_max_hits = str(total_hits.get("overMaxHits") or "").strip().casefold() == "true"
            pages: dict[int, list[Any]] = {0: first.get("data") or []}
            offsets = list(range(page_size, total, page_size))
            for index in range(0, len(offsets), concurrency):
                results = await asyncio.gather(*(fetch_page(offset) for offset in offsets[index:index + concurrency]))
                for offset, data in zip(offsets[index:index + concurrency], results):
                    pages[offset] = data.get("data") or []

        invalid_count = 0
        jobs_by_id: dict[str, RawJob] = {}
        for page in pages.values():
            for item in page:
                if not isinstance(item, dict) or not (item.get("requisitionId") or item.get("guid")):
                    invalid_count += 1
                    continue
                job = self.raw_job(item, source_url, country_site, country)
                if job.external_job_id:
                    jobs_by_id.setdefault(job.external_job_id, job)
        jobs = list(jobs_by_id.values())
        complete = not over_max_hits and len(jobs) >= total and invalid_count == 0
        duplicate_count = max(sum(len(page) for page in pages.values()) - len(jobs) - invalid_count, 0)
        for job in jobs:
            job.payload.update({
                "source_reported_count": total,
                "source_expected_count": len(jobs),
                "source_complete": complete,
                "source_invalid_count": invalid_count,
                "source_duplicate_count": duplicate_count,
                "source_missing_count": max(total - len(jobs), 0),
                "source_snapshot_mode": "accenture_public_country_feed",
            })
        if not jobs:
            raise ValueError("Accenture public feed returned zero usable jobs")
        return jobs


class PublicFeedConnector(Connector):
    """Configurable JSON feed adapter for permitted public job sources."""

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        api_url = config.get("api_url") or source_url
        user_agent = str(config.get("user_agent") or get_settings().crawler_user_agent)
        timeout = float(config.get("timeout", 30))
        attempts = max(1, int(config.get("retry_attempts", 2)))
        async with httpx.AsyncClient(headers={"User-Agent": user_agent}, timeout=timeout, follow_redirects=True) as client:
            for attempt in range(attempts):
                try:
                    response = await client.get(api_url)
                    response.raise_for_status()
                    data = response.json()
                    break
                except httpx.HTTPError:
                    if attempt == attempts - 1:
                        raise
                    await asyncio.sleep(0.5 * (attempt + 1))
        jobs = data if isinstance(data, list) else data.get(config.get("items_key", "jobs"), data.get("results", []))
        if not isinstance(jobs, list):
            raise ValueError("Public feed must contain a list under connector_config.items_key")
        result: list[RawJob] = []
        for j in jobs:
            description = j.get(config.get("description_key", "description"))
            result.append(RawJob(
                str(j.get(config.get("id_key", "id"))) if j.get(config.get("id_key", "id")) is not None else None,
                j.get(config.get("title_key", "title"), "Untitled"),
                j.get(config.get("url_key", "url")) or source_url,
                j.get(config.get("location_key", "location")),
                j.get(config.get("department_key", "department")),
                description,
                _official_listing_payload(j, description),
            ))
        return result


class UnsupportedConnector(Connector):
    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        raise NotImplementedError(
            "This ATS needs tenant-specific configuration. Add a company connector using its permitted public endpoint."
        )


class ShopifyCareersConnector(Connector):
    """Official Shopify careers board: listing `.data` + sitemap + job `.data`.

    Shopify embeds Ashby on www.shopify.com/careers but does not publish a
    public Ashby posting-api board. The careers React Router `.data` payload
    and careers sitemap are the official complete list. Job `.data` resources
    carry the official description; the HTML page is a marketing shell and
    must not be treated as the job body.
    """

    # 2026-11: /careers.data now returns the marketing page only. The job
    # cards live on the /careers/jobs route.
    listing_data_url = "https://www.shopify.com/careers/jobs.data"
    sitemap_url = "https://www.shopify.com/careers/sitemap.xml"
    careers_url = "https://www.shopify.com/careers"
    detail_concurrency = 3
    _undefined = object()

    @classmethod
    def _clean(cls, value: Any) -> Any:
        if value is None or value is cls._undefined:
            return None
        if isinstance(value, int) and value < 0:
            return None
        if isinstance(value, str):
            text = value.strip()
            return text or None
        return value

    @classmethod
    def _decode_turbo(cls, text: str) -> Any:
        raw = json.loads(text)
        if not isinstance(raw, list):
            return raw
        memo: dict[int, Any] = {}

        def resolve(index: Any) -> Any:
            if not isinstance(index, int):
                return index
            if index < 0:
                return None
            if index in memo:
                return memo[index]
            if index >= len(raw):
                return None
            memo[index] = cls._undefined
            value = hydrate(raw[index])
            memo[index] = value
            return value

        def hydrate(item: Any) -> Any:
            if item is None or isinstance(item, (str, bool, float)):
                return item
            if isinstance(item, int):
                return resolve(item) if item >= 0 else None
            if isinstance(item, list):
                return [resolve(value) if isinstance(value, int) else hydrate(value) for value in item]
            if not isinstance(item, dict):
                return item
            keys = list(item.keys())
            if keys and all(isinstance(key, str) and re.fullmatch(r"_\d+", key) for key in keys):
                out: dict[str, Any] = {}
                for key, value in item.items():
                    mapped_key = resolve(int(key[1:]))
                    if isinstance(mapped_key, str):
                        out[mapped_key] = resolve(value) if isinstance(value, int) else hydrate(value)
                return out
            return {
                str(key): resolve(value) if isinstance(value, int) else hydrate(value)
                for key, value in item.items()
            }

        return hydrate(raw[0]) if raw else {}

    @classmethod
    def _walk(cls, value: Any, visit, seen: set[int] | None = None) -> None:
        if value is None or isinstance(value, (str, int, float, bool)):
            return
        marker = id(value)
        seen = seen or set()
        if marker in seen:
            return
        seen.add(marker)
        visit(value)
        if isinstance(value, list):
            for item in value:
                cls._walk(item, visit, seen)
            return
        if isinstance(value, dict):
            for item in value.values():
                cls._walk(item, visit, seen)

    @classmethod
    def _listing_postings(cls, tree: Any) -> list[dict[str, Any]]:
        found: dict[str, dict[str, Any]] = {}

        def visit(value: Any) -> None:
            if not isinstance(value, dict):
                return
            posting_id = cls._clean(value.get("id"))
            title = cls._clean(value.get("title"))
            if not posting_id or not title:
                return
            if "locationName" not in value or "departmentName" not in value or "isListed" not in value:
                # Current listing cards (/careers/jobs.data) carry the same facts
                # under different names: href + location(s) + discipline. Map them
                # onto the legacy keys so the rest of this class works on both.
                if "href" not in value or ("location" not in value and "locations" not in value):
                    return
                location = cls._clean(value.get("location"))
                locations = value.get("locations")
                if not location and isinstance(locations, list) and locations:
                    location = cls._clean(locations[0])
                value = dict(value)
                value["locationName"] = location
                value["departmentName"] = cls._clean(
                    value.get("discipline") or value.get("department") or value.get("disciplineSlug"))
                value["isListed"] = True
                value.setdefault("status", "published")
            if value.get("isListed") is False:
                return
            status = str(cls._clean(value.get("status")) or "")
            if status and status.casefold() not in {"published", "open", "listed", ""}:
                return
            found[str(posting_id)] = value

        cls._walk(tree, visit)
        return list(found.values())

    @classmethod
    def _job_posting(cls, tree: Any) -> dict[str, Any] | None:
        route = None
        if isinstance(tree, dict):
            route = tree.get("($locale)/careers/$posting")
        data = route.get("data") if isinstance(route, dict) else None
        if isinstance(data, dict):
            posting = data.get("jobPosting")
            if isinstance(posting, dict) and cls._clean(posting.get("id")):
                posting = dict(posting)
                posting["_canonical_url"] = cls._clean(data.get("canonicalUrl") or data.get("url"))
                return posting
        found: list[dict[str, Any]] = []

        def visit(value: Any) -> None:
            if not isinstance(value, dict):
                return
            if value.get("descriptionHtml") or value.get("descriptionPlain"):
                if cls._clean(value.get("id")) and cls._clean(value.get("title")):
                    found.append(value)

        cls._walk(tree, visit)
        return found[0] if found else None

    @classmethod
    def _sitemap_urls(cls, xml_text: str) -> dict[str, str]:
        root = ET.fromstring(xml_text.encode("utf-8") if isinstance(xml_text, str) else xml_text)
        urls: dict[str, str] = {}
        for node in root.iter():
            if node.tag.rsplit("}", 1)[-1] != "loc" or not node.text:
                continue
            loc = node.text.strip()
            match = re.search(r"/careers/[^/]+_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/?$", loc, re.I)
            if match:
                urls[match.group(1).lower()] = loc
        return urls

    @classmethod
    def _headers(cls) -> dict[str, str]:
        return {
            "User-Agent": get_settings().crawler_user_agent,
            "Accept": "text/x-script, application/json, text/html, */*",
            "Referer": cls.careers_url,
        }

    @classmethod
    def _text(cls, value: Any) -> str | None:
        cleaned = cls._clean(value)
        if cleaned is None:
            return None
        text = unescape(str(cleaned)).strip()
        if "&lt;" in text[:400] or "&#60;" in text[:400]:
            text = unescape(text).strip()
        return text or None

    @classmethod
    def _workplace(cls, posting: dict[str, Any]) -> str | None:
        workplace = cls._text(posting.get("workplaceType") or posting.get("workplace_type"))
        if workplace:
            return workplace
        if posting.get("isRemote") is True:
            return "Remote"
        return None

    @classmethod
    def _salary(cls, posting: dict[str, Any]) -> str | None:
        compensation = posting.get("compensation")
        display = posting.get("shouldDisplayCompensationOnJobBoard")
        summary = posting.get("compensationTierSummary")
        if isinstance(compensation, dict):
            display = compensation.get("shouldDisplayCompensation")
            settings = compensation.get("displaySettings") or {}
            if isinstance(settings, dict) and display is None:
                display = settings.get("shouldShowOnJobBoard") or settings.get("shouldShowOnJobPostings")
            summary = compensation.get("compensationTierSummary") or summary
        if display is False:
            return None
        text = cls._text(summary)
        if not text or text in {"{}", "[]", "null"}:
            return None
        return text

    @classmethod
    def _deadline(cls, posting: dict[str, Any]) -> str | None:
        raw = cls._text(posting.get("applicationDeadline") or posting.get("application_deadline") or posting.get("valid_through"))
        if not raw:
            return None
        published = cls._text(posting.get("publishedDate") or posting.get("date_posted"))
        if published and raw[:10] < published[:10]:
            return None
        return raw

    @classmethod
    def _canonical_url(cls, posting: dict[str, Any], sitemap: dict[str, str], source_url: str) -> str:
        posting_id = str(cls._clean(posting.get("id")) or "").lower()
        for key in ("_canonical_url", "canonicalUrl", "url", "href"):
            value = cls._text(posting.get(key))
            if value and "/careers/" in value and posting_id and posting_id in value.lower():
                value = value.split("?")[0]
                # listing cards carry a root-relative href
                if value.startswith("/"):
                    value = f"https://www.shopify.com{value}"
                return value
        if posting_id and posting_id in sitemap:
            return sitemap[posting_id]
        title = cls._text(posting.get("title")) or "job"
        slug = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-") or "job"
        if posting_id:
            return f"{cls.careers_url}/{slug}_{posting_id}"
        return source_url

    @classmethod
    def _payload(cls, posting: dict[str, Any], *, description: str | None) -> dict[str, Any]:
        workplace = cls._workplace(posting)
        employment = cls._text(posting.get("employmentType") or posting.get("employment_type"))
        published = cls._text(posting.get("publishedDate") or posting.get("date_posted"))
        deadline = cls._deadline(posting)
        salary = cls._salary(posting)
        payload = _official_listing_payload({
            "id": cls._clean(posting.get("id")),
            "jobId": cls._clean(posting.get("jobId")),
            "status": cls._clean(posting.get("status")),
            "departmentName": cls._text(posting.get("departmentName")),
            "teamName": cls._text(posting.get("teamName")),
            "locationName": cls._text(posting.get("locationName")),
            "workplaceType": workplace,
            "employmentType": employment,
            "isListed": posting.get("isListed"),
            "isRemote": posting.get("isRemote"),
            "publishedDate": published,
            "applicationDeadline": deadline,
            "shouldDisplayCompensationOnJobBoard": posting.get("shouldDisplayCompensationOnJobBoard"),
        }, description)
        if workplace:
            payload["workplace_type"] = workplace
        if employment:
            payload["employment_type"] = employment
        if published:
            payload["date_posted"] = published
        if deadline:
            payload["application_deadline"] = deadline
            payload["valid_through"] = deadline
        if salary:
            payload["salary_range"] = salary
            payload["compensation"] = salary
        payload["structured_field_sources"] = {
            key: "official_payload"
            for key, present in {
                "workplace_type": workplace,
                "employment_type": employment,
                "date_posted": published,
                "application_deadline": deadline,
                "valid_through": deadline,
                "salary_range": salary,
                "location": cls._text(posting.get("locationName")),
                "description": description,
            }.items()
            if present
        }
        return payload

    @classmethod
    def raw_job(cls, posting: dict[str, Any], source_url: str, sitemap: dict[str, str],
                description: str | None = None) -> RawJob:
        posting_id = str(cls._clean(posting.get("id")) or "")
        url = cls._canonical_url(posting, sitemap, source_url)
        body = cls._text(description or posting.get("descriptionPlain") or posting.get("descriptionHtml"))
        payload = cls._payload(posting, description=body)
        payload["shopify_posting_id"] = posting_id
        payload["shopify_job_id"] = cls._clean(posting.get("jobId"))
        return RawJob(
            posting_id or None,
            cls._text(posting.get("title")) or "Untitled",
            url,
            cls._text(posting.get("locationName")),
            cls._text(posting.get("teamName") or posting.get("departmentName")),
            body,
            payload,
        )

    @classmethod
    async def _get_text(cls, client: httpx.AsyncClient, url: str) -> str:
        response = await client.get(url)
        response.raise_for_status()
        return response.text

    @classmethod
    async def fetch_detail(cls, client: httpx.AsyncClient, raw: RawJob, config: dict[str, Any]) -> RawJob:
        url = (raw.url or cls.careers_url).split("?")[0].rstrip("/")
        endpoint = str(config.get("detail_data_url") or f"{url}.data")
        if endpoint.rstrip("/").endswith("/careers.data"):
            raise ValueError("Shopify detail requires a canonical job URL, not the listing `.data`")
        tree = cls._decode_turbo(await cls._get_text(client, endpoint))
        posting = cls._job_posting(tree)
        if not isinstance(posting, dict):
            raise ValueError("Shopify job `.data` did not contain an official posting")
        description = cls._text(posting.get("descriptionPlain") or posting.get("descriptionHtml"))
        if description and len(description) < 300:
            description = cls._text(posting.get("descriptionHtml")) or description
        detailed = cls.raw_job(posting, raw.url, {}, description)
        payload = {**raw.payload, **detailed.payload}
        payload["detail_status"] = "fetched_json"
        payload["metadata_quality"] = "official_careers_detail"
        payload.pop("detail_status_reason", None)
        return RawJob(
            detailed.external_job_id or raw.external_job_id,
            detailed.title or raw.title,
            detailed.url or raw.url,
            detailed.location or raw.location,
            detailed.department or raw.department,
            detailed.description or raw.description,
            payload,
        )

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        listing_url = str(config.get("listing_data_url") or self.listing_data_url)
        sitemap_url = str(config.get("sitemap_url") or self.sitemap_url)
        timeout = float(config.get("timeout", 45))
        headers = self._headers()
        configured = config.get("headers")
        if isinstance(configured, dict):
            headers.update({str(key): str(value) for key, value in configured.items()})
        async with httpx.AsyncClient(headers=headers, timeout=timeout, follow_redirects=True) as client:
            listing_text = await self._get_text(client, listing_url)
            listing_tree = self._decode_turbo(listing_text)
            postings = self._listing_postings(listing_tree)
            sitemap: dict[str, str] = {}
            try:
                sitemap = self._sitemap_urls(await self._get_text(client, sitemap_url))
            except Exception:
                sitemap = {}
            if not postings:
                raise ValueError("Shopify careers listing `.data` returned no official postings")
            listing_ids = {str(self._clean(item.get("id")) or "").lower() for item in postings}
            listing_ids.discard("")
            sitemap_ids = set(sitemap)
            coverage_complete = bool(listing_ids) and (not sitemap_ids or listing_ids == sitemap_ids)
            jobs_by_id: dict[str, RawJob] = {}
            semaphore = asyncio.Semaphore(max(1, min(int(config.get("detail_concurrency", self.detail_concurrency)), 4)))

            async def hydrate(posting: dict[str, Any]) -> RawJob:
                raw = self.raw_job(posting, source_url, sitemap)
                async with semaphore:
                    try:
                        return await self.fetch_detail(client, raw, config)
                    except Exception as exc:
                        payload = dict(raw.payload)
                        payload["detail_status"] = "not_fetched"
                        payload["detail_status_reason"] = f"{type(exc).__name__}: {exc}"[:300]
                        return RawJob(raw.external_job_id, raw.title, raw.url, raw.location, raw.department, raw.description, payload)

            hydrated = await asyncio.gather(*(hydrate(posting) for posting in postings))
            for raw in hydrated:
                if raw.external_job_id:
                    jobs_by_id.setdefault(raw.external_job_id, raw)
            jobs = list(jobs_by_id.values())
            for job in jobs:
                job.payload.setdefault("source_reported_count", len(listing_ids))
                job.payload.setdefault("source_expected_count", len(jobs))
                job.payload.setdefault("source_complete", coverage_complete)
                job.payload.setdefault("source_count_basis", "complete_official_list")
                job.payload.setdefault("source_sitemap_count", len(sitemap_ids) or None)
                if sitemap_ids and listing_ids != sitemap_ids:
                    job.payload["source_coverage_note"] = (
                        f"listing_ids={len(listing_ids)} sitemap_ids={len(sitemap_ids)} "
                        f"only_listing={len(listing_ids - sitemap_ids)} only_sitemap={len(sitemap_ids - listing_ids)}"
                    )
            return jobs


class JibeConnector(Connector):
    """Fetch public jobs from Jibe career sites (`/api/jobs`).

    The listing payload already includes the official description, location
    labels, employment type and posted date. Workplace and application
    deadlines stay empty unless the JSON has an explicit field.
    """

    default_page_size = 50
    default_max_pages = 200

    @staticmethod
    def _job_data(row: Any) -> dict[str, Any] | None:
        if not isinstance(row, dict):
            return None
        data = row.get("data") if isinstance(row.get("data"), dict) else row
        return data if isinstance(data, dict) else None

    @staticmethod
    def _location(job: dict[str, Any]) -> str | None:
        parts: list[str] = []
        for key in ("city", "state", "country"):
            value = job.get(key)
            if isinstance(value, str) and value.strip():
                parts.append(value.strip())
        if parts:
            return ", ".join(dict.fromkeys(parts))
        for key in ("full_location", "short_location"):
            value = job.get(key)
            if isinstance(value, str) and value.strip():
                return value.strip()
        return None

    @staticmethod
    def _department(job: dict[str, Any]) -> str | None:
        names: list[str] = []
        categories = job.get("categories") or job.get("category") or []
        if isinstance(categories, list):
            for item in categories:
                if isinstance(item, dict) and item.get("name"):
                    names.append(str(item["name"]).strip())
                elif isinstance(item, str) and item.strip():
                    names.append(item.strip())
        elif isinstance(categories, str) and categories.strip():
            names.append(categories.strip())
        department = job.get("department")
        if isinstance(department, str) and department.strip():
            names.append(department.strip())
        return "; ".join(dict.fromkeys(item for item in names if item)) or None

    @classmethod
    def _raw_job(cls, job: dict[str, Any], source_url: str, config: dict[str, Any], total: int | None) -> RawJob:
        req_id = str(job.get("req_id") or job.get("slug") or "").strip() or None
        title = str(job.get("title") or "Untitled").strip()
        template = config.get("detail_url_template")
        if template and req_id:
            url = str(template).format(req_id=req_id, slug=req_id, job_id=req_id)
        else:
            api_host = str(config.get("api_host") or "").strip()
            host = api_host.split("://", 1)[-1].split("/", 1)[0] if api_host else urlparse(source_url).hostname
            url = f"https://{host}/careers-home/jobs/{req_id}" if host and req_id else source_url
        description = job.get("description")
        payload = dict(job)
        # ``location_type`` is a geocode flag such as LAT_LNG, not workplace.
        if "location_type" in payload:
            payload["jibe_location_type"] = payload.pop("location_type")
        for key in ("salary_value", "salary_min_value", "salary_max_value"):
            try:
                if float(payload.get(key) or 0) <= 0:
                    payload.pop(key, None)
            except (TypeError, ValueError):
                payload.pop(key, None)
        payload = _official_listing_payload(payload, description)
        posted = job.get("posted_date") or job.get("create_date")
        if posted not in (None, "") and payload.get("date_posted") in (None, ""):
            payload["date_posted"] = posted
        employment = job.get("employment_type")
        if employment not in (None, "") and payload.get("employment_type") in (None, ""):
            payload["employment_type"] = employment
        salary_parts: list[str] = []
        for key in ("tags2", "tags3"):
            values = job.get(key)
            items = values if isinstance(values, list) else [values]
            for item in items:
                text = str(item or "").strip()
                if text and re.search(r"[$£€¥]|USD|CAD|GBP|AUD|SGD|HKD|CNY", text, re.IGNORECASE):
                    salary_parts.append(text)
        if salary_parts and payload.get("salary_range") in (None, "", []):
            payload["salary_range"] = " - ".join(dict.fromkeys(salary_parts))
        payload.update({
            "jibe_req_id": req_id,
            "source_provider_total": total,
        })
        return RawJob(
            req_id,
            title,
            url,
            cls._location(job),
            cls._department(job),
            str(description) if description not in (None, "") else None,
            payload,
        )

    @classmethod
    async def fetch_detail(cls, client: httpx.AsyncClient, raw: RawJob, config: dict[str, Any]) -> RawJob:
        detail_url = raw.url
        if not detail_url:
            raise ValueError("Jibe listing has no public job URL")
        response = await client.get(detail_url)
        response.raise_for_status()
        parser = _JsonLdParser()
        parser.feed(response.text)
        posting: dict[str, Any] | None = None
        for document in parser.documents:
            candidates = document if isinstance(document, list) else [document]
            for item in candidates:
                if isinstance(item, dict) and item.get("@type") in ("JobPosting", ["JobPosting"]):
                    posting = item
                    break
            if posting:
                break
        if posting is None:
            raise ValueError("Jibe detail page did not contain JobPosting JSON-LD")
        payload = dict(raw.payload or {})
        payload["detail_status"] = "fetched_json"
        payload["detail_url"] = detail_url
        payload["detail_payload"] = posting
        description = posting.get("description") or raw.description
        location = raw.location
        address = posting.get("jobLocation") if isinstance(posting.get("jobLocation"), dict) else {}
        address = address.get("address", address) if isinstance(address, dict) else {}
        if isinstance(address, dict):
            parts = [str(address.get(key)).strip() for key in ("addressLocality", "addressRegion", "addressCountry") if address.get(key)]
            if parts:
                location = ", ".join(dict.fromkeys(parts))
        return RawJob(raw.external_job_id, str(posting.get("title") or raw.title), raw.url,
                      location, raw.department, str(description) if description not in (None, "") else None, payload)

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        page_size = max(1, min(int(config.get("page_size", self.default_page_size)), 100))
        max_pages = max(1, min(int(config.get("max_pages", self.default_max_pages)), 1000))
        api_url = str(config.get("api_url") or urljoin(source_url, "/api/jobs"))
        headers = {
            "User-Agent": str(config.get("user_agent") or "Mozilla/5.0 (compatible; GlobalJobsPlatform/1.0)"),
            "Accept": "application/json,text/html;q=0.9,*/*;q=0.8",
        }
        raw_rows: list[dict[str, Any]] = []
        seen_ids: set[str] = set()
        reported_total: int | None = None
        empty_streak = 0
        async with httpx.AsyncClient(headers=headers, timeout=float(config.get("timeout", 45)), follow_redirects=True) as client:
            for page in range(1, max_pages + 1):
                response = await client.get(api_url, params={"limit": page_size, "page": page})
                response.raise_for_status()
                envelope = response.json()
                if not isinstance(envelope, dict):
                    raise ValueError("Jibe listing response was not an object")
                rows = envelope.get("jobs")
                if not isinstance(rows, list):
                    raise ValueError("Jibe listing response did not contain jobs")
                if reported_total is None:
                    for key in ("totalCount", "count"):
                        try:
                            if envelope.get(key) is not None:
                                reported_total = int(envelope.get(key))
                                break
                        except (TypeError, ValueError):
                            continue
                added = 0
                for row in rows:
                    job = self._job_data(row)
                    if not job:
                        continue
                    key = str(job.get("req_id") or job.get("slug") or "").strip()
                    if not key or key in seen_ids:
                        continue
                    seen_ids.add(key)
                    raw_rows.append(job)
                    added += 1
                if not rows:
                    empty_streak += 1
                    if empty_streak >= 2:
                        break
                    continue
                empty_streak = 0 if added else empty_streak + 1
                if reported_total is not None and len(seen_ids) >= reported_total:
                    break
                if empty_streak >= 2:
                    break
        jobs_by_id: dict[str, RawJob] = {}
        invalid = 0
        for row in raw_rows:
            job = self._raw_job(row, source_url, config, reported_total)
            if not job.external_job_id:
                invalid += 1
                continue
            jobs_by_id.setdefault(job.external_job_id, job)
        jobs = list(jobs_by_id.values())
        if not jobs:
            raise ValueError("Jibe returned an empty job snapshot")
        duplicate = max(len(raw_rows) - len(jobs) - invalid, 0)
        complete = reported_total is None or len(jobs) >= reported_total
        for job in jobs:
            job.payload.update({
                "source_reported_count": len(jobs),
                "source_expected_count": reported_total or len(jobs),
                "source_complete": complete,
                "source_invalid_count": invalid,
                "source_duplicate_count": duplicate,
                "source_missing_count": max((reported_total or len(jobs)) - len(jobs), 0),
            })
        return jobs



class IBMCareersConnector(Connector):
    """Fetch IBM's official public Falcon search API used by ibm.com/careers/search.

    Avature/careers.ibm.com listing HTML is AWS WAF blocked (HTTP 202). The
    careers search widget calls www-api.ibm.com with appid=careers and
    scope=careers2; that JSON is the complete official list and already
    includes title, location, career area, work arrangement and description.
    Apply URLs still point at careers.ibm.com JobDetail pages. Do not treat
    expiredate as an application deadline; IBM publishes a +4 year placeholder.
    """

    search_endpoint = "https://www-api.ibm.com/search/api/v1-1/ibmcom/appid/careers/responseFormat/json"
    default_page_size = 1000
    default_max_results = 10_000

    @staticmethod
    def _docattributes(job: dict[str, Any]) -> dict[str, Any]:
        out: dict[str, Any] = {}
        raw = job.get("docattributes")
        if not isinstance(raw, list):
            return out
        for item in raw:
            if not isinstance(item, dict) or not item:
                continue
            key, value = next(iter(item.items()))
            if value in (None, "", [], {}):
                continue
            out[str(key)] = value
        return out

    @staticmethod
    def _job_id(job: dict[str, Any], attrs: dict[str, Any], url: str) -> str | None:
        for value in (attrs.get("field_text_01"),):
            text = str(value or "").strip()
            if text.isdigit():
                return text
        match = re.search(r"(?:jobId=|JobDetail/)(\d+)", url, re.IGNORECASE)
        if match:
            return match.group(1)
        return None

    @classmethod
    def raw_job(cls, source_url: str, job: dict[str, Any]) -> RawJob:
        attrs = cls._docattributes(job)
        url = str(job.get("url") or attrs.get("url") or source_url)
        external_id = cls._job_id(job, attrs, url)
        title = str(job.get("title") or attrs.get("title") or "Untitled")
        location = str(attrs.get("field_keyword_19") or "").strip() or None
        department = str(attrs.get("field_keyword_08") or "").strip() or None
        description = job.get("description") or attrs.get("description")
        description = str(description).strip() if description not in (None, "") else None
        posted = attrs.get("dcdate") or attrs.get("effectivedate")
        payload = _official_listing_payload(
            {
                "ibm_job_id": external_id,
                "ibm_search_doc_id": job.get("id"),
                "ibm_country": attrs.get("country"),
                "ibm_location": location,
                "ibm_career_area": department,
                "ibm_work_arrangement": attrs.get("field_keyword_17") or None,
                "ibm_experience_level": attrs.get("field_keyword_18") or None,
                "ibm_legal_entity": attrs.get("field_keyword_20") or None,
                "PostedDate": posted,
                "workplaceType": attrs.get("field_keyword_17") or None,
                "title": title,
                "url": url,
                "country": attrs.get("country"),
            },
            description,
        )
        return RawJob(external_id, title, url, location, department, description, payload)

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        api_url = str(config.get("api_url") or self.search_endpoint)
        page_size = max(1, min(int(config.get("page_size", self.default_page_size)), 1000))
        max_results = max(page_size, int(config.get("max_results", self.default_max_results)))
        retries = max(1, int(config.get("retry_attempts", 3)))
        timeout = float(config.get("timeout", 45))
        delay = float(config.get("request_delay", 0.15))
        app_id = str(config.get("appid") or "careers")
        scope = str(config.get("scope") or "careers2")
        query = str(config.get("query") or "")
        headers = {
            "User-Agent": str(config.get("user_agent") or get_settings().crawler_user_agent),
            "Accept": "application/json",
            "Referer": "https://www.ibm.com/careers/search",
            "Accept-Language": "en-US,en;q=0.9",
        }
        raw_jobs: list[dict[str, Any]] = []
        reported_total: int | None = None
        boundary_complete = False
        offset = 0
        async with httpx.AsyncClient(headers=headers, timeout=timeout, follow_redirects=True) as client:
            while len(raw_jobs) < max_results:
                params = {
                    "scope": scope,
                    "rmdt": "ALL",
                    "appid": app_id,
                    "fr": offset,
                    "nr": page_size,
                    "page": 1,
                    "query": query,
                }
                body = None
                for attempt in range(retries):
                    try:
                        response = await client.get(api_url, params=params)
                        response.raise_for_status()
                        body = response.json()
                        break
                    except (httpx.HTTPError, ValueError):
                        if attempt == retries - 1:
                            raise
                        await asyncio.sleep(0.5 * (attempt + 1))
                if not isinstance(body, dict):
                    raise ValueError("IBM careers search response was not an object")
                resultset = body.get("resultset") if isinstance(body.get("resultset"), dict) else body
                searchresults = resultset.get("searchresults") if isinstance(resultset, dict) else None
                if not isinstance(searchresults, dict):
                    raise ValueError("IBM careers search response did not contain searchresults")
                if reported_total is None:
                    try:
                        reported_total = int(searchresults.get("totalresults")) if searchresults.get("totalresults") is not None else None
                    except (TypeError, ValueError):
                        reported_total = None
                page = searchresults.get("searchresultlist")
                if not isinstance(page, list):
                    raise ValueError("IBM careers search result list was missing")
                if not page:
                    boundary_complete = reported_total in (None, offset)
                    break
                raw_jobs.extend(item for item in page if isinstance(item, dict))
                offset += len(page)
                if reported_total is not None and offset >= reported_total:
                    boundary_complete = True
                    break
                if len(page) < page_size:
                    boundary_complete = reported_total is None or offset >= reported_total
                    break
                if delay > 0:
                    await asyncio.sleep(delay)

        jobs_by_id: dict[str, RawJob] = {}
        invalid = 0
        for item in raw_jobs:
            job = self.raw_job(source_url, item)
            if not job.external_job_id or not job.url or job.url == source_url:
                invalid += 1
                continue
            jobs_by_id.setdefault(job.external_job_id, job)
        jobs = list(jobs_by_id.values())
        if not jobs:
            raise ValueError("IBM careers search returned an empty job snapshot")
        duplicate = max(len(raw_jobs) - len(jobs) - invalid, 0)
        provider_cap = bool(reported_total is not None and reported_total > max_results and len(raw_jobs) >= max_results)
        # Publisher total counts listing rows. Adjacent-page overlap can repeat
        # a jobId while the Falcon result window shifts; unique + duplicate
        # still has to cover the reported row count before we mark complete.
        complete = bool(
            reported_total is not None
            and boundary_complete
            and not provider_cap
            and (len(jobs) + duplicate) >= reported_total
        )
        for job in jobs:
            job.payload.setdefault("source_reported_count", reported_total)
            job.payload.setdefault("source_expected_count", len(jobs))
            job.payload.setdefault("source_complete", complete)
            job.payload.setdefault("source_invalid_count", invalid)
            job.payload.setdefault("source_duplicate_count", duplicate)
            job.payload.setdefault("source_missing_count", max((reported_total or len(raw_jobs)) - len(raw_jobs), 0))
            job.payload.setdefault("source_count_basis", "publisher_reported")
            if provider_cap:
                job.payload.setdefault(
                    "source_coverage_note",
                    "IBM public search was limited by connector max_results before the reported total.",
                )
        return jobs


class TeamtailorConnector(Connector):
    """X2-3 (E5): Public Teamtailor JSON Feed 1.1 adapter with embedded schema.org JobPosting."""

    default_max_pages = 20

    _EMPLOYMENT_MAP = {
        "FULL_TIME": "Full-time",
        "PART_TIME": "Part-time",
        "CONTRACTOR": "Contract",
        "TEMPORARY": "Temporary",
        "INTERN": "Internship",
        "VOLUNTEER": "Volunteer",
        "PER_DIEM": "Per Diem",
        "OTHER": None,
    }

    _ISO2_COUNTRY_NAMES = {
        "AT": "Austria", "AU": "Australia", "BE": "Belgium", "BG": "Bulgaria",
        "CA": "Canada", "CH": "Switzerland", "CY": "Cyprus", "CZ": "Czechia",
        "DE": "Germany", "DK": "Denmark", "EE": "Estonia", "ES": "Spain",
        "FI": "Finland", "FR": "France", "GB": "United Kingdom", "GR": "Greece",
        "HK": "Hong Kong", "HR": "Croatia", "HU": "Hungary", "IE": "Ireland",
        "IS": "Iceland", "IT": "Italy", "JP": "Japan", "KR": "South Korea",
        "LT": "Lithuania", "LU": "Luxembourg", "LV": "Latvia", "ME": "Montenegro",
        "MT": "Malta", "NL": "Netherlands", "NO": "Norway", "NZ": "New Zealand",
        "PL": "Poland", "PT": "Portugal", "RO": "Romania", "SE": "Sweden",
        "SG": "Singapore", "SI": "Slovenia", "SK": "Slovakia", "TW": "Taiwan",
        "UK": "United Kingdom", "US": "United States",
    }

    @classmethod
    def _extract_primary_country(cls, job_location: Any) -> str | None:
        if not job_location:
            return None
        entries = job_location if isinstance(job_location, list) else [job_location]
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            addr = entry.get("address") if isinstance(entry.get("address"), dict) else entry
            if not isinstance(addr, dict):
                continue
            val = addr.get("addressCountry")
            if isinstance(val, dict):
                val = val.get("name") or val.get("value")
            clean = str(val or "").strip()
            if not clean:
                continue
            upper = clean.upper()
            if upper in cls._ISO2_COUNTRY_NAMES:
                return cls._ISO2_COUNTRY_NAMES[upper]
            return clean
        return None

    @staticmethod
    def _parse_locations(job_location: Any) -> tuple[str | None, list[str]]:
        if not job_location:
            return None, []
        entries = job_location if isinstance(job_location, list) else [job_location]
        formatted: list[str] = []
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            addr = entry.get("address") if isinstance(entry.get("address"), dict) else entry
            if not isinstance(addr, dict):
                continue
            parts: list[str] = []
            for key in ("addressLocality", "addressRegion", "addressCountry"):
                val = addr.get(key)
                if isinstance(val, dict):
                    val = val.get("name") or val.get("value")
                raw_text = unescape(str(val or ""))
                clean_text = re.sub(r"</?[a-zA-Z][^>]{0,120}>", " ", raw_text)
                clean_text = re.sub(r"\s+", " ", clean_text).strip(" ,;|")
                if clean_text and clean_text.casefold() not in {p.casefold() for p in parts}:
                    parts.append(clean_text)
            if parts:
                formatted.append(", ".join(parts))
        unique = list(dict.fromkeys(formatted))
        if not unique:
            return None, []
        return unique[0], unique[1:]

    @classmethod
    def _normalize_employment(cls, raw: Any) -> str | None:
        if isinstance(raw, list):
            raw = next((item for item in raw if str(item or "").strip()), None)
        text = str(raw or "").strip()
        if not text:
            return None
        upper = re.sub(r"[\s-]+", "_", text.upper())
        if upper in cls._EMPLOYMENT_MAP:
            return cls._EMPLOYMENT_MAP[upper]
        return text

    @classmethod
    def _build_raw_job(cls, slug: str, source_url: str, item: dict[str, Any]) -> RawJob | None:
        jp = item.get("_jobposting") if isinstance(item.get("_jobposting"), dict) else {}
        ident = jp.get("identifier") if isinstance(jp.get("identifier"), dict) else {}
        ext_id = str(ident.get("value") or item.get("id") or "").strip()
        if not ext_id:
            return None
        title = str(item.get("title") or jp.get("title") or "").strip()
        if not title:
            return None
        url = str(item.get("url") or source_url).strip()
        description = _decode_official_html_text(jp.get("description") or item.get("content_html"))
        primary_loc, extra_locs = cls._parse_locations(jp.get("jobLocation"))
        primary_country = cls._extract_primary_country(jp.get("jobLocation"))
        dept = None
        for cand in (jp.get("occupationalCategory"), item.get("department")):
            if isinstance(cand, str) and cand.strip():
                dept = cand.strip()
                break
        payload = _official_listing_payload(
            {
                "teamtailor_slug": slug,
                "teamtailor_id": item.get("id"),
                "title": title,
                "url": url,
                "direct_apply": jp.get("directApply"),
            },
            description,
        )
        sources = dict(payload.get("structured_field_sources") or {})
        posted = _normalize_iso_date(jp.get("datePosted") or item.get("date_published"))
        if posted:
            payload["date_posted"] = posted
            sources["date_posted"] = "official_payload"
        valid_through = _normalize_iso_date(jp.get("validThrough"))
        if valid_through:
            payload["valid_through"] = valid_through
            sources["valid_through"] = "official_payload"
        emp = cls._normalize_employment(jp.get("employmentType"))
        if emp:
            payload["employment_type"] = emp
            sources["employment_type"] = "official_payload"
        loc_type = str(jp.get("jobLocationType") or "").strip().upper()
        if loc_type == "TELECOMMUTE":
            payload["workplace_type"] = "Remote"
            sources["workplace_type"] = "official_payload"
        salary = _format_jsonld_salary(jp.get("baseSalary"))
        if salary:
            payload["salary_range"] = salary
            sources["salary_range"] = "official_payload"
        if primary_loc:
            sources["location"] = "official_payload"
        if primary_country:
            payload["official_country"] = primary_country
            sources["country"] = "official_payload"
        if extra_locs:
            payload["additional_locations"] = extra_locs
            sources["additional_locations"] = "official_payload"
        if dept:
            sources["department"] = "official_payload"
        if description:
            sources["description"] = "official_description"
        payload["structured_field_sources"] = sources
        return RawJob(ext_id, title, url, primary_loc, dept, description, payload)

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        slug = str(config.get("slug") or config.get("board_token") or "").strip()
        if not slug:
            host = (urlparse(source_url or "").hostname or "").lower()
            if host.endswith(".teamtailor.com"):
                slug = host[: -len(".teamtailor.com")]
        if not slug:
            raise ValueError("Teamtailor requires slug")
        max_pages = max(1, min(int(config.get("max_pages", self.default_max_pages)), 50))
        next_url: str | None = str(config.get("api_url") or f"https://{slug}.teamtailor.com/jobs.json")
        seen_urls: set[str] = set()
        jobs_by_id: dict[str, RawJob] = {}
        invalid = 0
        raw_count = 0
        page_idx = 0
        while next_url and next_url not in seen_urls and page_idx < max_pages:
            seen_urls.add(next_url)
            if page_idx == 0:
                data = await self.get_json(next_url)
            else:
                # Subsequent pages must not send page-1 ETag or overwrite page-1 ETag.
                prev_state = _CONDITIONAL.get()
                page_timeout = float(prev_state.get("timeout") or 30) if prev_state else 30.0
                token = set_conditional_get({"timeout": page_timeout})
                try:
                    data = await self.get_json(next_url)
                finally:
                    reset_conditional_get(token)
            page_idx += 1
            if not isinstance(data, dict) or not isinstance(data.get("items"), list):
                raise ValueError(f"Teamtailor board {slug} did not return a JSON Feed items list")
            items = data["items"]
            for item in items:
                if not isinstance(item, dict):
                    invalid += 1
                    continue
                raw_count += 1
                raw = self._build_raw_job(slug, source_url, item)
                if not raw or not raw.external_job_id:
                    invalid += 1
                    continue
                jobs_by_id.setdefault(raw.external_job_id, raw)
            cand_next = data.get("next_url")
            next_url = str(cand_next).strip() if isinstance(cand_next, str) and cand_next.strip() else None
            if not items:
                break

        jobs = list(jobs_by_id.values())
        if not jobs:
            if raw_count == 0 and invalid == 0:
                return []
            raise ValueError(f"Teamtailor board {slug} returned an empty job snapshot")
        official_count = len(jobs)
        duplicate = max(raw_count - official_count - invalid, 0)
        for job in jobs:
            job.payload.setdefault("source_reported_count", official_count)
            job.payload.setdefault("source_expected_count", official_count)
            job.payload.setdefault("source_complete", next_url is None)
            job.payload.setdefault("source_invalid_count", invalid)
            job.payload.setdefault("source_duplicate_count", duplicate)
            job.payload.setdefault("source_missing_count", 0)
            job.payload.setdefault("source_count_basis", "complete_official_list")
        return jobs


class RecruiteeConnector(Connector):
    """X2-3 (E5): Public Recruitee /api/offers/ adapter with rich native structured fields."""

    _EMPLOYMENT_MAP = {
        "fulltime_permanent": "Full-time",
        "fulltime_fixed_term": "Full-time",
        "fulltime": "Full-time",
        "parttime_permanent": "Part-time",
        "parttime_fixed_term": "Part-time",
        "parttime": "Part-time",
        "working_student": "Part-time",
        "internship": "Internship",
        "traineeship": "Internship",
        "apprenticeship": "Apprenticeship",
        "freelance_permanent": "Contract",
        "freelance_temporary": "Contract",
        "freelance": "Contract",
        "contract": "Contract",
        "temporary": "Temporary",
        "volunteer": "Volunteer",
    }

    _EXPERIENCE_MAP = {
        "student": "Entry-level",
        "entry_level": "Entry-level",
        "mid_level": "Mid-level",
        "mid_senior_level": "Mid-Senior",
        "senior_level": "Senior",
        "executive": "Executive",
    }

    @staticmethod
    def _format_salary(salary: Any) -> str | None:
        if not isinstance(salary, dict):
            return None
        currency = str(salary.get("currency") or "").strip().upper()
        if not currency:
            return None

        def _num(x: Any) -> str | None:
            if x in (None, ""):
                return None
            try:
                f = float(str(x).replace(",", "").strip())
                if not math.isfinite(f) or f <= 0:
                    return None
                return f"{int(round(f)):,}" if abs(f - round(f)) < 1e-6 else f"{f:,.2f}"
            except (TypeError, ValueError):
                return None

        lo = _num(salary.get("min"))
        hi = _num(salary.get("max"))
        amount = f"{lo} - {hi}" if (lo and hi) else (lo or hi)
        if not amount:
            return None
        period = str(salary.get("period") or "").strip().lower()
        return f"{currency} {amount}" + (f" / {period}" if period else "")

    @staticmethod
    def _workplace(offer: dict[str, Any]) -> str | None:
        remote = offer.get("remote") is True
        hybrid = offer.get("hybrid") is True
        on_site = offer.get("on_site") is True
        if hybrid or (remote and on_site):
            return "Hybrid"
        if remote:
            return "Remote"
        if on_site:
            return "On-site"
        return None

    @staticmethod
    def _locations(offer: dict[str, Any]) -> tuple[str | None, list[str]]:
        parts: list[str] = []
        for key in ("city", "state_name", "country"):
            val = str(offer.get(key) or "").strip(" ,;|")
            if val and val.casefold() not in {p.casefold() for p in parts}:
                parts.append(val)
        primary = ", ".join(parts) if parts else (str(offer.get("location") or "").strip() or None)
        extra: list[str] = []
        raw_locs = offer.get("locations")
        if isinstance(raw_locs, list):
            for loc in raw_locs:
                if not isinstance(loc, dict):
                    continue
                lp: list[str] = []
                for key in ("city", "state_name", "country"):
                    val = str(loc.get(key) or "").strip(" ,;|")
                    if val and val.casefold() not in {p.casefold() for p in lp}:
                        lp.append(val)
                label = ", ".join(lp) if lp else str(loc.get("name") or "").strip()
                if label and (not primary or label.casefold() != primary.casefold()):
                    extra.append(label)
        return primary, list(dict.fromkeys(extra))

    @classmethod
    def _build_raw_job(cls, slug: str, source_url: str, offer: dict[str, Any]) -> RawJob | None:
        status = str(offer.get("status") or "published").strip().lower()
        if status and status != "published":
            return None
        ext_id = str(offer.get("id") or "").strip()
        title = str(offer.get("title") or "").strip()
        if not ext_id or not title:
            return None
        url = str(offer.get("careers_url") or source_url).strip()
        desc_part = _decode_official_html_text(offer.get("description"))
        req_part = _decode_official_html_text(offer.get("requirements"))
        parts: list[str] = []
        if desc_part:
            parts.append(desc_part)
        if req_part and (not desc_part or req_part not in desc_part):
            parts.append(f"Requirements\n{req_part}")
        description = "\n\n".join(parts) or None
        primary_loc, extra_locs = cls._locations(offer)
        dept = str(offer.get("department") or "").strip() or None
        payload = _official_listing_payload(
            {
                "recruitee_slug": slug,
                "recruitee_id": offer.get("id"),
                "title": title,
                "url": url,
                "apply_url": str(offer.get("careers_apply_url") or "").strip() or None,
                "city": str(offer.get("city") or "").strip() or None,
                "country": str(offer.get("country") or "").strip() or None,
                "country_code": str(offer.get("country_code") or "").strip().upper() or None,
                "category_code": offer.get("category_code"),
                "education_code": offer.get("education_code"),
            },
            description,
        )
        sources = dict(payload.get("structured_field_sources") or {})
        posted = _normalize_iso_date(offer.get("published_at") or offer.get("created_at"))
        if posted:
            payload["date_posted"] = posted
            sources["date_posted"] = "official_payload"
        valid_through = _normalize_iso_date(offer.get("close_at"))
        if valid_through:
            payload["valid_through"] = valid_through
            sources["valid_through"] = "official_payload"
        workplace = cls._workplace(offer)
        if workplace:
            payload["workplace_type"] = workplace
            sources["workplace_type"] = "official_payload"
        emp_code = str(offer.get("employment_type_code") or "").strip().lower()
        emp = cls._EMPLOYMENT_MAP.get(emp_code)
        if emp:
            payload["employment_type"] = emp
            sources["employment_type"] = "official_payload"
        exp_code = str(offer.get("experience_code") or "").strip().lower()
        exp = cls._EXPERIENCE_MAP.get(exp_code)
        if exp:
            payload["experience_level"] = exp
            sources["experience_level"] = "official_payload"
        salary = cls._format_salary(offer.get("salary"))
        if salary:
            payload["salary_range"] = salary
            sources["salary_range"] = "official_payload"
        if primary_loc:
            sources["location"] = "official_payload"
        if extra_locs:
            payload["additional_locations"] = extra_locs
            sources["additional_locations"] = "official_payload"
        if dept:
            sources["department"] = "official_payload"
        if description:
            sources["description"] = "official_description"
        payload["structured_field_sources"] = sources
        return RawJob(ext_id, title, url, primary_loc, dept, description, payload)

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        slug = str(config.get("slug") or config.get("board_token") or "").strip()
        if not slug:
            host = (urlparse(source_url or "").hostname or "").lower()
            if host.endswith(".recruitee.com"):
                slug = host[: -len(".recruitee.com")]
        if not slug:
            raise ValueError("Recruitee requires slug")
        api_url = str(config.get("api_url") or f"https://{slug}.recruitee.com/api/offers/")
        data = await self.get_json(api_url)
        offers = data.get("offers") if isinstance(data, dict) else None
        if not isinstance(offers, list):
            raise ValueError(f"Recruitee board {slug} did not return an offers list")
        jobs_by_id: dict[str, RawJob] = {}
        invalid = 0
        raw_count = 0
        for offer in offers:
            if not isinstance(offer, dict):
                invalid += 1
                continue
            status = str(offer.get("status") or "published").strip().lower()
            if status and status != "published":
                continue
            raw_count += 1
            raw = self._build_raw_job(slug, source_url, offer)
            if not raw or not raw.external_job_id:
                invalid += 1
                continue
            jobs_by_id.setdefault(raw.external_job_id, raw)
        jobs = list(jobs_by_id.values())
        if not jobs:
            if raw_count == 0 and invalid == 0:
                return []
            raise ValueError(f"Recruitee board {slug} returned an empty job snapshot")
        official_count = len(jobs)
        duplicate = max(raw_count - official_count - invalid, 0)
        for job in jobs:
            job.payload.setdefault("source_reported_count", official_count)
            job.payload.setdefault("source_expected_count", official_count)
            job.payload.setdefault("source_complete", True)
            job.payload.setdefault("source_invalid_count", invalid)
            job.payload.setdefault("source_duplicate_count", duplicate)
            job.payload.setdefault("source_missing_count", 0)
            job.payload.setdefault("source_count_basis", "complete_official_list")
        return jobs


class BreezyConnector(Connector):
    """X2-3 (E5): Public Breezy HR /json adapter with delta JSON-LD detail hydration."""

    @staticmethod
    def _format_loc(loc: Any) -> str | None:
        if not isinstance(loc, dict):
            return None
        city = str(loc.get("city") or "").strip(" ,;|")
        state_obj = loc.get("state")
        state = str(state_obj.get("id") or state_obj.get("name") or "").strip(" ,;|") if isinstance(state_obj, dict) else str(state_obj or "").strip(" ,;|")
        country_obj = loc.get("country")
        country = str(country_obj.get("name") or country_obj.get("id") or "").strip(" ,;|") if isinstance(country_obj, dict) else str(country_obj or "").strip(" ,;|")
        parts: list[str] = []
        for val in (city, state, country):
            if val and val.casefold() not in {p.casefold() for p in parts}:
                parts.append(val)
        if parts:
            return ", ".join(parts)
        raw_name = str(loc.get("name") or "").strip()
        return raw_name or None

    @classmethod
    def _build_raw_job(cls, slug: str, source_url: str, item: dict[str, Any]) -> RawJob | None:
        ext_id = str(item.get("id") or item.get("friendly_id") or "").strip()
        title = str(item.get("name") or "").strip()
        if not ext_id or not title:
            return None
        url = str(item.get("url") or source_url).strip()
        loc_obj = item.get("location") if isinstance(item.get("location"), dict) else {}
        primary_loc = cls._format_loc(loc_obj)
        extra_locs: list[str] = []
        for sub in (item.get("locations") or []):
            label = cls._format_loc(sub)
            if label and (not primary_loc or label.casefold() != primary_loc.casefold()):
                extra_locs.append(label)
        extra_locs = list(dict.fromkeys(extra_locs))
        dept = str(item.get("department") or "").strip() or None
        payload: dict[str, Any] = {
            "breezy_slug": slug,
            "breezy_id": ext_id,
            "friendly_id": item.get("friendly_id"),
            "title": title,
            "url": url,
            "published_date": item.get("published_date"),
        }
        sources: dict[str, str] = {}
        posted = _normalize_iso_date(item.get("published_date"))
        if posted:
            payload["date_posted"] = posted
            sources["date_posted"] = "official_payload"
        type_obj = item.get("type") if isinstance(item.get("type"), dict) else {}
        emp = str(type_obj.get("name") or "").strip()
        if emp:
            payload["employment_type"] = emp
            sources["employment_type"] = "official_payload"
        if loc_obj.get("is_remote") is True:
            payload["workplace_type"] = "Remote"
            sources["workplace_type"] = "official_payload"
        salary_raw = str(item.get("salary") or "").strip()
        if salary_raw and re.search(r"\d", salary_raw):
            payload["salary_range"] = salary_raw
            sources["salary_range"] = "official_payload"
        if primary_loc:
            sources["location"] = "official_payload"
        if extra_locs:
            payload["additional_locations"] = extra_locs
            sources["additional_locations"] = "official_payload"
        if dept:
            sources["department"] = "official_payload"
        if isinstance(loc_obj.get("city"), str) and loc_obj["city"].strip():
            payload["city"] = loc_obj["city"].strip()
        country_obj = loc_obj.get("country") if isinstance(loc_obj.get("country"), dict) else {}
        if isinstance(country_obj.get("name"), str) and country_obj["name"].strip():
            payload["country"] = country_obj["name"].strip()
        payload["structured_field_sources"] = sources
        return RawJob(ext_id, title, url, primary_loc, dept, None, payload)

    async def fetch_job_details(
        self,
        raw_jobs: list[RawJob],
        concurrency: int = 4,
        timeout: float = 20.0,
    ) -> dict[str, RawJob]:
        """Hydrate Breezy posting bodies via official public JobPosting JSON-LD pages."""
        if not raw_jobs:
            return {}
        sem = asyncio.Semaphore(max(1, int(concurrency or 4)))
        results: dict[str, RawJob] = {}
        headers = {"User-Agent": get_settings().crawler_user_agent}
        async with httpx.AsyncClient(headers=headers, timeout=timeout, follow_redirects=True) as client:
            async def _fetch_one(raw: RawJob) -> None:
                if not raw.external_job_id or not raw.url:
                    return
                async with sem:
                    try:
                        desc, meta = await fetch_public_detail(raw.url, timeout=timeout, client=client)
                        if not desc or not str(desc).strip():
                            return
                        merged = dict(raw.payload or {})
                        sources = dict(merged.get("structured_field_sources") or {})
                        meta_sources = meta.get("structured_field_sources") if isinstance(meta.get("structured_field_sources"), dict) else {}
                        for field in ("date_posted", "valid_through", "employment_type", "workplace_type", "salary_range"):
                            if meta.get(field) and not merged.get(field):
                                merged[field] = meta[field]
                                if meta_sources.get(field):
                                    sources[field] = meta_sources[field]
                        sources["description"] = "official_description"
                        merged["structured_field_sources"] = sources
                        merged = _official_listing_payload(merged, desc)
                        results[str(raw.external_job_id)] = RawJob(
                            raw.external_job_id,
                            raw.title,
                            raw.url,
                            raw.location or meta.get("detail_location"),
                            raw.department or meta.get("detail_department"),
                            desc,
                            merged,
                        )
                    except Exception:  # noqa: BLE001 - single disappeared job must not fail board
                        return

            await asyncio.gather(*(_fetch_one(raw) for raw in raw_jobs))
        return results

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        slug = str(config.get("slug") or config.get("board_token") or "").strip()
        if not slug:
            host = (urlparse(source_url or "").hostname or "").lower()
            if host.endswith(".breezy.hr"):
                slug = host[: -len(".breezy.hr")]
        if not slug:
            raise ValueError("Breezy requires slug")
        api_url = str(config.get("api_url") or f"https://{slug}.breezy.hr/json")
        data = await self.get_json(api_url)
        if not isinstance(data, list):
            raise ValueError(f"Breezy board {slug} did not return a job list")
        jobs_by_id: dict[str, RawJob] = {}
        invalid = 0
        raw_count = 0
        for item in data:
            if not isinstance(item, dict):
                invalid += 1
                continue
            raw_count += 1
            raw = self._build_raw_job(slug, source_url, item)
            if not raw or not raw.external_job_id:
                invalid += 1
                continue
            jobs_by_id.setdefault(raw.external_job_id, raw)
        jobs = list(jobs_by_id.values())
        if not jobs:
            if raw_count == 0 and invalid == 0:
                return []
            raise ValueError(f"Breezy board {slug} returned an empty job snapshot")
        official_count = len(jobs)
        duplicate = max(raw_count - official_count - invalid, 0)
        for job in jobs:
            job.payload.setdefault("source_reported_count", official_count)
            job.payload.setdefault("source_expected_count", official_count)
            job.payload.setdefault("source_complete", True)
            job.payload.setdefault("source_invalid_count", invalid)
            job.payload.setdefault("source_duplicate_count", duplicate)
            job.payload.setdefault("source_missing_count", 0)
            job.payload.setdefault("source_count_basis", "complete_official_list")
        return jobs


class TikTokCareersConnector(Connector):
    """Fetch public job postings from ByteDance / TikTok's official careers JSON API."""

    default_api_url = "https://api.lifeattiktok.com/api/v1/public/supplier/search/job/posts"

    @staticmethod
    def _location_from_city_info(city_info: Any) -> str | None:
        if not isinstance(city_info, dict):
            return None
        parts: list[str] = []
        node: Any = city_info
        seen_nodes = 0
        while isinstance(node, dict) and seen_nodes < 6:
            seen_nodes += 1
            label = str(node.get("en_name") or node.get("i18n_name") or node.get("name") or "").strip()
            if label and label not in parts:
                parts.append(label)
            node = node.get("parent")
        return ", ".join(parts) or None

    @classmethod
    def _build_raw_job(cls, post: dict[str, Any], public_url_template: str) -> RawJob | None:
        job_id = str(post.get("id") or "").strip()
        title = str(post.get("title") or "").strip()
        if not job_id or not title:
            return None
        url = public_url_template.format(job_id=job_id)
        primary_location = cls._location_from_city_info(post.get("city_info"))
        additional_locations: list[str] = []
        city_list = post.get("city_list")
        if isinstance(city_list, list):
            for entry in city_list:
                loc = cls._location_from_city_info(entry)
                if not loc:
                    continue
                if not primary_location:
                    primary_location = loc
                elif loc != primary_location and loc not in additional_locations:
                    additional_locations.append(loc)

        department: str | None = None
        for key in ("job_category", "department_info"):
            info = post.get(key)
            if isinstance(info, dict):
                label = str(info.get("en_name") or info.get("i18n_name") or info.get("name") or "").strip()
                if label:
                    department = label
                    break

        desc_part = str(post.get("description") or "").strip()
        req_part = str(post.get("requirement") or "").strip()
        sections: list[str] = []
        if desc_part:
            sections.append(desc_part)
        if req_part:
            sections.append(f"Requirements\n{req_part}")
        description = "\n\n".join(sections) or None

        payload: dict[str, Any] = _official_listing_payload(post, description)
        sources: dict[str, str] = dict(payload.get("structured_field_sources") or {})
        if description:
            payload["detail_status"] = "fetched_json"
            sources["description"] = "official_payload"
        if additional_locations:
            payload["additional_locations"] = additional_locations

        recruit = post.get("recruit_type")
        if isinstance(recruit, dict):
            rname = str(recruit.get("en_name") or recruit.get("i18n_name") or recruit.get("name") or "").strip().lower()
            if "intern" in rname:
                payload["employment_type"] = "Internship"
                sources["employment_type"] = "official_payload"
            elif rname in {"regular", "experienced", "campus", "graduate", "full-time", "full time"}:
                payload["employment_type"] = "Full-time"
                sources["employment_type"] = "official_payload"
        payload["structured_field_sources"] = sources
        return RawJob(job_id, title, url, primary_location, department, description, payload)

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        api_url = str(config.get("api_url") or self.default_api_url).strip()
        website_path = str(config.get("website_path") or "tiktok").strip()
        portal_type = int(config.get("portal_type", 2))
        portal_entrance = int(config.get("portal_entrance", 1))
        page_size = max(10, min(int(config.get("page_size", 50)), 100))
        max_pages = max(1, min(int(config.get("max_pages", 200)), 500))
        public_url_template = str(config.get("detail_url_template") or "https://lifeattiktok.com/search/{job_id}")
        headers = {
            "User-Agent": str(config.get("user_agent") or "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"),
            "Content-Type": "application/json",
            "Accept": "application/json, text/plain, */*",
            "website-path": website_path,
        }
        jobs_by_id: dict[str, RawJob] = {}
        reported_total: int | None = None
        invalid = 0
        raw_count = 0
        async with httpx.AsyncClient(headers=headers, timeout=float(config.get("timeout", 30)), follow_redirects=True) as client:
            offset = 0
            for _ in range(max_pages):
                body = {"limit": page_size, "offset": offset, "portal_type": portal_type, "portal_entrance": portal_entrance}
                response = await client.post(api_url, json=body)
                response.raise_for_status()
                envelope = response.json()
                data = envelope.get("data") if isinstance(envelope, dict) else None
                if not isinstance(data, dict):
                    raise ValueError("TikTok careers API returned unexpected envelope")
                if reported_total is None and isinstance(data.get("count"), int):
                    reported_total = data["count"]
                posts = data.get("job_post_list") or []
                if not isinstance(posts, list) or not posts:
                    break
                for post in posts:
                    if not isinstance(post, dict):
                        invalid += 1
                        continue
                    raw_count += 1
                    raw = self._build_raw_job(post, public_url_template)
                    if not raw or not raw.external_job_id:
                        invalid += 1
                        continue
                    jobs_by_id.setdefault(raw.external_job_id, raw)
                offset += len(posts)
                if reported_total is not None and offset >= reported_total:
                    break
                if len(posts) < page_size:
                    break

        jobs = list(jobs_by_id.values())
        if not jobs:
            raise ValueError("TikTok careers API returned an empty job snapshot")
        official_count = reported_total or len(jobs)
        duplicate = max(raw_count - len(jobs) - invalid, 0)
        complete = reported_total is None or len(jobs) >= int(reported_total * 0.95)
        for job in jobs:
            job.payload.setdefault("source_reported_count", len(jobs))
            job.payload.setdefault("source_expected_count", official_count)
            job.payload.setdefault("source_complete", complete)
            job.payload.setdefault("source_invalid_count", invalid)
            job.payload.setdefault("source_duplicate_count", duplicate)
            job.payload.setdefault("source_missing_count", max(official_count - len(jobs), 0))
            job.payload.setdefault("source_count_basis", "publisher_reported" if reported_total is not None else "complete_official_list")
        return jobs


_PAGE_CHROME_RE = re.compile(
    r"skip to (?:main )?content|skip to menu|skip to navigation|toggle navigation|"
    r"we use cookies to (?:offer|provide|give) you|accept all cookies|reject all cookies|cookie (?:settings|preferences|consent manager)|"
    r"我们使用\s*cookie|修改\s*cookie\s*首选项|拒绝所有\s*cookie|接受所有\s*cookie|跳至主要内容|查看个人资料[\s\S]{0,80}员工登录|按关键字搜索[\s\S]{0,80}按地点搜索|"
    r"wir (?:verwenden|nutzen) cookies|alle cookies akzeptieren|cookie-einstellungen|(?:über|&uuml;ber)\s+cookies|zum hauptinhalt(?:\s+springen)?|"
    r"nous utilisons des cookies|en poursuivant la navigation sur ce site web,?\s*vous acceptez|accepter tous les cookies|passer au contenu principal|"
    r"utilizamos cookies|aceptar todas las cookies|saltar al contenido principal|"
    r"utilizziamo i cookie|accetta tutti i cookie|vai al contenuto principale|"
    r"usamos cookies|aceitar todos os cookies|pular para o conteúdo principal|"
    r"弊社は、?\s*cookie\s*を使用して|クッキーを使用して|メインコンテンツへスキップ|"
    r"당사의\s*쿠키\s*사용|쿠키를\s*사용하여|본문으로 건너뛰기|"
    r"używamy plików cookie|przejdź do głównej treści|"
    r"používáme soubory cookie|přeskočit na hlavní obsah|"
    r"sütiket használunk|ugrás a fő tartalomra|"
    r"folosim cookie|sari la conținutul principal|"
    r"(?:sign in/view profile|view profile)[\s\S]{0,80}employee login|"
    r"search by keyword[\s\S]{0,80}search by location",
    re.I,
)


def _looks_like_page_chrome(text: str | None) -> bool:
    if not text:
        return False
    return bool(_PAGE_CHROME_RE.search(text[:1500]))


class _SuccessFactorsDescriptionExtractor(HTMLParser):
    """Balanced-tag extractor for SAP SuccessFactors RMK job descriptions.

    Supports all three RMK tenant templates without regex truncation on nested
    `<span>` / `<div>` markup:
    - `<span|div class="... jobdescription ...">`
    - `<span|div data-careersite-propertyid="description">`
    - `<span|div itemprop="description">`
    """

    void_tags = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}
    ignored_tags = {"script", "style", "noscript", "svg"}
    block_tags = {"p", "div", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "section", "article", "blockquote"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._capture_tag: str | None = None
        self._capture_depth = 0
        self._ignored_depth = 0
        self._chunks: list[str] = []
        self.candidates: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag = tag.lower()
        values = {k.lower(): (v or "") for k, v in attrs}
        if self._capture_tag is None:
            if tag in {"span", "div", "section", "article"}:
                classes = set(values.get("class", "").lower().split())
                if (
                    "jobdescription" in classes
                    or values.get("data-careersite-propertyid", "").lower() == "description"
                    or values.get("itemprop", "").lower() == "description"
                ):
                    self._capture_tag = tag
                    self._capture_depth = 1
                    self._ignored_depth = 0
                    self._chunks = []
            return
        if tag in self.ignored_tags:
            self._ignored_depth += 1
        if tag == self._capture_tag and tag not in self.void_tags:
            self._capture_depth += 1
        if not self._ignored_depth:
            if tag == "br":
                self._chunks.append("\n")
            elif tag == "li":
                self._chunks.append("\n- ")
            elif tag in self.block_tags:
                self._chunks.append("\n")

    def handle_data(self, data: str) -> None:
        if self._capture_tag is None or self._ignored_depth:
            return
        text = re.sub(r"[ \t\r\n]+", " ", unescape(data))
        if text:
            self._chunks.append(text)

    def handle_endtag(self, tag: str) -> None:
        if self._capture_tag is None:
            return
        tag = tag.lower()
        if tag in self.ignored_tags and self._ignored_depth:
            self._ignored_depth -= 1
        if not self._ignored_depth and tag in self.block_tags:
            self._chunks.append("\n")
        if tag == self._capture_tag:
            self._capture_depth -= 1
            if self._capture_depth <= 0:
                raw = "".join(self._chunks)
                lines = [re.sub(r"[ \t]+", " ", ln).strip() for ln in raw.splitlines()]
                cleaned = "\n".join(ln for ln in lines if ln).strip()
                if cleaned:
                    self.candidates.append(cleaned)
                self._capture_tag = None
                self._capture_depth = 0
                self._ignored_depth = 0
                self._chunks = []

    @property
    def best_text(self) -> str | None:
        usable = [
            c for c in self.candidates
            if (len(c) >= 80 or (len(c) >= 40 and bool(re.search(r"[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]", c))))
            and not _looks_like_page_chrome(c)
        ]
        if not usable:
            return None
        return max(usable, key=len)


class _SuccessFactorsListingParser(HTMLParser):
    """Parse SAP SuccessFactors RMK (Jobs2Web) both table (`data-row`) and tile (`job-tile`) search pages."""

    void_tags = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.jobs: list[dict[str, str]] = []
        self._in_item = False
        self._item_tag = ""
        self._depth = 0
        self._current: dict[str, str] = {}
        self._target_stack: list[str | None] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag = tag.lower()
        values = {k.lower(): (v or "") for k, v in attrs}
        classes = set(values.get("class", "").split())
        if not self._in_item:
            if (tag == "tr" and "data-row" in classes) or (tag == "li" and "job-tile" in classes):
                self._in_item = True
                self._item_tag = tag
                self._depth = 1
                self._current = {}
                if values.get("data-url"):
                    self._current["url"] = values["data-url"].strip()
                self._target_stack = []
            return
        if tag not in self.void_tags:
            self._depth += 1
        target: str | None = None
        if tag == "a" and ("jobTitle-link" in classes or "/job/" in values.get("href", "")):
            href = values.get("href", "").strip()
            if href and not self._current.get("url"):
                self._current["url"] = href
            if not self._current.get("title"):
                target = "title"
        elif {"jobLocation", "jobGeoLocation"} & classes or values.get("data-careersite-propertyid") == "location":
            if not self._current.get("location"):
                target = "location"
        elif {"jobDate", "job-date"} & classes or values.get("data-careersite-propertyid") == "date":
            if not self._current.get("date"):
                target = "date"
        elif {"jobDepartment", "jobFacility"} & classes or values.get("data-careersite-propertyid") == "department":
            if not self._current.get("department"):
                target = "department"
        if tag not in self.void_tags:
            self._target_stack.append(target)

    def handle_data(self, data: str) -> None:
        if not self._in_item or not self._target_stack:
            return
        target = self._target_stack[-1]
        if not target:
            return
        text = re.sub(r"\s+", " ", unescape(data)).strip()
        if text:
            self._current[target] = f"{self._current.get(target, '')} {text}".strip()

    def handle_endtag(self, tag: str) -> None:
        if not self._in_item:
            return
        tag = tag.lower()
        if tag != self._item_tag and self._target_stack:
            self._target_stack.pop()
        self._depth -= 1
        if tag == self._item_tag and self._depth <= 0:
            if self._current.get("url") and self._current.get("title"):
                self.jobs.append(self._current)
            self._in_item = False
            self._item_tag = ""
            self._current = {}
            self._target_stack = []


class SuccessFactorsConnector(Connector):
    """Fetch public job listings and details from SAP SuccessFactors RMK (Jobs2Web) portals."""

    _ID_RE = re.compile(r"/(\d+)/?(?:[?#].*)?$")
    _TOTAL_RE = re.compile(r"Results\s*(?:<b>)?\s*\d[\d,]*\s*[–-]\s*\d[\d,]*(?:</b>)?\s*of\s*(?:<b>)?([\d,]+)(?:</b>)?", re.I)

    @classmethod
    def _extract_job_id(cls, url: str) -> str:
        match = cls._ID_RE.search(url.strip())
        if match:
            return match.group(1)
        return urlparse(url).path.strip("/")

    @staticmethod
    def _extract_sf_detail_html(html: str) -> tuple[str | None, dict[str, Any]]:
        """Extract clean JD and explicit RMK metadata from a SuccessFactors detail page."""
        meta: dict[str, Any] = {}
        sources: dict[str, str] = {}
        description: str | None = None

        # 1) Prefer JSON-LD JobPosting if the tenant embeds it
        jp = _JsonLdParser()
        jp.feed(html)
        for doc in jp.documents:
            items = doc if isinstance(doc, list) else [doc]
            for item in items:
                if isinstance(item, dict) and (item.get("@type") == "JobPosting" or (isinstance(item.get("@type"), list) and "JobPosting" in item.get("@type"))):
                    if item.get("description"):
                        vp = _VisibleTextParser()
                        vp.feed(str(item["description"]))
                        description = vp.text or str(item["description"]).strip()
                        sources["description"] = "official_payload"
                    if item.get("datePosted"):
                        iso = _normalize_iso_date(item["datePosted"])
                        if iso:
                            meta["date_posted"] = iso
                            sources["date_posted"] = "official_payload"
                    if item.get("validThrough"):
                        iso = _normalize_iso_date(item["validThrough"])
                        if iso:
                            meta["valid_through"] = iso
                            sources["valid_through"] = "official_payload"
                    loc = item.get("jobLocation")
                    if isinstance(loc, list):
                        loc = next((x for x in loc if isinstance(x, dict)), None)
                    addr = loc.get("address") if isinstance(loc, dict) else None
                    if isinstance(addr, dict):
                        parts = []
                        for k in ("addressLocality", "addressRegion", "addressCountry"):
                            val = addr.get(k)
                            if isinstance(val, dict):
                                val = val.get("name") or val.get("code")
                            s = str(val or "").strip()
                            if s:
                                parts.append(s)
                        if parts:
                            meta["detail_location"] = ", ".join(dict.fromkeys(parts))
                    break

        # 2) Balanced-tag extraction for RMK description containers:
        #    class="jobdescription", data-careersite-propertyid="description",
        #    or microdata itemprop="description" (used by Daiichi Sankyo, Vestas,
        #    SATS, Danfoss, Grundfos, ST Engineering, Engie, etc.).
        if not description:
            desc_extractor = _SuccessFactorsDescriptionExtractor()
            desc_extractor.feed(html)
            extracted_desc = desc_extractor.best_text
            if extracted_desc:
                description = extracted_desc
                sources["description"] = "official_description"

        # 3) Extract explicit labelled RMK fields (title / location / date / department)
        for pat in (
            r'data-careersite-propertyid="title"[^>]*>([\s\S]*?)</(?:span|div|h1|h2)>',
            r'itemprop="title"[^>]*>([\s\S]*?)</(?:span|div|h1|h2)>',
        ):
            m_title = re.search(pat, html, re.I)
            if m_title:
                val = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", unescape(m_title.group(1)))).strip()
                if val and len(val) <= 220:
                    meta["detail_title"] = val
                    break
        if not meta.get("detail_location"):
            # Strip <style> blocks inside RMK location wrappers (e.g. Schaeffler)
            for pat in (
                r'class="[^"]*\b(?:jobGeoLocation|jobLocation|job-location)\b[^"]*"[^>]*>([\s\S]*?)</(?:span|div|p)>',
                r'data-careersite-propertyid="location"[^>]*>([\s\S]*?)</(?:span|div|p)>',
                r'<meta[^>]+name="location"[^>]+content="([^"]+)"',
                r'(?:(?:Job|Work)\s+)?(?:Location|地点|Standort|Lieu|Localisation|Ubicación|勤務地)\s*[:：]\s*</(?:span|div|b|strong|dt|th|label)>\s*<(?:span|div|dd|td|p)[^>]*>([\s\S]{1,260}?)</(?:span|div|dd|td|p)>',
            ):
                m_loc = re.search(pat, html, re.I)
                if m_loc:
                    raw_loc = re.sub(r"<style\b[^>]*>[\s\S]*?</style>", " ", m_loc.group(1), flags=re.I)
                    val = re.sub(r"<[^>]+>", " ", unescape(raw_loc))
                    val = re.sub(r"\s+", " ", val).strip(" ,;|-")
                    if val and len(val) <= 200 and not re.match(r"^(?:all|select|search)\b", val, re.I):
                        meta["detail_location"] = val
                        break
        if not meta.get("detail_location"):
            # Microdata schema.org PostalAddress metas (e.g. Schaeffler)
            md_parts: list[str] = []
            for prop in ("addressLocality", "addressRegion", "addressCountry"):
                m_md = re.search(rf'<meta[^>]+itemprop="{prop}"[^>]+content="([^"]+)"', html, re.I) or re.search(
                    rf'<meta[^>]+content="([^"]+)"[^>]+itemprop="{prop}"', html, re.I
                )
                if m_md:
                    v = unescape(m_md.group(1)).strip(" ,;|-")
                    if v and v not in md_parts:
                        md_parts.append(v)
            if md_parts:
                meta["detail_location"] = ", ".join(md_parts)
            else:
                m_st = re.search(r'<meta[^>]+itemprop="streetAddress"[^>]+content="([^"]+)"', html, re.I) or re.search(
                    r'<meta[^>]+content="([^"]+)"[^>]+itemprop="streetAddress"', html, re.I
                )
                if m_st:
                    v = unescape(m_st.group(1)).strip(" ,;|-")
                    if v and len(v) <= 200:
                        meta["detail_location"] = v
        if not meta.get("detail_location"):
            loc_parts: list[str] = []
            for prop in ("city", "state", "country"):
                m_p = re.search(rf'data-careersite-propertyid="{prop}"[^>]*>([\s\S]*?)</(?:span|div|p)>', html, re.I)
                if m_p:
                    v = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", unescape(m_p.group(1)))).strip(" ,;|-")
                    if v and v not in loc_parts:
                        loc_parts.append(v)
            if loc_parts:
                meta["detail_location"] = ", ".join(loc_parts)
        if not meta.get("detail_department"):
            m_dept = re.search(r'data-careersite-propertyid="(?:department|facility)"[^>]*>([\s\S]*?)</(?:span|div|p)>', html, re.I)
            if m_dept:
                val = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", unescape(m_dept.group(1)))).strip()
                if val and len(val) <= 160:
                    meta["detail_department"] = val
        if not meta.get("date_posted"):
            for pat in (
                r'<meta[^>]+itemprop="datePosted"[^>]+content="([^"]+)"',
                r'<meta[^>]+content="([^"]+)"[^>]+itemprop="datePosted"',
                r'data-careersite-propertyid="date"[^>]*>([\s\S]*?)</(?:span|div|p)>',
            ):
                m_date = re.search(pat, html, re.I)
                if m_date:
                    iso = _normalize_iso_date(re.sub(r"<[^>]+>", "", unescape(m_date.group(1))).strip())
                    if iso:
                        meta["date_posted"] = iso
                        sources["date_posted"] = "official_description"
                        break

        if sources:
            meta["structured_field_sources"] = sources
        return description, meta

    @classmethod
    async def fetch_detail(cls, client: httpx.AsyncClient, raw: RawJob, config: dict[str, Any]) -> RawJob:
        headers = {
            "User-Agent": str(config.get("user_agent") or "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"),
            "Accept": "text/html,application/xhtml+xml,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.9",
        }
        response = await client.get(raw.url, headers=headers)
        response.raise_for_status()
        description, meta = cls._extract_sf_detail_html(response.text)
        # Never fall back to full-page _VisibleTextParser on SuccessFactors RMK:
        # dumping the whole page captures multilingual cookie banners, language
        # dropdowns, employee login nav, and search forms as fake descriptions.
        if description and _looks_like_page_chrome(description):
            description = None
        payload = dict(raw.payload or {})
        payload.update(meta)
        payload["detail_status"] = "fetched_html" if description else "detail_unavailable"
        payload["detail_url"] = str(response.url)
        return RawJob(
            raw.external_job_id,
            meta.get("detail_title") or raw.title,
            str(response.url),
            meta.get("detail_location") or raw.location,
            meta.get("detail_department") or raw.department,
            description,
            payload,
        )

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        parsed = urlparse(source_url)
        base = f"{parsed.scheme or 'https'}://{parsed.netloc}".rstrip("/")
        mode = str(config.get("mode") or "auto").strip().lower()
        max_pages = max(1, min(int(config.get("max_pages", 600)), 1000))
        headers = {
            "User-Agent": str(config.get("user_agent") or "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"),
            "Accept": "text/html,application/xhtml+xml,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.9",
        }
        jobs_by_id: dict[str, RawJob] = {}
        reported_total: int | None = None

        async def _crawl_paginated(client: httpx.AsyncClient, path_prefix: str) -> tuple[list[dict[str, str]], int | None]:
            collected: list[dict[str, str]] = []
            seen_urls: set[str] = set()
            total_found: int | None = None
            startrow = 0
            for _ in range(max_pages):
                url = f"{base}{path_prefix}?q=&sortColumn=referencedate&sortDirection=desc&startrow={startrow}"
                resp = await client.get(url)
                resp.raise_for_status()
                if total_found is None:
                    m_tot = self._TOTAL_RE.search(resp.text)
                    if m_tot:
                        total_found = int(m_tot.group(1).replace(",", ""))
                parser = _SuccessFactorsListingParser()
                parser.feed(resp.text)
                if not parser.jobs:
                    break
                added = 0
                for item in parser.jobs:
                    full_url = urljoin(base, item["url"])
                    if full_url in seen_urls:
                        continue
                    seen_urls.add(full_url)
                    collected.append({**item, "url": full_url})
                    added += 1
                if added == 0:
                    break
                startrow += len(parser.jobs)
                if total_found is not None and startrow >= total_found:
                    break
            return collected, total_found

        async with httpx.AsyncClient(headers=headers, timeout=float(config.get("timeout", 30)), follow_redirects=True) as client:
            raw_items: list[dict[str, str]] = []
            if mode in {"search", "auto"}:
                raw_items, reported_total = await _crawl_paginated(client, str(config.get("search_path") or "/search/"))
            if not raw_items and mode in {"tile", "auto"}:
                raw_items, reported_total = await _crawl_paginated(client, str(config.get("tile_path") or "/tile-search-results/"))
            if not raw_items and mode in {"sitemap", "auto"}:
                sitemap_url = str(config.get("sitemap_url") or f"{base}/sitemap.xml")
                resp = await client.get(sitemap_url)
                resp.raise_for_status()
                locs = re.findall(r"<loc>\s*([^<]+/job/[^<]+)\s*</loc>", resp.text, re.I)
                for loc in dict.fromkeys(locs):
                    slug_parts = [p for p in urlparse(loc).path.split("/") if p]
                    # RMK URLs look like /job/{City}-{Title-Words}/{id}/
                    slug_label = unquote(slug_parts[-2]) if len(slug_parts) >= 2 and slug_parts[-1].isdigit() else "Job Opening"
                    title = re.sub(r"[-_]+", " ", slug_label).strip() or "Job Opening"
                    raw_items.append({"url": loc.strip(), "title": title})
                reported_total = len(raw_items)

        for item in raw_items:
            ext_id = self._extract_job_id(item["url"])
            if not ext_id:
                continue
            payload: dict[str, Any] = _official_listing_payload(item, None)
            if item.get("date"):
                iso = _normalize_iso_date(item["date"])
                if iso:
                    payload["date_posted"] = iso
            jobs_by_id.setdefault(
                ext_id,
                RawJob(
                    ext_id,
                    item["title"],
                    item["url"],
                    item.get("location") or None,
                    item.get("department") or None,
                    None,
                    payload,
                ),
            )
        jobs = list(jobs_by_id.values())
        if not jobs:
            raise ValueError(f"SuccessFactors portal {base} returned an empty job snapshot")
        official_count = reported_total or len(jobs)
        for job in jobs:
            job.payload.setdefault("source_reported_count", len(jobs))
            job.payload.setdefault("source_expected_count", official_count)
            job.payload.setdefault("source_complete", reported_total is None or len(jobs) >= int(reported_total * 0.9))
            job.payload.setdefault("source_invalid_count", 0)
            job.payload.setdefault("source_duplicate_count", max(len(raw_items) - len(jobs), 0))
            job.payload.setdefault("source_missing_count", max(official_count - len(jobs), 0))
            job.payload.setdefault("source_count_basis", "publisher_reported" if reported_total is not None else "complete_official_list")
        return jobs


class PersonioConnector(Connector):
    """U8-2: Public Personio official XML feed adapter (DACH DE/AT/CH & EU direct employers)."""

    _EMPLOYMENT_MAP = {
        "intern": "Internship",
        "internship": "Internship",
        "trainee": "Internship",
        "working_student": "Part-time",
        "working-student": "Part-time",
        "apprentice": "Apprenticeship",
        "freelance": "Contract",
        "contract": "Contract",
        "temporary": "Temporary",
    }

    _SCHEDULE_MAP = {
        "full-time": "Full-time",
        "full_time": "Full-time",
        "fulltime": "Full-time",
        "part-time": "Part-time",
        "part_time": "Part-time",
        "parttime": "Part-time",
        "full-or-part-time": "Full-time",
    }

    _SENIORITY_MAP = {
        "student": "Entry-level",
        "entry-level": "Entry-level",
        "entry_level": "Entry-level",
        "junior": "Entry-level",
        "experienced": "Mid-level",
        "mid-level": "Mid-level",
        "senior": "Senior",
        "lead": "Senior",
        "executive": "Executive",
    }

    @staticmethod
    def _child_text(elem: ET.Element, tag: str) -> str:
        child = elem.find(tag)
        if child is None or child.text is None:
            return ""
        return child.text.strip()

    @classmethod
    def _extract_description(cls, pos: ET.Element) -> str | None:
        sections: list[str] = []
        jds = pos.find("jobDescriptions")
        if jds is not None:
            for jd in jds.findall("jobDescription"):
                heading = _decode_official_html_text(cls._child_text(jd, "name")) or ""
                body = _decode_official_html_text(cls._child_text(jd, "value")) or ""
                if body:
                    sections.append(f"{heading}\n{body}" if heading else body)
        return "\n\n".join(sections).strip() or None

    @classmethod
    def _extract_locations(cls, pos: ET.Element) -> tuple[str | None, list[str]]:
        primary = _decode_official_html_text(cls._child_text(pos, "office"))
        extra: list[str] = []
        add_el = pos.find("additionalOffices")
        if add_el is not None:
            for off in add_el.findall("office"):
                label = _decode_official_html_text(off.text)
                if label and (not primary or label.casefold() != primary.casefold()):
                    extra.append(label)
        return primary, list(dict.fromkeys(extra))

    @classmethod
    def _resolve_employment(cls, emp_raw: str, sched_raw: str) -> str | None:
        emp_key = emp_raw.strip().lower()
        if emp_key in cls._EMPLOYMENT_MAP:
            return cls._EMPLOYMENT_MAP[emp_key]
        sched_key = sched_raw.strip().lower()
        if sched_key in cls._SCHEDULE_MAP:
            return cls._SCHEDULE_MAP[sched_key]
        if emp_key in ("permanent", "fixed_term", "fixed-term"):
            return "Full-time"
        return None

    @classmethod
    def _parse_positions(cls, xml_text: str) -> list[ET.Element]:
        cleaned = xml_text.lstrip("\ufeff \t\r\n")
        if not cleaned or "<position" not in cleaned:
            return []
        root = ET.fromstring(cleaned)
        return root.findall(".//position")

    @classmethod
    def _build_raw_job(
        cls,
        slug: str,
        host_base: str,
        pos: ET.Element,
        fallback_desc: str | None = None,
    ) -> RawJob | None:
        ext_id = cls._child_text(pos, "id")
        title = _decode_official_html_text(cls._child_text(pos, "name")) or ""
        if not ext_id or not title:
            return None
        url = cls._child_text(pos, "applyUrl") or f"{host_base}/job/{ext_id}"
        desc = cls._extract_description(pos)
        if fallback_desc and (not desc or len(fallback_desc) > len(desc)):
            desc = fallback_desc
        primary_loc, extra_locs = cls._extract_locations(pos)
        dept = (
            _decode_official_html_text(cls._child_text(pos, "department"))
            or _decode_official_html_text(cls._child_text(pos, "recruitingCategory"))
            or None
        )
        emp = cls._resolve_employment(cls._child_text(pos, "employmentType"), cls._child_text(pos, "schedule"))
        sen_key = cls._child_text(pos, "seniority").lower()
        exp = cls._SENIORITY_MAP.get(sen_key)
        posted = _normalize_iso_date(cls._child_text(pos, "createdAt"))

        payload = _official_listing_payload(
            {
                "personio_slug": slug,
                "personio_id": ext_id,
                "subcompany": _decode_official_html_text(cls._child_text(pos, "subcompany")),
                "occupation": cls._child_text(pos, "occupation") or None,
                "occupation_category": cls._child_text(pos, "occupationCategory") or None,
                "title": title,
                "url": url,
            },
            desc,
        )
        sources = dict(payload.get("structured_field_sources") or {})
        if posted:
            payload["date_posted"] = posted
            sources["date_posted"] = "official_payload"
        if emp:
            payload["employment_type"] = emp
            sources["employment_type"] = "official_payload"
        if exp:
            payload["experience_level"] = exp
            sources["experience_level"] = "official_payload"
        if primary_loc:
            sources["location"] = "official_payload"
        if extra_locs:
            payload["additional_locations"] = extra_locs
            sources["additional_locations"] = "official_payload"
        if dept:
            sources["department"] = "official_payload"
        if desc:
            sources["description"] = "official_description"
        payload["structured_field_sources"] = sources
        return RawJob(ext_id, title, url, primary_loc, dept, desc, payload)

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        slug = str(config.get("slug") or config.get("board_token") or "").strip()
        parsed = urlparse(source_url or "")
        host = (parsed.hostname or "").lower()
        tld = "com" if host.endswith(".jobs.personio.com") else "de"
        if not slug:
            for suffix in (".jobs.personio.de", ".jobs.personio.com"):
                if host.endswith(suffix):
                    slug = host[: -len(suffix)]
                    break
        if not slug:
            raise ValueError("Personio requires slug")
        host_base = f"https://{slug}.jobs.personio.{tld}"
        xml_url = str(config.get("api_url") or f"{host_base}/xml")
        xml_text = await self.get_text(xml_url, accept="application/xml, text/xml, */*")
        positions = self._parse_positions(xml_text)
        if not positions:
            if "<workzag-jobs" in xml_text:
                return []
            raise ValueError(f"Personio board {slug} did not return a valid workzag-jobs XML feed")

        # Personio boards configured in English return empty <jobDescriptions /> on bare /xml
        # and only populate descriptions on /xml?language=en (and vice-versa for German-only boards).
        # Auto-fetch ?language=en when <50% of positions have descriptions, merging by position id
        # without clobbering the board's primary ETag state.
        with_desc = sum(1 for p in positions if self._extract_description(p))
        en_desc_by_id: dict[str, str] = {}
        if with_desc < max(1, int(len(positions) * 0.5)) and "language=" not in xml_url:
            prev_state = _CONDITIONAL.get()
            page_timeout = float(prev_state.get("timeout") or 30) if prev_state else 30.0
            token = set_conditional_get({"timeout": page_timeout})
            try:
                en_xml = await self.get_text(f"{xml_url}?language=en", accept="application/xml, text/xml, */*")
                for en_pos in self._parse_positions(en_xml):
                    pid = self._child_text(en_pos, "id")
                    pdesc = self._extract_description(en_pos)
                    if pid and pdesc:
                        en_desc_by_id[pid] = pdesc
            except Exception:  # noqa: BLE001 - optional English fallback must not break primary XML
                pass
            finally:
                reset_conditional_get(token)

        jobs_by_id: dict[str, RawJob] = {}
        invalid = 0
        for pos in positions:
            pid = self._child_text(pos, "id")
            raw = self._build_raw_job(slug, host_base, pos, fallback_desc=en_desc_by_id.get(pid))
            if not raw or not raw.external_job_id:
                invalid += 1
                continue
            jobs_by_id.setdefault(raw.external_job_id, raw)
        jobs = list(jobs_by_id.values())
        if not jobs:
            raise ValueError(f"Personio board {slug} returned an empty job snapshot")
        official_count = len(jobs)
        duplicate = max(len(positions) - official_count - invalid, 0)
        for job in jobs:
            job.payload.setdefault("source_reported_count", official_count)
            job.payload.setdefault("source_expected_count", official_count)
            job.payload.setdefault("source_complete", True)
            job.payload.setdefault("source_invalid_count", invalid)
            job.payload.setdefault("source_duplicate_count", duplicate)
            job.payload.setdefault("source_missing_count", 0)
            job.payload.setdefault("source_count_basis", "complete_official_list")
        return jobs


class WorkableConnector(Connector):
    """U8-2: Public Workable official Widget JSON API adapter (full descriptions in 1 GET)."""

    @staticmethod
    def _format_loc_dict(loc: Any) -> str | None:
        if not isinstance(loc, dict):
            return None
        parts: list[str] = []
        for key in ("city", "region", "state", "country"):
            val = str(loc.get(key) or "").strip(" ,;|")
            if val and val.casefold() not in {p.casefold() for p in parts}:
                parts.append(val)
        return ", ".join(parts) if parts else None

    @classmethod
    def _extract_locations(cls, item: dict[str, Any]) -> tuple[str | None, list[str]]:
        primary = cls._format_loc_dict(item)
        extra: list[str] = []
        raw_locs = item.get("locations")
        if isinstance(raw_locs, list):
            for loc in raw_locs:
                label = cls._format_loc_dict(loc)
                if not label:
                    continue
                if not primary:
                    primary = label
                elif label.casefold() != primary.casefold():
                    extra.append(label)
        return primary, list(dict.fromkeys(extra))

    @classmethod
    def _build_raw_job(cls, slug: str, source_url: str, item: dict[str, Any]) -> RawJob | None:
        ext_id = str(item.get("shortcode") or item.get("id") or "").strip()
        title = str(item.get("title") or "").strip()
        if not ext_id or not title:
            return None
        url = str(item.get("url") or item.get("shortlink") or f"https://apply.workable.com/{slug}/j/{ext_id}/").strip()
        desc = _decode_official_html_text(item.get("description"))
        primary_loc, extra_locs = cls._extract_locations(item)
        dept_raw = item.get("department")
        if isinstance(dept_raw, list):
            dept = next((str(x).strip() for x in dept_raw if str(x or "").strip()), None)
        else:
            dept = str(dept_raw or "").strip() or None

        payload = _official_listing_payload(
            {
                "workable_slug": slug,
                "workable_shortcode": ext_id,
                "apply_url": str(item.get("application_url") or "").strip() or None,
                "title": title,
                "url": url,
                "city": str(item.get("city") or "").strip() or None,
                "country": str(item.get("country") or "").strip() or None,
                "function": str(item.get("function") or "").strip() or None,
                "industry": str(item.get("industry") or "").strip() or None,
                "education": str(item.get("education") or "").strip() or None,
            },
            desc,
        )
        sources = dict(payload.get("structured_field_sources") or {})
        posted = _normalize_iso_date(item.get("published_on") or item.get("created_at"))
        if posted:
            payload["date_posted"] = posted
            sources["date_posted"] = "official_payload"
        emp = str(item.get("employment_type") or "").strip()
        if emp:
            payload["employment_type"] = emp
            sources["employment_type"] = "official_payload"
        # Zero fabrication: only emit Remote when telecommuting is explicitly True.
        if item.get("telecommuting") is True:
            payload["workplace_type"] = "Remote"
            sources["workplace_type"] = "official_payload"
        exp = str(item.get("experience") or "").strip()
        if exp:
            payload["experience_level"] = exp
            sources["experience_level"] = "official_payload"
        if primary_loc:
            sources["location"] = "official_payload"
        if extra_locs:
            payload["additional_locations"] = extra_locs
            sources["additional_locations"] = "official_payload"
        if dept:
            sources["department"] = "official_payload"
        if desc:
            sources["description"] = "official_description"
        payload["structured_field_sources"] = sources
        return RawJob(ext_id, title, url, primary_loc, dept, desc, payload)

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        slug = str(config.get("slug") or config.get("board_token") or "").strip()
        if not slug:
            path_parts = [p for p in (urlparse(source_url or "").path or "").split("/") if p]
            if path_parts:
                slug = path_parts[0]
        if not slug:
            raise ValueError("Workable requires slug")
        api_url = str(config.get("api_url") or f"https://apply.workable.com/api/v1/widget/accounts/{slug}?details=true")
        data = await self.get_json(api_url)
        raw_jobs = data.get("jobs") if isinstance(data, dict) else None
        if not isinstance(raw_jobs, list):
            raise ValueError(f"Workable board {slug} did not return a jobs list")
        jobs_by_id: dict[str, RawJob] = {}
        invalid = 0
        for item in raw_jobs:
            if not isinstance(item, dict):
                invalid += 1
                continue
            raw = self._build_raw_job(slug, source_url, item)
            if not raw or not raw.external_job_id:
                invalid += 1
                continue
            jobs_by_id.setdefault(raw.external_job_id, raw)
        jobs = list(jobs_by_id.values())
        if not jobs:
            if len(raw_jobs) == 0 and invalid == 0:
                return []
            raise ValueError(f"Workable board {slug} returned an empty job snapshot")
        official_count = len(jobs)
        duplicate = max(len(raw_jobs) - official_count - invalid, 0)
        for job in jobs:
            job.payload.setdefault("source_reported_count", official_count)
            job.payload.setdefault("source_expected_count", official_count)
            job.payload.setdefault("source_complete", True)
            job.payload.setdefault("source_invalid_count", invalid)
            job.payload.setdefault("source_duplicate_count", duplicate)
            job.payload.setdefault("source_missing_count", 0)
            job.payload.setdefault("source_count_basis", "complete_official_list")
        return jobs


class PinpointConnector(Connector):
    """U8-2: Public Pinpoint HQ /postings.json adapter with ETag 304 and sandbox guard."""

    _WORKPLACE_MAP = {
        "remote": "Remote",
        "hybrid": "Hybrid",
        "onsite": "On-site",
        "on_site": "On-site",
        "on-site": "On-site",
    }

    _EMPLOYMENT_MAP = {
        "full_time": "Full-time",
        "part_time": "Part-time",
        "contract": "Contract",
        "temporary": "Temporary",
        "internship": "Internship",
        "apprenticeship": "Apprenticeship",
        "volunteer": "Volunteer",
    }

    _DEMO_FINGERPRINT_RE = re.compile(
        r"(?:wayfarers\s+lumbersexual|vape\s+tattooed\s+gentrify|lorem\s+ipsum\s+dolor\s+sit\s+amet)",
        re.I,
    )

    @staticmethod
    def _format_salary(item: dict[str, Any]) -> str | None:
        if item.get("compensation_visible") is False:
            return None
        currency = str(item.get("compensation_currency") or "").strip().upper()
        if not currency:
            return None

        def _num(x: Any) -> str | None:
            if x in (None, ""):
                return None
            try:
                f = float(str(x).replace(",", "").strip())
                if not math.isfinite(f) or f <= 0:
                    return None
                return f"{int(round(f)):,}" if abs(f - round(f)) < 1e-6 else f"{f:,.2f}"
            except (TypeError, ValueError):
                return None

        lo = _num(item.get("compensation_minimum"))
        hi = _num(item.get("compensation_maximum"))
        amount = f"{lo} - {hi}" if (lo and hi) else (lo or hi)
        if not amount:
            return None
        freq = str(item.get("compensation_frequency") or "").strip().lower().replace("_", " ")
        return f"{currency} {amount}" + (f" / {freq}" if freq else "")

    @staticmethod
    def _format_location(loc: Any) -> str | None:
        if not isinstance(loc, dict):
            return None
        parts: list[str] = []
        for key in ("city", "province"):
            val = str(loc.get(key) or "").strip(" ,;|")
            if val and val.casefold() not in {p.casefold() for p in parts}:
                parts.append(val)
        name = str(loc.get("name") or "").strip(" ,;|")
        if not parts and name:
            return name
        if name and all(name.casefold() not in p.casefold() for p in parts) and not any(p.casefold() in name.casefold() for p in parts):
            parts.append(name)
        return ", ".join(parts) if parts else None

    @classmethod
    def _build_raw_job(cls, slug: str, source_url: str, item: dict[str, Any]) -> RawJob | None:
        ext_id = str(item.get("id") or "").strip()
        title = str(item.get("title") or "").strip()
        if not ext_id or not title:
            return None
        job_meta = item.get("job") if isinstance(item.get("job"), dict) else {}
        division = job_meta.get("division") if isinstance(job_meta.get("division"), dict) else {}
        if str(division.get("name") or "").strip().lower() == "hooli":
            return None

        sections: list[str] = []
        desc_main = _decode_official_html_text(item.get("description"))
        if desc_main:
            sections.append(desc_main)
        for body_key, header_key, default_header in (
            ("key_responsibilities", "key_responsibilities_header", "Key Responsibilities"),
            ("skills_knowledge_expertise", "skills_knowledge_expertise_header", "Skills, Knowledge and Expertise"),
            ("benefits", "benefits_header", "Benefits"),
        ):
            body = _decode_official_html_text(item.get(body_key))
            if body:
                hdr = str(item.get(header_key) or default_header).strip()
                sections.append(f"{hdr}\n{body}" if hdr else body)
        description = "\n\n".join(sections).strip() or None
        if description and cls._DEMO_FINGERPRINT_RE.search(description):
            return None

        path = str(item.get("path") or "").strip()
        url = str(item.get("url") or (f"https://{slug}.pinpointhq.com{path}" if path else source_url)).strip()
        location = cls._format_location(item.get("location"))
        dept_obj = job_meta.get("department") if isinstance(job_meta.get("department"), dict) else {}
        dept = str(dept_obj.get("name") or "").strip() or None

        payload = _official_listing_payload(
            {
                "pinpoint_slug": slug,
                "pinpoint_id": ext_id,
                "requisition_id": job_meta.get("requisition_id"),
                "title": title,
                "url": url,
            },
            description,
        )
        sources = dict(payload.get("structured_field_sources") or {})
        valid_through = _normalize_iso_date(item.get("deadline_at"))
        if valid_through:
            payload["valid_through"] = valid_through
            sources["valid_through"] = "official_payload"
        emp_code = str(item.get("employment_type") or "").strip().lower()
        emp = cls._EMPLOYMENT_MAP.get(emp_code) or str(item.get("employment_type_text") or "").strip() or None
        if emp:
            payload["employment_type"] = emp
            sources["employment_type"] = "official_payload"
        wp_code = str(item.get("workplace_type") or "").strip().lower()
        wp = cls._WORKPLACE_MAP.get(wp_code)
        if wp:
            payload["workplace_type"] = wp
            sources["workplace_type"] = "official_payload"
        salary = cls._format_salary(item)
        if salary:
            payload["salary_range"] = salary
            sources["salary_range"] = "official_payload"
        if location:
            sources["location"] = "official_payload"
        if dept:
            sources["department"] = "official_payload"
        if description:
            sources["description"] = "official_description"
        payload["structured_field_sources"] = sources
        return RawJob(ext_id, title, url, location, dept, description, payload)

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        slug = str(config.get("slug") or config.get("board_token") or "").strip()
        if not slug:
            host = (urlparse(source_url or "").hostname or "").lower()
            if host.endswith(".pinpointhq.com"):
                slug = host[: -len(".pinpointhq.com")]
        if not slug:
            raise ValueError("Pinpoint requires slug")
        api_url = str(config.get("api_url") or f"https://{slug}.pinpointhq.com/postings.json")
        data = await self.get_json(api_url)
        items = data.get("data") if isinstance(data, dict) else None
        if not isinstance(items, list):
            raise ValueError(f"Pinpoint board {slug} did not return a data list")
        jobs_by_id: dict[str, RawJob] = {}
        invalid = 0
        for item in items:
            if not isinstance(item, dict):
                invalid += 1
                continue
            raw = self._build_raw_job(slug, source_url, item)
            if not raw or not raw.external_job_id:
                invalid += 1
                continue
            jobs_by_id.setdefault(raw.external_job_id, raw)
        jobs = list(jobs_by_id.values())
        if not jobs:
            if len(items) == 0 and invalid == 0:
                return []
            raise ValueError(f"Pinpoint board {slug} returned an empty or demo-only job snapshot")
        official_count = len(jobs)
        duplicate = max(len(items) - official_count - invalid, 0)
        for job in jobs:
            job.payload.setdefault("source_reported_count", official_count)
            job.payload.setdefault("source_expected_count", official_count)
            job.payload.setdefault("source_complete", True)
            job.payload.setdefault("source_invalid_count", invalid)
            job.payload.setdefault("source_duplicate_count", duplicate)
            job.payload.setdefault("source_missing_count", 0)
            job.payload.setdefault("source_count_basis", "complete_official_list")
        return jobs


class RipplingConnector(Connector):
    """U8-2: Public Rippling ATS v2 paginated API with delta detail hydration."""

    default_max_pages = 50

    _WORKPLACE_MAP = {
        "ON_SITE": "On-site",
        "ONSITE": "On-site",
        "HYBRID": "Hybrid",
        "REMOTE": "Remote",
    }

    @classmethod
    def _parse_locations(cls, locs: Any) -> tuple[str | None, list[str], str | None]:
        if not isinstance(locs, list):
            return None, [], None
        formatted: list[str] = []
        workplaces: set[str] = set()
        for loc in locs:
            if not isinstance(loc, dict):
                continue
            parts: list[str] = []
            for key in ("city", "stateCode", "state", "country"):
                val = str(loc.get(key) or "").strip(" ,;|")
                if key == "state" and loc.get("stateCode"):
                    continue
                if val and val.casefold() not in {p.casefold() for p in parts}:
                    parts.append(val)
            label = ", ".join(parts) if parts else str(loc.get("name") or "").strip()
            if label:
                formatted.append(label)
            wp_raw = str(loc.get("workplaceType") or "").strip().upper()
            if wp_raw in cls._WORKPLACE_MAP:
                workplaces.add(cls._WORKPLACE_MAP[wp_raw])
        unique = list(dict.fromkeys(formatted))
        wp = next(iter(workplaces)) if len(workplaces) == 1 else ("Hybrid" if "Hybrid" in workplaces else None)
        return (unique[0] if unique else None), unique[1:], wp

    @staticmethod
    def _format_pay_range(pay_list: Any) -> str | None:
        if not isinstance(pay_list, list) or not pay_list:
            return None
        band = next((b for b in pay_list if isinstance(b, dict) and b.get("currency")), None)
        if not band:
            return None
        currency = str(band.get("currency") or "").strip().upper()
        if not currency:
            return None

        def _num(x: Any) -> str | None:
            if x in (None, ""):
                return None
            try:
                f = float(x)
                if not math.isfinite(f) or f <= 0:
                    return None
                return f"{int(round(f)):,}" if abs(f - round(f)) < 1e-6 else f"{f:,.2f}"
            except (TypeError, ValueError):
                return None

        lo = _num(band.get("rangeStart"))
        hi = _num(band.get("rangeEnd"))
        amount = f"{lo} - {hi}" if (lo and hi) else (lo or hi)
        if not amount:
            return None
        freq = str(band.get("frequency") or "").strip().lower()
        return f"{currency} {amount}" + (f" / {freq}" if freq else "")

    @staticmethod
    def _normalize_employment(emp: Any) -> str | None:
        if isinstance(emp, dict):
            raw = str(emp.get("id") or emp.get("label") or "").strip()
        else:
            raw = str(emp or "").strip()
        if not raw:
            return None
        low = raw.lower()
        if "intern" in low:
            return "Internship"
        if "part" in low or "_pt" in low:
            return "Part-time"
        if "contract" in low or "temp" in low:
            return "Contract"
        if "full" in low or "_ft" in low:
            return "Full-time"
        return raw

    @classmethod
    def _build_listing_job(cls, slug: str, source_url: str, item: dict[str, Any]) -> RawJob | None:
        ext_id = str(item.get("id") or item.get("uuid") or "").strip()
        title = str(item.get("name") or "").strip()
        if not ext_id or not title:
            return None
        url = str(item.get("url") or f"https://ats.rippling.com/{slug}/jobs/{ext_id}").strip()
        primary_loc, extra_locs, wp = cls._parse_locations(item.get("locations") or item.get("workLocations"))
        dept_obj = item.get("department") if isinstance(item.get("department"), dict) else {}
        dept = str(dept_obj.get("displayName") or dept_obj.get("name") or "").strip() or None
        payload: dict[str, Any] = {
            "rippling_slug": slug,
            "rippling_id": ext_id,
            "title": title,
            "url": url,
        }
        sources: dict[str, str] = {}
        if primary_loc:
            sources["location"] = "official_payload"
        if extra_locs:
            payload["additional_locations"] = extra_locs
            sources["additional_locations"] = "official_payload"
        if wp:
            payload["workplace_type"] = wp
            sources["workplace_type"] = "official_payload"
        if dept:
            sources["department"] = "official_payload"
        payload["structured_field_sources"] = sources
        return RawJob(ext_id, title, url, primary_loc, dept, None, payload)

    async def fetch_job_details(
        self,
        raw_jobs: list[RawJob],
        concurrency: int = 5,
        timeout: float = 25.0,
    ) -> dict[str, RawJob]:
        """Hydrate Rippling v2 posting details (description, createdOn, employmentType, payRangeDetails)."""
        if not raw_jobs:
            return {}
        sem = asyncio.Semaphore(max(1, int(concurrency or 5)))
        results: dict[str, RawJob] = {}
        headers = {
            "User-Agent": get_settings().crawler_user_agent,
            "Accept": "application/json, text/plain, */*",
        }
        async with httpx.AsyncClient(headers=headers, timeout=timeout, follow_redirects=True) as client:
            async def _fetch_one(raw: RawJob) -> None:
                ext_id = str(raw.external_job_id or "").strip()
                slug = str((raw.payload or {}).get("rippling_slug") or "").strip()
                if not ext_id or not slug:
                    return
                detail_url = f"https://api.rippling.com/platform/api/ats/v2/board/{slug}/jobs/{ext_id}"
                async with sem:
                    try:
                        resp = await client.get(detail_url)
                        if resp.status_code in (404, 410):
                            return
                        resp.raise_for_status()
                        data = resp.json()
                        if not isinstance(data, dict):
                            return
                        desc_field = data.get("description")
                        parts: list[str] = []
                        if isinstance(desc_field, dict):
                            for key in ("company", "role"):
                                chunk = _decode_official_html_text(desc_field.get(key))
                                if chunk:
                                    parts.append(chunk)
                        elif isinstance(desc_field, str):
                            chunk = _decode_official_html_text(desc_field)
                            if chunk:
                                parts.append(chunk)
                        desc = "\n\n".join(parts).strip()
                        if not desc:
                            return
                        merged = dict(raw.payload or {})
                        sources = dict(merged.get("structured_field_sources") or {})
                        posted = _normalize_iso_date(data.get("createdOn"))
                        if posted:
                            merged["date_posted"] = posted
                            sources["date_posted"] = "official_payload"
                        emp = self._normalize_employment(data.get("employmentType"))
                        if emp:
                            merged["employment_type"] = emp
                            sources["employment_type"] = "official_payload"
                        salary = self._format_pay_range(data.get("payRangeDetails"))
                        if salary:
                            merged["salary_range"] = salary
                            sources["salary_range"] = "official_payload"
                        sources["description"] = "official_description"
                        merged["structured_field_sources"] = sources
                        merged = _official_listing_payload(merged, desc)
                        results[ext_id] = RawJob(
                            ext_id,
                            str(data.get("name") or raw.title),
                            str(data.get("url") or raw.url),
                            raw.location,
                            raw.department,
                            desc,
                            merged,
                        )
                    except Exception:  # noqa: BLE001 - single posting failure must not fail board
                        return

            await asyncio.gather(*(_fetch_one(raw) for raw in raw_jobs))
        return results

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        slug = str(config.get("slug") or config.get("board_token") or "").strip()
        if not slug:
            parts = [p for p in (urlparse(source_url or "").path or "").split("/") if p]
            if parts:
                slug = parts[0]
        if not slug:
            raise ValueError("Rippling requires slug")
        page_size = min(max(int(config.get("page_size", 100)), 1), 100)
        max_pages = max(1, min(int(config.get("max_pages", self.default_max_pages)), 100))
        base_api = str(config.get("api_url") or f"https://api.rippling.com/platform/api/ats/v2/board/{slug}/jobs")
        jobs_by_id: dict[str, RawJob] = {}
        invalid = 0
        raw_count = 0
        total_items: int | None = None
        total_pages = 1
        page = 1
        while page <= total_pages and page <= max_pages:
            sep = "&" if "?" in base_api else "?"
            url = f"{base_api}{sep}page={page}&pageSize={page_size}"
            if page == 1:
                data = await self.get_json(url)
            else:
                prev_state = _CONDITIONAL.get()
                page_timeout = float(prev_state.get("timeout") or 30) if prev_state else 30.0
                token = set_conditional_get({"timeout": page_timeout})
                try:
                    data = await self.get_json(url)
                finally:
                    reset_conditional_get(token)
            if not isinstance(data, dict) or not isinstance(data.get("items"), list):
                raise ValueError(f"Rippling board {slug} did not return an items list")
            items = data["items"]
            if total_items is None and data.get("totalItems") is not None:
                try:
                    total_items = int(data["totalItems"])
                except (TypeError, ValueError):
                    total_items = None
            if data.get("totalPages") is not None:
                try:
                    total_pages = max(1, int(data["totalPages"]))
                except (TypeError, ValueError):
                    pass
            for item in items:
                if not isinstance(item, dict):
                    invalid += 1
                    continue
                raw_count += 1
                raw = self._build_listing_job(slug, source_url, item)
                if not raw or not raw.external_job_id:
                    invalid += 1
                    continue
                jobs_by_id.setdefault(raw.external_job_id, raw)
            if not items:
                break
            page += 1

        jobs = list(jobs_by_id.values())
        if not jobs:
            if raw_count == 0 and invalid == 0:
                return []
            raise ValueError(f"Rippling board {slug} returned an empty job snapshot")
        official_count = total_items if total_items is not None else len(jobs)
        duplicate = max(raw_count - len(jobs) - invalid, 0)
        for job in jobs:
            job.payload.setdefault("source_reported_count", len(jobs))
            job.payload.setdefault("source_expected_count", official_count)
            job.payload.setdefault("source_complete", page > total_pages)
            job.payload.setdefault("source_invalid_count", invalid)
            job.payload.setdefault("source_duplicate_count", duplicate)
            job.payload.setdefault("source_missing_count", max(official_count - len(jobs), 0))
            job.payload.setdefault("source_count_basis", "publisher_reported" if total_items is not None else "complete_official_list")
        return jobs


class HerpConnector(Connector):
    """U8-2: Public Japan HERP Hire board adapter with schema.org JobPosting delta hydration."""

    _CASUAL_CHAT_RE = re.compile(r"カジュアル面談|casual\s+(?:chat|talk|interview)", re.I)

    @classmethod
    def _parse_listing_anchors(cls, slug: str, html: str) -> list[tuple[str, str]]:
        pat = re.compile(
            r'<a\b[^>]*href=["\'](/v1/' + re.escape(slug) + r'/([A-Za-z0-9_-]{8,}))["\'][^>]*>(.*?)</a>',
            re.S | re.I,
        )
        seen: dict[str, str] = {}
        for _href, req_id, inner in pat.findall(html or ""):
            title = re.sub(r"\s+", " ", unescape(re.sub(r"<[^>]+>", " ", inner))).strip()
            if not req_id or not title:
                continue
            if cls._CASUAL_CHAT_RE.search(title):
                continue
            seen.setdefault(req_id, title)
        return list(seen.items())

    @staticmethod
    def _extract_jobposting_jsonld(html: str) -> dict[str, Any] | None:
        blocks = re.findall(
            r'<script[^>]*type=["\']application/ld\+json["\'][^>]*>(.*?)</script>',
            html or "",
            re.S | re.I,
        )
        for block in blocks:
            try:
                parsed = json.loads(block.strip())
            except Exception:
                continue
            candidates = parsed if isinstance(parsed, list) else [parsed]
            for obj in candidates:
                if isinstance(obj, dict) and str(obj.get("@type") or "").lower() == "jobposting":
                    return obj
        return None

    async def fetch_job_details(
        self,
        raw_jobs: list[RawJob],
        concurrency: int = 4,
        timeout: float = 20.0,
    ) -> dict[str, RawJob]:
        """Hydrate Japan HERP Hire postings via official schema.org/JobPosting JSON-LD."""
        if not raw_jobs:
            return {}
        sem = asyncio.Semaphore(max(1, int(concurrency or 4)))
        results: dict[str, RawJob] = {}
        headers = {"User-Agent": get_settings().crawler_user_agent}
        async with httpx.AsyncClient(headers=headers, timeout=timeout, follow_redirects=True) as client:
            async def _fetch_one(raw: RawJob) -> None:
                ext_id = str(raw.external_job_id or "").strip()
                if not ext_id or not raw.url:
                    return
                async with sem:
                    try:
                        resp = await client.get(raw.url)
                        if resp.status_code in (404, 410):
                            return
                        resp.raise_for_status()
                        jp = self._extract_jobposting_jsonld(resp.text)
                        if not jp:
                            return
                        desc = _decode_official_html_text(jp.get("description"))
                        if not desc:
                            return
                        primary_loc, extra_locs = TeamtailorConnector._parse_locations(jp.get("jobLocation"))
                        if not primary_loc:
                            primary_loc = raw.location or "Japan"
                        merged = dict(raw.payload or {})
                        sources = dict(merged.get("structured_field_sources") or {})
                        posted = _normalize_iso_date(jp.get("datePosted"))
                        if posted:
                            merged["date_posted"] = posted
                            sources["date_posted"] = "official_payload"
                        valid_through = _normalize_iso_date(jp.get("validThrough"))
                        if valid_through:
                            merged["valid_through"] = valid_through
                            sources["valid_through"] = "official_payload"
                        emp = TeamtailorConnector._normalize_employment(jp.get("employmentType"))
                        if emp:
                            merged["employment_type"] = emp
                            sources["employment_type"] = "official_payload"
                        if str(jp.get("jobLocationType") or "").strip().upper() == "TELECOMMUTE":
                            merged["workplace_type"] = "Remote"
                            sources["workplace_type"] = "official_payload"
                        salary = _format_jsonld_salary(jp.get("baseSalary"))
                        if salary:
                            merged["salary_range"] = salary
                            sources["salary_range"] = "official_payload"
                        if extra_locs:
                            merged["additional_locations"] = extra_locs
                            sources["additional_locations"] = "official_payload"
                        sources["location"] = "official_payload"
                        sources["description"] = "official_description"
                        merged["structured_field_sources"] = sources
                        merged = _official_listing_payload(merged, desc)
                        results[ext_id] = RawJob(
                            ext_id,
                            str(jp.get("title") or raw.title).strip(),
                            raw.url,
                            primary_loc,
                            raw.department,
                            desc,
                            merged,
                        )
                    except Exception:  # noqa: BLE001 - single disappeared posting must not fail board
                        return

            await asyncio.gather(*(_fetch_one(raw) for raw in raw_jobs))
        return results

    async def fetch(self, source_url: str, config: dict[str, Any]) -> list[RawJob]:
        slug = str(config.get("slug") or config.get("board_token") or "").strip()
        if not slug:
            parts = [p for p in (urlparse(source_url or "").path or "").split("/") if p]
            if len(parts) >= 2 and parts[0] == "v1":
                slug = parts[1]
            elif parts:
                slug = parts[0]
        if not slug:
            raise ValueError("HERP requires slug")
        board_url = str(config.get("api_url") or f"https://herp.careers/v1/{slug}")
        html = await self.get_text(board_url, accept="text/html,application/xhtml+xml,*/*")
        entries = self._parse_listing_anchors(slug, html)
        if not entries:
            if "herp.careers" in html or "<html" in html.lower():
                return []
            raise ValueError(f"HERP board {slug} did not return a valid HTML board page")
        jobs: list[RawJob] = []
        for req_id, title in entries:
            url = f"https://herp.careers/v1/{slug}/{req_id}"
            payload: dict[str, Any] = {
                "herp_slug": slug,
                "herp_id": req_id,
                "title": title,
                "url": url,
                "country": "Japan",
                "structured_field_sources": {"location": "official_payload"},
            }
            jobs.append(RawJob(req_id, title, url, "Japan", None, None, payload))
        official_count = len(jobs)
        for job in jobs:
            job.payload.setdefault("source_reported_count", official_count)
            job.payload.setdefault("source_expected_count", official_count)
            job.payload.setdefault("source_complete", True)
            job.payload.setdefault("source_invalid_count", 0)
            job.payload.setdefault("source_duplicate_count", 0)
            job.payload.setdefault("source_missing_count", 0)
            job.payload.setdefault("source_count_basis", "complete_official_list")
        return jobs


CONNECTORS: dict[str, Connector] = {
    "greenhouse": GreenhouseConnector(), "lever": LeverConnector(), "ashby": AshbyConnector(),
    "teamtailor": TeamtailorConnector(), "recruitee": RecruiteeConnector(), "breezy": BreezyConnector(),
    "personio": PersonioConnector(), "workable": WorkableConnector(), "pinpoint": PinpointConnector(),
    "rippling": RipplingConnector(), "herp": HerpConnector(),
    "goldman_sachs": GoldmanSachsConnector(), "talentbrew": TalentBrewConnector(),
    "workday": WorkdayConnector(), "smartrecruiters": SmartRecruitersConnector(), "symphony_talent": SymphonyTalentConnector(), "oracle_hcm": OracleHCMConnector(), "avature": AvatureConnector(), "beesite": BeesiteConnector(), "talent_gateway": TalentGatewayConnector(), "rss": RssConnector(), "eightfold": EightfoldConnector(), "icims": ICIMSConnector(),
    "public_feed": PublicFeedConnector(), "accenture": AccentureConnector(), "amazon": AmazonJobsConnector(), "google": GoogleCareersConnector(), "microsoft": MicrosoftCareersConnector(), "apple": AppleCareersConnector(), "meta": MetaCareersConnector(), "phenom": PhenomConnector(), "bain": BainConnector(), "mckinsey": McKinseyConnector(), "rothschild_web": RothschildWebConnector(), "sitemap": SitemapConnector(), "jibe": JibeConnector(),
    "official": OfficialConnector(), "shopify": ShopifyCareersConnector(), "ibm": IBMCareersConnector(),
    "tiktok": TikTokCareersConnector(), "successfactors": SuccessFactorsConnector(),
}


def get_connector(connector_type: str) -> Connector:
    return CONNECTORS.get(connector_type, UnsupportedConnector())
