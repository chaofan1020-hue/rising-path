# -*- coding: utf-8 -*-
"""Text pipeline for the structured-requirements parser.

Pure functions: normalise a collapsed JD blob, recover section boundaries from
explicit header phrases, and carve items out of bullets / numbered lists /
sentences. Split out of ``structured_requirements.py`` so each module stays
small enough to review; parsing behaviour is unchanged.

The one addition is ``_items_with_provenance``: every item now reports whether
it came from an explicit bullet/numbered list ("structure") or from plain prose
that the sentence splitter carved up. The quality gate needs that distinction.
"""
from __future__ import annotations

import html
import re
import unicodedata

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


_ITEM_START = re.compile(r"\s+-\s+(?=[^\s])")
_SENT_SPLIT = re.compile(r"(?<=[.!?])\s+(?=[A-Z])")

# "1. Foo 2. Bar" - a numbered list that survived the newline collapse. We do
# not split on it (the item text stays as published); it only counts as
# structure evidence for the quality gate.
_NUMBERED = re.compile(r"(?:^|[\s;:])\d{1,2}[.)]\s+[A-Z0-9]")


def _chunk_has_bullet(chunk: str) -> bool:
    """Explicit bullet, as opposed to an inline numbered list."""
    return chunk.strip().startswith("-") or " - " in " " + chunk


def _chunk_has_structure(chunk: str) -> bool:
    return _chunk_has_bullet(chunk) or bool(_NUMBERED.search(chunk))


def _split_inline_items(text: str) -> list[str]:
    """Turn the recovered ' - a - b - c' line into individual items."""
    text = text.strip()
    if text.startswith("- "):
        text = text[2:]
    parts = _ITEM_START.split(" " + text)
    return [p.strip() for p in parts if p.strip()]


_HEADER_PHRASES = sorted(_HEADER_LOOKUP.items(), key=lambda kv: -len(kv[0]))

_COLON_HEADER_MAX = 90

# Section names that only count when they are a whole line ending in ':'
# ("You should:" never appears that way in mid-sentence prose, so it is safe
# here even though it is too generic for the inline header scan).
_COLON_ONLY_HEADERS: tuple[tuple[str, str], ...] = (
    ("you should", "requirements"),
    ("you will need", "requirements"),
)
_COLON_PHRASES = sorted(
    [*_HEADER_PHRASES, *_COLON_ONLY_HEADERS], key=lambda kv: -len(kv[0]))


def _whole_line_header(line: str) -> tuple[int, int, str] | None:
    """A line that is nothing but a section name ending in ':' is a header even
    when the phrase is lowercase.

    Common real cases the title-case heuristic missed: 'Job responsibilities:',
    'Required qualifications, skills and capabilities:', 'What you'll need:'.
    The line cap keeps colon-ended prose sentences out; the phrase must match on
    word boundaries, so 'in line with manufacturer requirements:' (unlikely as a
    line of its own) is the only style of false positive left.
    """
    stripped = line.strip()
    if len(stripped) > _COLON_HEADER_MAX or not stripped.endswith(":"):
        return None
    low = stripped.lower()
    for phrase, kind in _COLON_PHRASES:
        i = low.find(phrase)
        if i < 0:
            continue
        end = i + len(phrase)
        if i > 0 and low[i - 1].isalnum():
            continue
        if end < len(low) and low[end].isalnum():
            continue
        return (0, len(line), kind)
    return None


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
    whole = _whole_line_header(line)
    if whole is not None:
        return [whole]
    found: list[tuple[int, int, str]] = []
    # "You should: ..." with the colon inline - unambiguous enough to treat as
    # a header, but too generic to put in the phrase table used by
    # _strip_trailing_header (which would eat "...what you should" tails).
    for phrase, kind in _COLON_ONLY_HEADERS:
        needle = phrase + ":"
        start = 0
        while True:
            i = low.find(needle, start)
            if i < 0:
                break
            start = i + 1
            if i == 0 or not low[i - 1].isalnum():
                found.append((i, i + len(phrase), kind))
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


def _items_with_provenance(chunks: list[str]) -> list[tuple[str, bool]]:
    """Turn raw chunks into (clean item, from_explicit_structure) pairs.

    Provenance matters here. An item carved out of an explicit bullet may start in
    lowercase ("ideally 1-3 years of branch operations experience") and is still a
    real requirement. An item carved out of unbulleted prose by sentence splitting
    only counts when it starts like a sentence - otherwise it is the tail of the
    sentence before it. The lowercase-start test therefore applies to prose only.
    """
    items: list[tuple[str, bool, bool]] = []
    for chunk in chunks:
        bullet = _chunk_has_bullet(chunk)
        structured = bullet or bool(_NUMBERED.search(chunk))
        for piece in _split_inline_items(chunk):
            if len(piece) < 3:
                continue
            sentences = [s.strip() for s in _SENT_SPLIT.split(piece)]
            for s in sentences:
                if len(s) >= 15:
                    for part in _split_runon(s):
                        items.append((part, structured, bullet))
    cleaned: list[tuple[str, bool]] = []
    seen = set()
    for it, from_structure, from_bullet in items:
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
        cleaned.append((it, from_structure))
    return cleaned


def _items_from_chunks(chunks: list[str]) -> list[str]:
    """Item texts only - kept for callers that do not care about provenance."""
    return [item for item, _ in _items_with_provenance(chunks)]
