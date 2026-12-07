"""Sponsorship (visa) inference from an official job description.

Three states only: "yes" / "no" / "unknown" (unknown == the posting never says).
Every decision carries the sentence that produced it, so the UI can show evidence
and an auditor can re-check.

Why not plain substring matching: the legacy helper in src/lib/utils.ts looked for
bare keywords such as "employment authorization" and "equal opportunity employer"
and returned "yes". Both phrases appear in postings that explicitly refuse
sponsorship, and EOE boilerplate is on nearly every US posting, so that rule would
have labelled most US jobs "yes". Here each pattern spells out its own negation
("unable to sponsor", "without sponsorship"), and a sentence that matches both
polarities is reported as a conflict instead of silently picking one.

Polarities
    explicit_yes / explicit_no  - the posting states it outright (verified)
    implied_no                  - e.g. "must have the right to work in the UK",
                                  "US citizens only" (pending_recheck)
    ambiguous                   - mentions sponsorship but not clearly either way

Region matters: US postings talk about H-1B/OPT/employment authorization, UK ones
about "right to work" and the "Skilled Worker" route, EU ones about work permits.
"""

from __future__ import annotations

import re
from typing import Any

# --------------------------------------------------------------------------- patterns
# Ordering note: these are matched against a normalised lower-case description.
# Each pattern intentionally contains its own negation; we never match a bare
# "sponsorship" token because that alone says nothing about polarity.

_EXPLICIT_YES: list[tuple[str, str]] = [
    ("provide_sponsorship", r"\b(?:will|can|could|do|does|are able to|is able to|able to)\s+(?:provide|offer|support|sponsor)\b[^.;]{0,80}\b(?:visas?|sponsorship|work permits?|immigration)\b"),
    ("offer_sponsorship", r"\b(?:we|the company|employer)\s+(?:will|can|could|do)\s+(?:sponsor|provide sponsor)"),
    ("sponsorship_available", r"\bsponsorship\s+(?:is\s+|are\s+)?(?:available|provided|offered|supported|possible|an option)\b"),
    ("visa_sponsorship_available", r"\b(?:visas?|work permits?|immigration)\s+sponsorship\s+(?:is\s+)?(?:available|provided|offered|supported)\b"),
    ("willing_to_sponsor", r"\b(?:open|willing|happy|glad|prepared|ready|able)\s+to\s+sponsor\b"),
    ("sponsor_candidates", r"\b(?:will|can|do)\s+(?:sponsor|consider sponsoring)\b[^.;]{0,40}\bcandidates?\b"),
    ("visa_route_named", r"\b(?:h-?1b|h1-?b|tier\s*2|skilled worker|blue card|green card|ead|opt|cpt)\b[^.;]{0,40}\b(?:sponsorship|sponsor|visa support)\b"),
    ("sponsorship_support", r"\b(?:we|company)\s+(?:offer|offers|provide|provides)\b[^.;]{0,50}\b(?:visas?|immigration)\b"),
]

# Positive but indirect: these support a "yes" reading without stating it outright,
# so they are reported separately and stored as pending_recheck. Relocation money is
# deliberately NOT here - "relocation assistance will be provided" says nothing about
# a work visa and used to be the single biggest false positive.
_IMPLIED_YES: list[tuple[str, str]] = [
    ("immigration_support", r"\b(?:immigration|work permit|visa application)\b[^.;]{0,40}\b(?:supports?|assistance|services?|packages?)\b"),
    ("international_welcome", r"\b(?:international|overseas|foreign)\s+(?:candidates?|applicants?|talent)\b[^.;]{0,30}\b(?:welcome|encouraged|considered|eligible)\b"),
    ("visa_application_support", r"\b(?:assist|help|support)\w*\b[^.;]{0,40}\b(?:with\s+(?:the\s+)?(?:visa|work permit|immigration)\s+(?:application|process))\b"),
]

_EXPLICIT_NO: list[tuple[str, str]] = [
    ("not_provide", r"\b(?:do|does|did|will|would|can|could)\s+not\s+(?:provide|offer|support|sponsor)\b[^.;]{0,80}\b(?:visas?|sponsorship|work (?:permits?|authorization))\b"),
    ("not_provide_contraction", r"\b(?:don't|doesn't|won't|can't|cannot|didn't)\s+(?:provide|offer|support|sponsor)\b[^.;]{0,80}\b(?:visas?|sponsorship|work (?:permits?|authorization))\b"),
    ("unable_to_sponsor", r"\b(?:unable|not able|not in a position)\s+to\s+(?:provide|offer|support|sponsor)\b[^.;]{0,80}\b(?:visas?|sponsorship|work (?:permits?|authorization))\b"),
    ("no_sponsorship", r"\bno\s+(?:visa\s+)?sponsorship\b"),
    ("sponsorship_status_no", r"\bsponsorship\s*[:=]\s*no\b|\bvisa\s+sponsorship\s*[:=]\s*no\b"),
    ("sponsorship_not_available", r"\bsponsorship\s+(?:is\s+|will\s+)?not\s+(?:be\s+)?(?:available|provided|offered)\b"),
    ("not_eligible_sponsorship", r"\bnot\s+(?:be\s+)?eligible\s+for\s+(?:visa\s+)?sponsorship\b"),
    ("not_eligible_immigration", r"\bnot\s+(?:be\s+)?eligible\s+for\b[^.;]{0,60}\b(?:immigration|visa|sponsorship)\b[^.;]{0,30}\b(?:support|sponsorship|assistance)\b"),
    ("without_sponsorship", r"\bwithout\s+(?:the\s+need\s+for\s+|requiring\s+|company\s+)?(?:visa\s+|work\s+)?sponsorship\b"),
    ("cannot_consider_requiring", r"\b(?:cannot|can not|unable to|will not|won't)\s+(?:consider|accept|support)\b[^.;]{0,60}\b(?:candidates?|applicants?|individuals?)\b[^.;]{0,40}\b(?:requir\w+|need\w+)\b[^.;]{0,20}\bsponsorship\b"),
]

_IMPLIED_NO: list[tuple[str, str]] = [
    ("us_citizens_only", r"\b(?:only\s+)?(?:us|u\.s\.)\s+citizens?\b[^.;]{0,30}\b(?:only|required|eligible)\b|\b(?:us|u\.s\.)\s+citizenship\s+(?:is\s+)?required\b"),
    ("security_clearance", r"\b(?:active\s+)?(?:security clearance|ts/sci|top secret)\b(?![^.;]{0,25}\bmay\b)"),
    ("itar_us_person", r"\b(?:itar|export control)\b[^.;]{0,60}\b(?:us person|u\.s\. person)\b|\bus person\b"),
    ("right_to_work_required", r"\bmust\s+(?:already\s+)?have\s+(?:the\s+)?(?:legal\s+)?right\s+to\s+work\b"),
    ("authorized_without_sponsorship", r"\b(?:must|required to)\s+be\s+(?:legally\s+)?(?:authorized|eligible)\s+to\s+work\b[^.;]{0,80}\bwithout\b[^.;]{0,40}\bsponsorship\b"),
]

_AMBIGUOUS: list[tuple[str, str]] = [
    ("mentions_sponsorship", r"\bsponsor(?:ship|ing|ed)?\b"),
    ("require_sponsorship", r"\b(?:requir\w+|need\w+)\s+(?:visa\s+)?sponsorship\b"),
    ("visa_mention", r"\b(?:visa|work permit|immigration status|work authorization)\b"),
]

_SENTENCE_SPLIT = re.compile(r"(?<=[.!?;])\s+|\n+|[•▪◦·]\s*")

# A positive phrase only counts when nothing negates it just before: real postings
# say "not eligible for employer sponsored immigration support", which would
# otherwise read as a yes because it contains "immigration ... support".
_NEGATION_GUARD = re.compile(
    r"\b(?:not|no|never|cannot|unable|without|neither|nor)\b|\bcan't\b|\bwon't\b|\bdon't\b")

# "challenges sponsored by senior leaders" is corporate sponsorship, not a visa.
_CORPORATE_SPONSOR = re.compile(r"\bsponsored\s+by\b|\bcorporate\s+sponsor\b|\bsponsorship\s+of\s+events?\b")


def _negated_before(sentence: str, start: int, window: int = 70) -> bool:
    return bool(_NEGATION_GUARD.search(sentence[max(0, start - window):start]))


def _normalise(text: str) -> str:
    t = text.lower()
    t = (t.replace("\u2019", "'").replace("\u2018", "'")
          .replace("\u201c", '"').replace("\u201d", '"')
          .replace("\u2013", "-").replace("\u2014", "-")
          .replace("\u00a0", " "))
    t = re.sub(r"[ \t]+", " ", t)
    return t


def _sentences(text: str) -> list[str]:
    out: list[str] = []
    for chunk in _SENTENCE_SPLIT.split(text):
        s = chunk.strip()
        if s:
            out.append(s)
    return out


def classify(description: str | None, *, max_sentences: int = 400) -> dict[str, Any]:
    """Return {state, polarities, evidence:[{pattern, polarity, sentence}]}."""
    if not description:
        return {"state": "unknown", "polarities": [], "evidence": []}

    sentences = _sentences(_normalise(description))[:max_sentences]
    hits: list[dict[str, str]] = []

    for sentence in sentences:
        if len(sentence) > 600:  # a wall of text without punctuation: skip, too noisy
            continue
        local: list[dict[str, str]] = []
        corporate = bool(_CORPORATE_SPONSOR.search(sentence))
        for polarity, table in (("explicit_yes", _EXPLICIT_YES),
                                ("implied_yes", _IMPLIED_YES),
                                ("explicit_no", _EXPLICIT_NO),
                                ("implied_no", _IMPLIED_NO),
                                ("ambiguous", _AMBIGUOUS)):
            for name, pattern in table:
                match = re.search(pattern, sentence)
                if not match:
                    continue
                if polarity in ("explicit_yes", "implied_yes"):
                    if corporate:
                        local.append({"pattern": name, "polarity": "ambiguous",
                                      "sentence": sentence[:300]})
                        continue
                    if _negated_before(sentence, match.start()):
                        # "we are not able to offer visa sponsorship" must not read as yes
                        local.append({"pattern": name, "polarity": "ambiguous",
                                      "sentence": sentence[:300]})
                        continue
                local.append({"pattern": name, "polarity": polarity, "sentence": sentence[:300]})
        # A sentence carrying both yes and no is a conflict: keep the explicit ones
        # only, and let the aggregation below mark it as unknown.
        hits.extend(local)

    polarities = sorted({h["polarity"] for h in hits})
    explicit_yes = [h for h in hits if h["polarity"] == "explicit_yes"]
    implied_yes = [h for h in hits if h["polarity"] == "implied_yes"]
    explicit_no = [h for h in hits if h["polarity"] == "explicit_no"]
    implied_no = [h for h in hits if h["polarity"] == "implied_no"]

    if explicit_yes and explicit_no:
        state = "unknown"
    elif explicit_yes:
        state = "yes"
    elif explicit_no:
        state = "no"
    elif implied_yes and implied_no:
        state = "unknown"
    elif implied_yes:
        state = "yes"
    elif implied_no:
        state = "no"
    else:
        state = "unknown"

    return {
        "state": state,
        "polarities": polarities,
        "explicit": bool(explicit_yes or explicit_no),
        "conflict": bool(explicit_yes and explicit_no),
        # keep at most three, whatever decided it first
        "evidence": hits[:3],
    }


def evidence_entry(result: dict[str, Any], *, evidence_url: str | None,
                   evidence_kind: str | None, now_iso: str) -> dict[str, Any] | None:
    """Build a field_evidence.fields.sponsorship payload, or None when nothing matched."""
    if result["state"] == "unknown" and not result["evidence"]:
        return None
    explicit = bool(result.get("explicit"))
    return {
        "source": "official_description" if explicit else "official_description_inferred",
        "status": "verified" if explicit and not result.get("conflict") else "pending_recheck",
        "verified_at": now_iso,
        "evidence_url": evidence_url,
        "evidence_kind": evidence_kind or "official_payload",
        "evidence_text": (result["evidence"][0]["sentence"] if result["evidence"] else None),
        "patterns": [h["pattern"] for h in result["evidence"]],
        "conflict": bool(result.get("conflict")),
    }
