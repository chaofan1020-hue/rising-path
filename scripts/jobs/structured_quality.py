# -*- coding: utf-8 -*-
"""Quality gate for the structured-requirements parser (gate v1).

The gate can only remove sections, never add an item: it exists to stop the
deterministic sentence splitter from presenting company intros, benefits lists
and duty prose as *requirements* (production example: job 683544, Meta, where
6 company-description sentences were stored as six requirements).

Two signals, both required for ``requirements``:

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

Dropped sections are reported in ``payload["quality"]`` so an auditor can tell
"nothing was parsed" from "parsed and rejected", and the repair script only
allows an item-count downgrade when this block says a section was dropped.
"""
from __future__ import annotations

import re
from typing import Any

GATE_VERSION = "v1"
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
                       evidence: dict[str, dict[str, bool]]) -> dict[str, Any]:
    """Drop untrustworthy sections in place; return the audit block.

    ``evidence[key] = {"structure": bool, "header": bool}`` is populated by the
    parser for every item it accepted, so the gate judges provenance rather than
    guessing from the final text.
    """
    dropped: list[str] = []
    reasons: list[str] = []

    for kind in ("requirements", "preferred"):
        items = sections.get(kind) or []
        if not items:
            continue
        entries = [evidence.get(item_key(it), {}) for it in items]
        header = any(entry.get("header") for entry in entries)
        structured = sum(1 for entry in entries if entry.get("structure"))
        cues = _CUES[kind]
        hits = sum(1 for it in items if cues.search(it))
        reason = _drop_reason(kind, items, header, structured, hits)
        if reason is None:
            continue
        dropped.append(kind)
        reasons.append(reason)
        sections.pop(kind, None)

    return {"gate": GATE_VERSION, "dropped": dropped, "reason": "; ".join(reasons)}
