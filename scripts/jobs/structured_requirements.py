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
"""
from __future__ import annotations

import html
import re
import unicodedata
from typing import Any

# ---------------------------------------------------------------- normalisation

_ENTITIES = re.compile(r"&[a-zA-Z]+;|&#\d+;")
_DASHES = "\u2010\u2011\u2012\u2013\u2014\u2015\u2212"
_BULLETS = "\u2022\u2023\u25cf\u25aa\u25e6\u2043\u2219\u00b7*"

_HEADER_RULES: list[tuple[str, tuple[str, ...]]] = [
    ("preferred", (
        "preferred qualifications", "preferred qualification", "preferred skills",
        "preferred experience", "preferred", "desirable", "desired",
        "nice to have", "nice-to-have", "bonus points", "bonus", "plus",
        "great to have", "good to have", "ideally",
    )),
    ("requirements", (
        "requirements", "requirement", "qualifications", "qualification",
        "minimum qualifications", "basic qualifications", "minimum requirements",
        "what you'll bring", "what you will bring", "what you bring",
        "who you are", "about you", "what we're looking for", "what we are looking for",
        "what we look for", "we're looking for", "we are looking for",
        "must have", "must-have", "you will need", "you'll need", "you need",
        "skills", "skills and experience", "experience and skills",
        "education and experience", "key skills", "required skills",
        "essential", "essential skills", "the ideal candidate",
        "requirements and qualifications", "your background",
        "what you'll need", "what you will need", "about the ideal candidate",
    )),
    ("responsibilities", (
        "responsibilities", "responsibility", "key responsibilities",
        "duties", "key duties", "what you'll do", "what you will do",
        "what you do", "the role", "about the role", "role description",
        "job description", "day to day", "day-to-day", "your day to day",
        "your impact", "what you'll be doing", "what you will be doing",
        "in this role", "the opportunity", "position summary", "job summary",
        "overview", "about this role", "primary responsibilities",
        "essential duties", "main duties", "responsibilities include",
    )),
    ("benefits", (
        "what we offer", "what we can offer you", "benefits", "perks",
        "compensation", "why join us", "why work with us", "we offer",
        "our benefits", "what you'll get", "total rewards",
    )),
    ("physical", (
        "physical requirements", "physical demands", "working conditions",
        "work environment", "physical abilities",
    )),
]

_HEADER_LOOKUP: dict[str, str] = {}
for _kind, _phrases in _HEADER_RULES:
    for _p in _phrases:
        _HEADER_LOOKUP[_p] = _kind


def _normalise(text: str) -> str:
    text = html.unescape(text or "")
    text = _ENTITIES.sub(" ", text)
    text = unicodedata.normalize("NFKC", text)
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    for ch in _DASHES:
        text = text.replace(ch, "-")
    for ch in _BULLETS:
        text = text.replace(ch, "-")
    text = re.sub(r"[ \t\u00a0]+", " ", text)
    # A bullet that lost only its newline still has " - " in front of it.
    text = re.sub(r"\s+-\s+", " - ", text)
    return text.strip()


_ITEM_START = re.compile(r"\s+-\s+(?=[A-Z0-9(\"'\u2018\u201c])")
_SENT_SPLIT = re.compile(r"(?<=[.!?])\s+(?=[A-Z])")


def _split_inline_items(text: str) -> list[str]:
    """Turn the recovered ' - a - b - c' line into individual items."""
    text = text.strip()
    if text.startswith("- "):
        text = text[2:]
    parts = _ITEM_START.split(" " + text)
    return [p.strip() for p in parts if p.strip()]


def _header_at_start(line: str) -> tuple[str, str] | None:
    """Return (kind, remainder) if this line starts with a section header."""
    stripped = line.lstrip("- ").strip()
    low = stripped.lower()
    for phrase, kind in sorted(_HEADER_LOOKUP.items(), key=lambda x: -len(x[0])):
        if low.startswith(phrase):
            rest = low[len(phrase):]
            # the header must be followed by a boundary, not be part of a word
            if rest == "" or rest[0] in " :-\n" or rest.lstrip().startswith(("-", ":")):
                return kind, stripped[len(phrase):].lstrip(" :-")
    return None


# Headers are often chained: "Desirable / nice to have", "Benefits and perks".
_COMBINED = re.compile(
    r"\s*/\s*|\s+and\s+|\s*&\s*", re.I)


def _strip_trailing_header(text: str) -> str:
    """Remove a header phrase that ended up at the tail of the previous item, e.g.
    '...meet deadlines Desirable / nice to have' -> '...meet deadlines'."""
    changed = True
    while changed:
        changed = False
        low = text.lower().rstrip(" /&,")
        for phrase in sorted(_HEADER_LOOKUP, key=len, reverse=True):
            if low.endswith(" " + phrase) or low.endswith(phrase):
                cut = text.lower().rindex(phrase)
                actual = text[cut:cut + len(phrase)]
                head = text[:cut].rstrip()
                # 'in line with manufacturer requirements' is prose, not a header
                title_cased = actual[:1].isupper() or actual.isupper()
                # ...but inside a header chain ("Desirable / nice to have") a
                # lowercase component is still a header.
                chained = head.endswith(("/", "&", " and"))
                if not (title_cased or chained):
                    break
                head = head.rstrip(" /&,-:")
                if len(head) >= 15:
                    text = head
                    changed = True
                break
    return text


def _segment_sections(text: str) -> list[tuple[str, list[str]]]:
    """Split into (section_kind, raw_chunks)."""
    lines = [l for l in text.split("\n") if l.strip()]
    sections: list[tuple[str, list[str]]] = []
    current_kind = "unknown"
    current: list[str] = []

    def flush() -> None:
        nonlocal current, current_kind
        if current:
            sections.append((current_kind, current))
        current = []

    for line in lines:
        hit = _header_at_start(line)
        if hit:
            kind, rest = hit
            flush()
            current_kind = kind
            if rest.strip():
                current.append(rest.strip())
            continue
        # a header can also hide mid-line after the newlines were collapsed
        emitted = False
        for phrase, kind in sorted(_HEADER_LOOKUP.items(), key=lambda x: -len(x[0])):
            idx = line.lower().find(" " + phrase)
            if idx > 40:
                before, after = line[:idx], line[idx + len(phrase) + 1:]
                # Real headers are title-cased or SHOUTED; a lowercase hit such as
                # "in line with manufacturer requirements -" is ordinary prose.
                actual = line[idx + 1:idx + 1 + len(phrase)]
                if not (actual[:1].isupper() or actual.isupper()):
                    continue
                if before.strip():
                    current.append(before.strip())
                flush()
                current_kind = kind
                if after.strip():
                    current.append(after.strip())
                emitted = True
                break
        if not emitted:
            current.append(line)
    flush()
    return sections


# Run-on recovery: some boards lost every bullet, leaving one giant "sentence".
# Split before words that almost always begin a requirement bullet.
_RUNON = re.compile(
    r"(?<=[a-z0-9\)\.])\s+(?=(?:Experience|Experienced|Ability|Able to|Knowledge|"
    r"Strong|Excellent|Proven|Demonstrated|Must|Minimum|Bachelor|Master|Ph\.?D|"
    r"You have|You will|At least|Familiarity|Familiar with|Proficien|Prior|"
    r"Previous|Advanced|Solid|Working knowledge|Skilled|Certified|Current|Valid|"
    r"Outstanding|Effective|Willing|Comfortable|Understanding|Background|"
    r"Degree|Track record|Hands-on|Deep|Good|\d{1,2}\+?\s*years|"
    r"BA/BS|B\.?A\.?/B\.?S\.?|BS/BA|Bachelor'?s?|Master'?s?|MBA|Ph\.?D)\b)")

_NOISE = re.compile(
    r"(we'?d love to hear|please apply|apply today|click here|equal opportunit|"
    r"if you'?re looking for|we are an equal|all qualified applicants|"
    r"no agencies|this job description represents|we value moving quickly|"
    r"job application for|are you (?:a|an|looking)|do you (?:have|want)|"
    r"want to (?:join|be part)|ready to (?:join|apply))",
    re.I)


def _split_runon(item: str) -> list[str]:
    if len(item) < 180:
        return [item]
    parts = [p.strip() for p in _RUNON.split(item) if p.strip()]
    return [p for p in parts if p]


def _items_from_chunks(chunks: list[str]) -> list[str]:
    items: list[str] = []
    for chunk in chunks:
        for piece in _split_inline_items(chunk):
            if len(piece) < 3:
                continue
            # no bullets survived -> fall back to sentence splitting
            sentences = [s.strip() for s in _SENT_SPLIT.split(piece)]
            for s in sentences:
                if len(s) >= 15:
                    items.extend(_split_runon(s))
    cleaned = []
    seen = set()
    for it in items:
        it = re.sub(r"^[-:\s]+", "", it).strip()
        it = _strip_trailing_header(it)
        it = re.sub(r"\s+", " ", it)
        if len(it) < 12 or len(it) > 450:
            continue
        first = it[0]
        # a bullet that starts mid-sentence is a broken fragment, not a requirement
        if first.isalpha() and not first.isupper():
            continue
        if _NOISE.search(it):
            continue
        key = re.sub(r"[^a-z0-9]+", "", it.lower())[:120]
        if key in seen:
            continue
        seen.add(key)
        cleaned.append(it)
    return cleaned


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


def parse_job(description: str, requirements: str = "", responsibilities: str = "",
              nice_to_have: str = "") -> dict[str, Any]:
    """Parse one job. Prefers the dedicated fields, falls back to description."""
    # key -> (evidence score, section kind, item text)
    scored: dict[str, tuple[int, str, str]] = {}

    def add(items: list[str], target: str, score: int) -> None:
        for it in items:
            key = re.sub(r"[^a-z0-9]+", "", it.lower())[:120]
            if not key:
                continue
            prev = scored.get(key)
            if prev is None or score > prev[0]:
                scored[key] = (score, target, it)

    for kind, raw, cap in (
        ("responsibilities", responsibilities, 20),
        ("requirements", requirements, 25),
        ("preferred", nice_to_have, 15),
        ("unknown", description, 15),
    ):
        if not raw:
            continue
        segs = _segment_sections(_normalise(raw))
        for seg_kind, chunks in segs:
            items = _items_from_chunks(chunks)
            if not items:
                continue
            if seg_kind != "unknown":
                # an explicit header in the source beats the field we read it from
                add(items[:cap], seg_kind, 2)
            else:
                add(items[:cap], kind, 1 if kind != "unknown" else 0)

    # description contributes to requirements only when the dedicated field missed
    if len([v for v in scored.values() if v[1] == "requirements"]) < 3 and description:
        segs = _segment_sections(_normalise(description))
        for seg_kind, chunks in segs:
            if seg_kind in ("requirements", "unknown"):
                items = _items_from_chunks(chunks)
                add(items[:25], "requirements", 1)

    sections = _dedupe_sections(scored)
    all_items = [it for k in SECTION_PRIORITY for it in sections.get(k, [])]

    exposed = {k: v for k, v in sections.items() if k in EXPOSED and v}
    # If the dedicated fields were useless, the description's unclassified prose
    # is the only material there is - better than showing nothing.
    if sum(len(v) for v in exposed.values()) < 4:
        fallback = sections.get("unknown", [])
        if fallback:
            bucket = exposed.setdefault("requirements", [])
            bucket.extend(fallback[:10])

    return {
        "sections": exposed,
        "facets": _facets(all_items),
        "item_count": sum(len(v) for v in exposed.values()),
        "section_count": len(exposed),
    }
