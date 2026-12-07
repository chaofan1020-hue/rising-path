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
        "desirable qualifications", "additional qualifications",
        "other qualifications", "desired skills", "nice to have", "nice-to-have",
        "bonus points", "bonus points if you have", "bonus", "plus",
        "great to have", "good to have", "ideally", "what sets you apart",
        "you might also have", "you may also have", "even better if",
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


_QMARK_BULLET = re.compile(r"(?:(?<=\s)|^)\?(?=\s)")
# Some feeds lost every bullet to a lossy transcode and now look like
# "? item one ? item two". A real question mark is attached to its word, never
# surrounded by spaces, so a space-delimited "?" is a corrupted bullet.
_GARBAGE = re.compile(r"^[\s?\-*.,;:/\\|_'\"()\[\]0-9]*$")


def _normalise(text: str) -> str:
    text = html.unescape(text or "")
    text = _ENTITIES.sub(" ", text)
    text = unicodedata.normalize("NFKC", text)
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    # curly quotes defeat every ASCII regex below, so flatten them first
    text = (text.replace("\u2019", "'").replace("\u2018", "'")
                .replace("\u201c", '"').replace("\u201d", '"')
                .replace("\u2026", "..."))
    text = _QMARK_BULLET.sub("-", text)
    for ch in _DASHES:
        text = text.replace(ch, "-")
    for ch in _BULLETS:
        text = text.replace(ch, "-")
    text = re.sub(r"[ \t\u00a0]+", " ", text)
    # A bullet that lost only its newline still has " - " in front of it.
    text = re.sub(r"\s+-\s+", " - ", text)
    return text.strip()


def _is_garbage(text: str) -> bool:
    """True when a field is nothing but punctuation / mojibake.

    A handful of feeds deliver text that was mangled beyond recovery
    ("?????? ?????? Welo Data ..."). Parsing it would emit a wall of question
    marks, so those rows are stored as empty and the UI falls back to the raw
    field instead.
    """
    body = text.strip()
    if len(body) < 40:
        return False
    qmarks = body.count("?")
    if qmarks / len(body) > 0.25:
        return True
    if _GARBAGE.match(body):
        return True
    return False


_ITEM_START = re.compile(r"\s+-\s+(?=[^\s])")
_SENT_SPLIT = re.compile(r"(?<=[.!?])\s+(?=[A-Z])")


def _split_inline_items(text: str) -> list[str]:
    """Turn the recovered ' - a - b - c' line into individual items."""
    text = text.strip()
    if text.startswith("- "):
        text = text[2:]
    parts = _ITEM_START.split(" " + text)
    return [p.strip() for p in parts if p.strip()]


_HEADER_PHRASES = sorted(_HEADER_LOOKUP.items(), key=lambda kv: -len(kv[0]))


def _strip_trailing_header(text: str) -> str:
    """Remove a header phrase stuck to the tail of an item, e.g.
    '...meet deadlines Desirable / nice to have' -> '...meet deadlines'.

    Section splitting now handles most of these positionally; this is the safety
    net for a header that follows text with no separator at all.
    """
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


def _header_candidates(line: str) -> list[tuple[int, int, str]]:
    """Return (start, end, kind) for every plausible header occurrence in a line.

    The upstream export collapses newlines, so a header can sit at the very front
    of the blob, in the middle of a paragraph, or immediately after an opening
    quote or a bullet dash. Scanning every occurrence by position replaces the old
    "looks far enough into the line" heuristic, which missed headers sitting at
    index < 40 and therefore emitted them as requirement bullets.
    """
    low = line.lower()
    found: list[tuple[int, int, str]] = []
    for phrase, kind in _HEADER_PHRASES:
        start = 0
        while True:
            i = low.find(phrase, start)
            if i < 0:
                break
            start = i + 1
            if i > 0 and low[i - 1].isalnum():
                continue
            end = i + len(phrase)
            if end < len(low) and low[end].isalnum():
                continue
            actual = line[i:end]
            prev = line[:i].rstrip(" \t\"'(-")
            # 'in line with manufacturer requirements' is prose, not a header;
            # 'Desirable / nice to have' is a chain whose tail is lowercase.
            chained = prev.endswith(("/", "&", " and"))
            if not (actual[:1].isupper() or actual.isupper() or chained):
                continue
            found.append((i, end, kind))
    found.sort(key=lambda t: (t[0], -t[1]))
    dedup: list[tuple[int, int, str]] = []
    last_end = -1
    for s, e, k in found:
        if s < last_end:
            continue
        dedup.append((s, e, k))
        last_end = e
    return dedup


def _segment_sections(text: str) -> list[tuple[str, list[str]]]:
    """Split into (section_kind, raw_chunks) using positional header scans."""
    lines = [l for l in text.split("\n") if l.strip()]
    sections: list[tuple[str, list[str]]] = []
    current_kind = "unknown"
    current: list[str] = []

    def flush() -> None:
        nonlocal current
        if current:
            sections.append((current_kind, current))
        current = []

    for line in lines:
        cands = _header_candidates(line)
        if not cands:
            current.append(line)
            continue
        pos = 0
        for s, e, kind in cands:
            before = line[pos:s].strip(" \t-\"'.,;:")
            if before:
                current.append(before)
            flush()
            current_kind = kind
            pos = e
        tail = line[pos:].strip(" \t-\"'.,;:")
        if tail:
            current.append(tail)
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

# Legal / EEO / recruiter notices get glued into the requirements block by most
# ATS exports. They are not requirements and crowd out real ones. Match on EEO
# *context* rather than on words like "citizenship" or "age", which are genuine
# requirements ("US citizenship required", "must be 21 or older").
_LEGAL = re.compile(
    r"(unsolicited resume|search firm|search-firm|recruit(?:er|ment) agenc|"
    r"staffing agenc|we (?:will )?(?:not )?pay any fee|"
    r"official communication will come from|will come from an? @|"
    r"regardless of (?:race|color|colour|religion|sex|gender|age|disability)|"
    r"without regard to (?:race|color|colour|religion|sex|gender|age|disability)|"
    r"we (?:don'?t|do not|does not) regard|"
    r"equal opportunit|affirmative action|"
    r"\beeo\b|committed to (?:a )?(?:diverse|diversity|inclusion)|"
    r"value diversity|deemed to (?:accept|have accepted)|"
    r"regardless of any other|"
    r"privacy (?:policy|notice)|terms (?:and|&) conditions|"
    r"(?:special need|requires?) accommodation|reasonable accommodation|"
    r"need (?:any )?accommodations?|recruiting contact|"
    r"accommodation(?:s)? (?:are|is) available|"
    r"e-?verify|pay (?:range|transparency)|candidate (?:privacy|data)|"
    r"submitting your (?:application|resume))",
    re.I)


# A header split can slice a sentence in half, leaving "... physical demands and".
# Items that end on a conjunction or preposition are not readable requirements.
_INCOMPLETE = re.compile(
    r"\b(?:and|or|the|a|an|of|to|for|with|in|on|at|by|as|that|which|is|are|be|"
    r"will|shall|such|including|e\.g|i\.e)\s*$",
    re.I)


def _split_runon(item: str) -> list[str]:
    if len(item) < 180:
        return [item]
    parts = [p.strip() for p in _RUNON.split(item) if p.strip()]
    return [p for p in parts if p]


def _items_from_chunks(chunks: list[str]) -> list[str]:
    """Turn raw chunks into clean items.

    Provenance matters here. An item carved out of an explicit bullet may start in
    lowercase ("ideally 1-3 years of branch operations experience") and is still a
    real requirement. An item carved out of unbulleted prose by sentence splitting
    only counts when it starts like a sentence - otherwise it is the tail of the
    sentence before it. The lowercase-start test therefore applies to prose only.
    """
    items: list[tuple[str, bool]] = []
    for chunk in chunks:
        had_bullet = chunk.strip().startswith("-") or " - " in " " + chunk
        for piece in _split_inline_items(chunk):
            if len(piece) < 3:
                continue
            sentences = [s.strip() for s in _SENT_SPLIT.split(piece)]
            for s in sentences:
                if len(s) >= 15:
                    for part in _split_runon(s):
                        items.append((part, had_bullet))
    cleaned = []
    seen = set()
    for it, from_bullet in items:
        it = re.sub(r"^[-:\s]+", "", it).strip()
        it = _strip_trailing_header(it)
        it = re.sub(r"\s+", " ", it)
        if len(it) < 12 or len(it) > 450:
            continue
        first = it[0]
        # prose split mid-sentence leaves a lowercase fragment; a bullet does not
        if not from_bullet and first.isalpha() and not first.isupper():
            continue
        if _NOISE.search(it) or _LEGAL.search(it):
            continue
        if _INCOMPLETE.search(it):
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
        if not raw or _is_garbage(raw):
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
    if (len([v for v in scored.values() if v[1] == "requirements"]) < 3
            and description and not _is_garbage(description)):
        segs = _segment_sections(_normalise(description))
        for seg_kind, chunks in segs:
            if seg_kind in ("requirements", "unknown"):
                items = _items_from_chunks(chunks)
                add(items[:25], "requirements", 1)

    sections = _dedupe_sections(scored)
    _promote_optional_requirements(sections)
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
