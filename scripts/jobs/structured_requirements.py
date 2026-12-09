# -*- coding: utf-8 -*-
"""Structured requirements parser (rules-first, no LLM).

The production text has had its newlines collapsed, so the original bullets now
look like:  "- item one - item two Desirable / nice to have - item three".
This module recovers:
  1. section boundaries   (responsibilities / requirements / preferred / benefits)
  2. item boundaries      (bullets, or sentences when no bullets survive)
  3. per-job facets       (years, degree+field, skills, certifications,
                           work authorization, language, physical demands)

Everything is deterministic so it is cheap enough to run over the whole corpus.
Text splitting lives in ``structured_text``; the "is this really a
requirement?" decision lives in ``structured_quality`` (gate v1).
"""
from __future__ import annotations

import re
from typing import Any

from structured_quality import _is_garbage, apply_quality_gate, item_key
from structured_text import (  # noqa: F401 - _strip_trailing_header re-exported for tests
    _items_from_chunks,
    _items_with_provenance,
    _normalise,
    _segment_sections,
    _strip_trailing_header,
)

# --------------------------------------------------------------------- facets

_YEARS = re.compile(
    r"(\d{1,2})\s*(?:\+|plus)?\s*(?:-|to)?\s*(\d{1,2})?\s*\+?\s*years?", re.I)
_DEGREES = [
    ("phd", r"\b(?:ph\.?\s?d|doctorate|doctoral)\b"),
    ("master", r"\b(?:master'?s?|m\.?s\.?c?|mba|m\.?eng)\b"),
    ("bachelor", r"\b(?:bachelor'?s?|b\.?s\.?c?|b\.?a\.?|b\.?eng|undergraduate degree)\b"),
    ("associate", r"\b(?:associate'?s? degree|associate degree|a\.?a\.?s)\b"),
    ("high_school", r"\b(?:high school diploma|ged|secondary school)\b"),
]
_FIELD = re.compile(
    r"\b(?:degree|bachelor'?s?|master'?s?|ph\.?d|major)\s+in\s+([A-Za-z][A-Za-z ,/&()\-]{2,60})",
    re.I)

_SKILLS: dict[str, tuple[str, ...]] = {
    "python": ("python",), "java": ("java",), "javascript": ("javascript", "js"),
    "typescript": ("typescript",), "go": ("golang", "go "), "rust": ("rust",),
    "c++": ("c++", "cpp"), "c#": ("c#", ".net", "dotnet"), "ruby": ("ruby",),
    "php": ("php",), "swift": ("swift",), "kotlin": ("kotlin",), "scala": ("scala",),
    "sql": ("sql",), "nosql": ("nosql", "mongodb", "cassandra", "dynamodb"),
    "postgresql": ("postgres", "postgresql"), "mysql": ("mysql",),
    "redis": ("redis",), "kafka": ("kafka",), "spark": ("spark",),
    "airflow": ("airflow",), "dbt": ("dbt",), "snowflake": ("snowflake",),
    "aws": ("aws", "amazon web services"), "gcp": ("gcp", "google cloud"),
    "azure": ("azure",), "docker": ("docker",), "kubernetes": ("kubernetes", "k8s"),
    "terraform": ("terraform",), "jenkins": ("jenkins",), "git": ("git ", "github"),
    "react": ("react",), "angular": ("angular",), "vue": ("vue.js", "vuejs"),
    "node": ("node.js", "nodejs"), "django": ("django",), "flask": ("flask",),
    "spring": ("spring boot", "spring framework"),
    "machine_learning": ("machine learning", "ml models", "deep learning"),
    "pytorch": ("pytorch",), "tensorflow": ("tensorflow",),
    "excel": ("excel",), "tableau": ("tableau",), "power_bi": ("power bi",),
    "looker": ("looker",), "salesforce": ("salesforce",), "sap": ("sap ",),
    "jira": ("jira",), "confluence": ("confluence",),
    "figma": ("figma",), "sketch": ("sketch",),
    "seo": ("seo",), "google_analytics": ("google analytics",),
    "salesforce_crm": ("crm",), "quickbooks": ("quickbooks",),
    "autocad": ("autocad",), "solidworks": ("solidworks",),
    "clinical": ("patient care", "clinical"), "cpr": ("cpr",),
    "forklift": ("forklift",), "cdl": ("cdl",),
}

_CERT = re.compile(
    r"\b(?:certified|certification|certificate|licensed|license|accredited)\b", re.I)
_CERT_NAMED = re.compile(
    r"\b(?:PMP|CPA|CFA|CISSP|AWS Certified|Azure Certified|Scrum Master|"
    r"Six Sigma|ITIL|CPR|BLS|ACLS|RN|LPN|CNA|PE|EIT|Series 7|Series 63)\b")
_AUTH = re.compile(
    r"(authori[sz]ed to work|work authori[sz]ation|right to work|"
    r"no sponsorship|sponsorship (?:is )?(?:not )?(?:available|provided)|"
    r"will not sponsor|visa sponsorship|require sponsorship|"
    r"security clearance|citizenship|green card|h-?1b|opt\b|cpt\b)", re.I)
_LANG = re.compile(
    r"\b(?:bilingual|fluent in|proficien(?:t|cy) in)\s+"
    r"(?:English|Spanish|French|German|Mandarin|Chinese|Japanese|Korean|Portuguese|Arabic)",
    re.I)
_PHYS = re.compile(
    r"\b(?:lift|carry|stand|walk|bend|kneel|crouch|reach|climb)\w*\b.{0,40}?"
    r"\b(?:pounds|lbs|kg|hours?)\b", re.I)


def _facets(items: list[str]) -> dict[str, Any]:
    blob = " ".join(items)
    out: dict[str, Any] = {}

    mins, maxs = [], []
    for m in _YEARS.finditer(blob):
        a = int(m.group(1))
        b = int(m.group(2)) if m.group(2) else None
        if not (0 <= a <= 40):
            continue
        mins.append(a)
        if b is not None and 0 <= b <= 40:
            maxs.append(b)
    if mins:
        out["experience_min_years"] = min(mins)
    if maxs:
        out["experience_max_years"] = max(maxs)

    for level, pat in _DEGREES:
        if re.search(pat, blob, re.I):
            out["education_level"] = level
            break

    m = _FIELD.search(blob)
    if m:
        field = m.group(1).strip(" ,;/")
        field = re.sub(r"\s+", " ", field)
        if 2 < len(field) < 60:
            out["education_field"] = field

    low = blob.lower()
    skills = sorted({name for name, needles in _SKILLS.items()
                     if any(nd in low for nd in needles)})
    if skills:
        out["skills"] = skills

    certs = sorted(set(_CERT_NAMED.findall(blob)))
    if certs:
        out["certifications"] = certs[:8]
    elif _CERT.search(blob):
        out["has_certification_requirement"] = True

    auth = sorted({m.group(0).lower() for m in _AUTH.finditer(blob)})
    if auth:
        out["work_authorization"] = auth[:4]

    lang = _LANG.search(blob)
    if lang:
        out["language_requirement"] = lang.group(0).strip()

    if _PHYS.search(blob):
        out["has_physical_requirements"] = True

    return out


# ------------------------------------------------------------------ public API

SECTION_PRIORITY = ("requirements", "preferred", "responsibilities", "physical", "benefits", "unknown")
EXPOSED = ("requirements", "preferred", "responsibilities", "physical", "benefits")


def _dedupe_sections(scored: dict[str, tuple[int, str, str]]) -> dict[str, list[str]]:
    """One bullet often appears in several places. The copy that came from an
    explicit section header beats the copy that merely inherited a field name,
    which in turn beats an unlabelled description blob.

    This matters because the upstream `requirements` field contains whole pages
    of description text, so it would otherwise steal every responsibilities and
    preferred bullet it happens to contain.
    """
    out: dict[str, list[str]] = {}
    for score, kind, item in sorted(scored.values(),
                                    key=lambda v: (-v[0], SECTION_PRIORITY.index(v[1]))):
        out.setdefault(kind, []).append(item)
    return out


# A bullet that labels itself as optional is a preferred item even when the
# posting has no "nice to have" section (many feeds fold everything into one
# requirements blob). Keep the markers narrow so hard requirements never move:
# only explicit "this is optional" wording counts, never the word "preferred"
# on its own.
_OPTIONAL_ITEM = re.compile(
    r"(\(\s*(?:nice[- ]to[- ]have|preferred|desirable|a plus|an advantage|bonus|"
    r"not required|optional)\s*\)"
    r"|\b(?:nice[- ]to[- ]have|bonus points?"
    r"|preferred but not required|not required[, ]+but (?:preferred|desired|helpful)"
    r"|(?:is|would be) (?:a|an) (?:plus|advantage|bonus)"
    r"|is (?:desirable|preferred|helpful but not required))\b)",
    re.IGNORECASE,
)
_OPTIONAL_MIN_LEN = 15


def _promote_optional_requirements(sections: dict[str, list[str]]) -> None:
    """Move self-labelled optional bullets from `requirements` to `preferred`.

    Metrics in BACKLOG (JOB-02) count a job as having preferred requirements when
    that section is non-empty; a job whose optional bullets live in the general
    requirements blob is mis-bucketed, not missing data. Strictly a re-label: the
    item text is unchanged, and items without an explicit optional marker stay
    where they are.
    """
    requirements = sections.get("requirements")
    if not requirements:
        return
    keep: list[str] = []
    promoted: list[str] = []
    for item in requirements:
        if len(item.strip()) >= _OPTIONAL_MIN_LEN and _OPTIONAL_ITEM.search(item):
            promoted.append(item)
        else:
            keep.append(item)
    if not promoted:
        return
    sections["requirements"] = keep
    if not keep:
        sections.pop("requirements", None)
    sections.setdefault("preferred", []).extend(promoted)


def parse_job(description: str, requirements: str = "", responsibilities: str = "",
              nice_to_have: str = "", company: str = "") -> dict[str, Any]:
    """Parse one job. Prefers the dedicated fields, falls back to description.

    ``company`` is used only by the gate's company-intro rule, which compares an
    item against the opening of the description after removing the company name.
    """
    # key -> (evidence score, section kind, item text)
    scored: dict[str, tuple[int, str, str]] = {}
    # key -> provenance used by the quality gate
    evidence: dict[str, dict[str, bool]] = {}

    def add(items: list[tuple[str, bool]], target: str, score: int, header: bool) -> None:
        for it, from_structure in items:
            key = item_key(it)
            if not key:
                continue
            prev = scored.get(key)
            if prev is None or score > prev[0]:
                scored[key] = (score, target, it)
                evidence[key] = {"structure": from_structure, "header": header}

    for kind, raw, cap in (
        ("responsibilities", responsibilities, 20),
        ("requirements", requirements, 25),
        ("preferred", nice_to_have, 15),
        ("unknown", description, 15),
    ):
        if not raw or _is_garbage(raw):
            continue
        segs = _segment_sections(_normalise(raw))
        for seg_kind, chunks in segs:
            items = _items_with_provenance(chunks)
            if not items:
                continue
            if seg_kind != "unknown":
                # an explicit header in the source beats the field we read it from
                add(items[:cap], seg_kind, 2, True)
            else:
                add(items[:cap], kind, 1 if kind != "unknown" else 0, False)

    # description contributes to requirements only when the dedicated field missed
    if (len([v for v in scored.values() if v[1] == "requirements"]) < 3
            and description and not _is_garbage(description)):
        segs = _segment_sections(_normalise(description))
        for seg_kind, chunks in segs:
            if seg_kind in ("requirements", "unknown"):
                items = _items_with_provenance(chunks)
                add(items[:25], "requirements", 1, seg_kind != "unknown")

    sections = _dedupe_sections(scored)
    _promote_optional_requirements(sections)

    exposed = {k: v for k, v in sections.items() if k in EXPOSED and v}
    # If the dedicated fields were useless, the description's unclassified prose
    # is the only material there is - better than showing nothing. Gate v1 still
    # decides below whether that prose is allowed to masquerade as requirements.
    if sum(len(v) for v in exposed.values()) < 4:
        fallback = sections.get("unknown", [])
        if fallback:
            exposed.setdefault("requirements", []).extend(fallback[:10])

    quality = apply_quality_gate(exposed, evidence, description=description,
                                 company=company)
    # Facets keep their pre-gate inputs (including unclassified prose, as before)
    # minus any section the gate rejected; an all-dropped payload reports no
    # facets at all so the UI falls back to the raw description.
    all_items = [it for k in SECTION_PRIORITY for it in sections.get(k, [])
                 if k not in quality["dropped"]]
    facets = _facets(all_items) if exposed and all_items else {}

    return {
        "sections": exposed,
        "facets": facets,
        "item_count": sum(len(v) for v in exposed.values()),
        "section_count": len(exposed),
        "quality": quality,
    }
