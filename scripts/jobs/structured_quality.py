# -*- coding: utf-8 -*-
"""Quality gate for the structured-requirements parser (gate v1.1).

The gate can only remove items, never add one: it exists to stop the
deterministic splitter from presenting company intros, benefits lists, section
labels and duty prose as *requirements* (production example: job 683544, Meta,
where 6 company-description sentences were stored as six requirements).

Two layers.

**Section layer** (v1), both signals required for ``requirements``:

1. structure - the source had an explicit section header, a bullet (the
   upstream export collapses bullets to `` - ``) or a numbered list. A
   requirements section carved out of undifferentiated prose is dropped,
   *unless* it is unmistakably a recovered list (>= 3 items with >= 2/3
   carrying requirement cues) - that keeps feeds that lost every bullet.
2. semantics - at least 1/3 of the items carry a requirement cue word.

``preferred`` uses the same structure test plus the preferred cue set
(plus/bonus/preferred/nice to have/...) - except that an explicit
"Preferred qualifications" header is itself the semantic signal.

``responsibilities`` is deliberately untouched: duty sentences routinely have
no cue word and prose is how most boards publish them.

**Item layer** (v1.1), for sections that pass the section layer but still carry
individual junk lines:

a. ``company_intro`` - the item repeats the opening sentences of the
   description (normalised containment, or >= 80% of the item is one common
   block with the sentence after the company name is removed).
b. ``label_fragment`` - header/label residue: an item that *is* a paragraph
   label ("General Summary", "Our stack: React Native"), an item ending in ':'
   under 60 chars, or an item that starts with ',' / ';' / "and " (a sentence
   tail the splitter cut loose).
c. ``short_fragment`` - under 25 chars, no verb, and reads as a tail: it starts
   lowercase, ends on a conjunction/preposition/punctuation, or has no real
   words left ("(P25840_3552621)").

An item is only removed when it carries **no** requirement cue for its section.
That guard is what keeps legitimate terse bullets ("Python, SQL, Spark",
"Redux + TanStack Query", "Machine learning") alive: they have no cue, so they
are never touched by rule c because they are noun phrases, not sentence tails.

Dropped sections and removed items are reported in ``payload["quality"]`` so an
auditor can tell "nothing was parsed" from "parsed and rejected", and the
repair script only allows an item-count downgrade when this block says the gate
removed something.
"""
from __future__ import annotations

import re
from collections import Counter
from difflib import SequenceMatcher
from typing import Any

GATE_VERSION = "v1.1"
MIN_CUE_RATIO = 1 / 3
RECOVERED_CUE_RATIO = 2 / 3
RECOVERED_MIN_ITEMS = 3

_REQ_CUE = re.compile(
    r"\b(?:years?|degree|bachelor'?s?|master'?s?|ph\.?d|doctorate|experience|"
    r"proficien\w*|familiar\w*|knowledge|abilit(?:y|ies)|able to|expertise|"
    r"understanding|background|major|gpa|certif\w*|licen[cs]e|fluent|fluency|"
    r"required|requires?|skills?|demonstrated|track record|hands-on)\b",
    re.I,
)

_PREF_CUE = re.compile(
    r"(?:\b(?:plus|bonus|preferred|desirable|advantage|ideally|helpful)\b|"
    r"nice[- ]to[- ]have|good to have|great to have|a plus)",
    re.I,
)

_CUES = {"requirements": _REQ_CUE, "preferred": _PREF_CUE}

_GARBAGE = re.compile(r"^[\s?\-*.,;:/\\|_'\"()\[\]0-9]*$")


def _is_garbage(text: str) -> bool:
    """True when a field is nothing but punctuation / mojibake.

    A handful of feeds deliver text that was mangled beyond recovery
    ("?????? ?????? Welo Data ..."). Parsing it would emit a wall of question
    marks, so the caller skips the field and the UI falls back to the raw text.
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


def item_key(text: str) -> str:
    """Dedupe/evidence key - must match the parser's own item key."""
    return re.sub(r"[^a-z0-9]+", "", text.lower())[:120]


# ------------------------------------------------------------- item rules (v1.1)

# A "prose sentence" opening, as opposed to an opening that is itself a list of
# skills/tools. Only prose openings are compared against items: a description
# that starts with "Python, Go, Kubernetes" must not turn those into intros.
_INTRO_PROSE = re.compile(
    r"\b(?:is|are|was|were|has|have|had|we|our|us|company|founded|builds?|"
    r"helps?|connects?|provides?|offers?|speciali[sz]es?|mission|empowers?|"
    r"enables?|partners?|develops?|delivers?)\b",
    re.I,
)
_SENT_SPLIT = re.compile(r"(?<=[.!?])\s+")
_INTRO_CHARS = 600
_INTRO_SENTENCES = 5
_INTRO_MIN_ITEM = 25          # normalised chars; short skill bullets are exempt
_INTRO_BLOCK_RATIO = 0.8

_LABEL_START = re.compile(
    r"^(?:general summary|summary|about us|about the company|our stack|tech stack|"
    r"benefits|what we offer|additional information|other & additional)\b"
    r"\s*(?::.*)?$",
    re.I,
)
_LEAD_PUNCT = re.compile(r"^\s*[,;]")
_LEAD_AND = re.compile(r"^\s*and\b", re.I)
# "About Motorway." - a paragraph label that names the company rather than the
# section, so the fixed label list cannot cover it. Four words max keeps prose
# ("About 5 years of experience ...") out; the cue guard covers the rest.
_ABOUT_LABEL = re.compile(r"^about\s+(?:[A-Za-z0-9&.'-]+\s*){1,3}$", re.I)
_TRAILING_TAIL = re.compile(
    r"(?:,|;|&|/|-|\band|\bor|\bwith|\bto|\bfor|\bof)$", re.I)

_SHORT_ITEM_MAX = 25
_VERB_HINT = re.compile(
    r"\b(?:is|are|was|were|be|been|has|have|had|do|does|did|you|we|they|must|"
    r"should|can|could|will|would|may|might|need|needs|required?|prefer\w*|"
    r"able|ability|know\w*|work\w*|build\w*|develop\w*|manage\w*|lead\w*|"
    r"write|speak\w*|use|using|apply|join|thrive|enjoy|hold|possess|obtain|"
    r"maintain|travel|relocate|bring)\b",
    re.I,
)


def _words(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (text or "").lower()).strip()


def _strip_company(text: str, company: str) -> str:
    if not company:
        return text
    out = re.sub(re.escape(company), " ", text, flags=re.I)
    out = re.sub(r"\b(?:inc|ltd|limited|llc|plc|gmbh|corp|corporation|co)\b\.?",
                 " ", out, flags=re.I)
    return re.sub(r"\s+", " ", out).strip()


def _intro_sentences(description: str) -> list[str]:
    """The opening prose sentences a company intro would repeat."""
    head = re.sub(r"\s+", " ", description or "")[:_INTRO_CHARS]
    out: list[str] = []
    for sent in _SENT_SPLIT.split(head):
        sent = sent.strip()
        if len(sent) >= 30 and _INTRO_PROSE.search(sent):
            out.append(sent)
        if len(out) >= _INTRO_SENTENCES:
            break
    return out


def _is_company_intro(item: str, sentences: list[str], company: str) -> bool:
    item_n = _words(_strip_company(item, company))
    if len(item_n) < _INTRO_MIN_ITEM:
        return False
    for sent in sentences:
        sent_n = _words(_strip_company(sent, company))
        if len(sent_n) < 20:
            continue
        if item_n in sent_n:
            return True
        block = SequenceMatcher(None, item_n, sent_n).find_longest_match(
            0, len(item_n), 0, len(sent_n))
        if block.size / len(item_n) >= _INTRO_BLOCK_RATIO:
            return True
    return False


def _label_fragment(item: str) -> bool:
    body = item.strip()
    if _LABEL_START.match(body) or _ABOUT_LABEL.match(body):
        return True
    if body.endswith(":") and len(body) < 60:
        return True
    return bool(_LEAD_PUNCT.match(body) or _LEAD_AND.match(body))


def _short_fragment(item: str) -> bool:
    body = item.strip()
    if len(body) >= _SHORT_ITEM_MAX or _VERB_HINT.search(body):
        return False
    if sum(1 for ch in body if ch.isalpha()) < 3:
        return True
    if body[:1].isalpha() and not body[:1].isupper():
        return True
    return bool(_TRAILING_TAIL.search(body))


def _item_rule(kind: str, item: str, sentences: list[str],
               company: str) -> str | None:
    # The cue guard is the main false-positive protection: a terse real bullet
    # that carries a requirement word is never removed by the item layer.
    if _CUES[kind].search(item):
        return None
    if _is_company_intro(item, sentences, company):
        return "company_intro"
    if _label_fragment(item):
        return "label_fragment"
    if _short_fragment(item):
        return "short_fragment"
    return None


# ---------------------------------------------------------- section rules (v1)


def _drop_reason(kind: str, items: list[str],
                 header: bool, structured: int, hits: int) -> str | None:
    """Return the drop reason, or None when the section passes the gate."""
    ratio = hits / len(items)
    if not header and structured == 0:
        recovered = (len(items) >= RECOVERED_MIN_ITEMS
                     and ratio >= RECOVERED_CUE_RATIO)
        if not recovered:
            return (f"{kind}: prose-only (no bullet/header), "
                    f"{hits}/{len(items)} cues")
    # an explicit "Preferred qualifications" header is its own semantic signal
    if kind == "preferred" and header:
        return None
    if ratio < MIN_CUE_RATIO:
        return f"{kind}: cue ratio {hits}/{len(items)} < 1/3"
    return None


def apply_quality_gate(sections: dict[str, list[str]],
                       evidence: dict[str, dict[str, bool]],
                       description: str = "",
                       company: str = "") -> dict[str, Any]:
    """Drop untrustworthy sections/items in place; return the audit block.

    ``evidence[key] = {"structure": bool, "header": bool}`` is populated by the
    parser for every item it accepted, so the gate judges provenance rather than
    guessing from the final text.
    """
    dropped: list[str] = []
    reasons: list[str] = []
    item_drops: list[dict[str, Any]] = []
    sentences = _intro_sentences(description)

    for kind in ("requirements", "preferred"):
        items = sections.get(kind) or []
        if not items:
            continue
        kept: list[str] = []
        removed: Counter[str] = Counter()
        for item in items:
            rule = _item_rule(kind, item, sentences, company)
            if rule is None:
                kept.append(item)
            else:
                removed[rule] += 1
        if removed:
            item_drops.append({"section": kind, "count": sum(removed.values()),
                               "rules": dict(removed)})
            reasons.append(f"{kind}: item gate removed {sum(removed.values())}"
                           f" ({', '.join(f'{r}x{n}' for r, n in removed.items())})")
            # in-place: the caller's ``sections`` list is the same object
            items[:] = kept
        if not kept:
            dropped.append(kind)
            reasons.append(f"{kind}: no items left after item gate")
            sections.pop(kind, None)
            continue
        entries = [evidence.get(item_key(it), {}) for it in kept]
        header = any(entry.get("header") for entry in entries)
        structured = sum(1 for entry in entries if entry.get("structure"))
        cues = _CUES[kind]
        hits = sum(1 for it in kept if cues.search(it))
        reason = _drop_reason(kind, kept, header, structured, hits)
        if reason is None:
            continue
        dropped.append(kind)
        reasons.append(reason)
        sections.pop(kind, None)

    quality: dict[str, Any] = {"gate": GATE_VERSION, "dropped": dropped,
                               "reason": "; ".join(reasons)}
    if item_drops:
        quality["item_drops"] = item_drops
    return quality
