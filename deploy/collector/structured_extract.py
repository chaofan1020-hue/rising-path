# Reference copy of the global-jobs collector app/structured_extract.py.
# Source: 47.83.172.45:/opt/global-jobs/app/structured_extract.py
# Baseline SHA256: 44fcf2b4fc2224905029fda494718faa7e4722b557ec99bfae015a094b3aaad6
# Local patch (2026-12-14): tightened _normalize_compensation only.
"""Deterministic extraction of job features from public ATS payloads.

The extractor is deliberately conservative. It only copies explicitly labelled
ATS values or text that appears in a recognisable requirement/responsibility
section. It is intended as a reproducible baseline for the AI feature store,
not as a substitute for facts that an employer did not publish.
"""

from __future__ import annotations

import re
from html import unescape
from html.parser import HTMLParser
from typing import Any, Mapping


# Bump when extraction coverage changes so existing open roles are reprocessed
# once and receive newly available deterministic fields.
STRUCTURED_EXTRACTION_VERSION = "16"


class _TextParser(HTMLParser):
    block_tags = {
        "br", "div", "li", "p", "section", "article", "h1", "h2", "h3",
        "h4", "h5", "h6", "tr", "td", "th", "ul", "ol", "strong", "b",
    }

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag.lower() in self.block_tags:
            self.parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        if tag.lower() in self.block_tags:
            self.parts.append("\n")

    def handle_data(self, data: str) -> None:
        if data.strip():
            self.parts.append(unescape(data))


def html_to_text(value: Any) -> str:
    if value in (None, ""):
        return ""
    parser = _TextParser()
    parser.feed(str(value))
    parser.close()
    return _clean_text("".join(parser.parts))


def _clean_text(value: str) -> str:
    value = unescape(str(value or "")).replace("\r\n", "\n").replace("\r", "\n")
    # ATS pages mix typographic punctuation and non-breaking spaces into
    # headings. Normalize it before section matching so ``What You'll Do``
    # and ``What You’ll Do`` follow the same path.
    value = value.translate(str.maketrans({
        "\u2018": "'", "\u2019": "'", "\u201b": "'",
        "\u201c": '"', "\u201d": '"', "\u00a0": " ",
        "\u2013": "-", "\u2014": "-", "\u2212": "-", "\u00ad": "",
    }))
    lines: list[str] = []
    for line in value.split("\n"):
        line = re.sub(r"[\t ]+", " ", line).strip()
        if line:
            lines.append(line)
    return "\n".join(lines)


def _compact(value: str | None, limit: int = 12000) -> str | None:
    if not value:
        return None
    text = _clean_text(value)
    if not text:
        return None
    return text[:limit]


def _same_normalized_text(left: str | None, right: str | None) -> bool:
    """Compare extracted text after the same whitespace/HTML normalization."""

    if not left or not right:
        return False
    return _clean_text(left).casefold() == _clean_text(right).casefold()


def _looks_like_full_body(value: str | None, body: str) -> bool:
    """Detect ATS fields that incorrectly repeat the complete posting body."""

    if not value or not body:
        return False
    normalized_value = _clean_text(value)
    normalized_body = _clean_text(body)
    if not normalized_value:
        return False
    if _same_normalized_text(normalized_value, normalized_body):
        return True
    if len(normalized_body) < 400:
        return False
    # Some publishers omit a trailing footer or whitespace from one JSON-LD
    # field. Treat only near-complete long values as body duplicates.
    return len(normalized_value) >= 0.92 * len(normalized_body)


def _payload_value(payload: Mapping[str, Any], *names: str) -> Any:
    """Read an explicitly labelled value from the listing or detail JSON.

    ATS vendors use a few common nesting shapes (for example Workday's
    ``detail_payload`` and Oracle's ``requisitionList``).  We inspect only
    those payload objects and never search arbitrary description text here.
    """

    sources: list[Mapping[str, Any]] = []

    def add_source(value: Any) -> None:
        if not isinstance(value, Mapping) or value in sources:
            return
        sources.append(value)
        for nested_name in ("jobPostingInfo", "job", "posting", "requisition", "data"):
            nested = value.get(nested_name)
            if isinstance(nested, Mapping):
                add_source(nested)

    add_source(payload.get("detail_payload"))
    add_source(payload)
    for source in sources:
        for name in names:
            value = source.get(name)
            if value not in (None, "", []):
                return value
    return None


def _stringify_value(value: Any) -> str:
    """Convert common ATS scalar/object/list values to readable text."""

    if isinstance(value, Mapping):
        for key in ("displayValue", "display_value", "label", "name", "descriptor", "value", "text", "description"):
            candidate = value.get(key)
            if candidate not in (None, "", []):
                return _stringify_value(candidate)
        return "; ".join(
            f"{key}: {_stringify_value(item)}"
            for key, item in value.items()
            if item not in (None, "", [])
        )
    if isinstance(value, (list, tuple, set)):
        return "; ".join(_stringify_value(item) for item in value if item not in (None, ""))
    return str(value)


def _payload_text(payload: Mapping[str, Any], *names: str, limit: int = 12000) -> str | None:
    """Return an explicitly labelled ATS value as normalized readable text."""

    value = _payload_value(payload, *names)
    if value in (None, "", []):
        return None
    return _compact(html_to_text(_stringify_value(value)), limit)


def _normalize_compensation(value: Any, limit: int = 1000, *, allow_bare_numeric: bool = False) -> str | None:
    """Return a usable published pay value, dropping ATS placeholders.

    A few official Workday payloads expose ``$0.00 - $0.00`` when the pay
    range is not configured for a requisition.  Treating that sentinel as a
    real salary would poison downstream matching and salary filters.
    """

    if value in (None, "", []):
        return None
    text = _compact(_stringify_value(value), limit)
    if not text:
        return None
    # ATS feeds leak delimiter-only values (``","``), duplicated currency
    # prefixes (``$$136,600``), and trailing punctuation (``aud,``).  Clean
    # those before deciding whether the value is usable.
    text = text.strip(" ,;:|/-")
    text = re.sub(r"([$£€¥])\1+", r"\1", text)
    text = re.sub(r"\s+", " ", text).strip()
    if not text:
        return None
    numbers = re.findall(r"(?<![A-Za-z])\d[\d,]*(?:\.\d+)?", text)
    if not numbers:
        return None
    if numbers and all(float(item.replace(",", "")) == 0 for item in numbers):
        return None
    if re.search(
        r"(?i)\b(?:n/?a|not\s+(?:disclosed|specified|available)|doe|competitive|commensurate)\b",
        text,
    ):
        return None

    # Hourly/monthly strings use both prose and ATS-serialized spellings
    # (``per hour``, ``per-hour-wage``, ``/ hour``, ``/ month``, ``/ year``).
    period_marker = re.search(
        r"(?i)(?:"
        r"per[\s_-]*(?:hour|hr)|/\s*(?:hour|hr)\b|hourly|"
        r"per[\s_-]*(?:year|yr|annum)|/\s*(?:year|yr|annum)\b|annually|yearly|"
        r"per[\s_-]*(?:month|mo)|/\s*(?:month|mo)\b|monthly|"
        r"per[\s_-]*(?:week|wk)|/\s*(?:week|wk)\b|weekly|"
        r"per[\s_-]*day|/\s*day\b|daily"
        r")",
        text,
    )

    # Serialized ATS values sometimes put ``max`` before ``min``.  Reorder
    # only the two labeled segments (keeping every value attached to its
    # label), then swap the values if the labeled range is genuinely inverted.
    min_match = re.search(
        r"(?i)(\bmin\b\s*[:=]\s*)([$£€¥]?\s*\d[\d,]*(?:\.\d+)?)",
        text,
    )
    max_match = re.search(
        r"(?i)(\bmax\b\s*[:=]\s*)([$£€¥]?\s*\d[\d,]*(?:\.\d+)?)",
        text,
    )
    if min_match and max_match:
        min_value = float(min_match.group(2).replace(",", "").replace("$", "").replace("£", "").replace("€", "").replace("¥", "").strip())
        max_value = float(max_match.group(2).replace(",", "").replace("$", "").replace("£", "").replace("€", "").replace("¥", "").strip())
        if min_value > max_value:
            text = re.sub(
                r"(?i)(\bmin\b\s*[:=]\s*)([$£€¥]?\s*\d[\d,]*(?:\.\d+)?)",
                lambda match: match.group(1) + "__MIN_VALUE__",
                text,
            )
            text = re.sub(
                r"(?i)(\bmax\b\s*[:=]\s*)([$£€¥]?\s*\d[\d,]*(?:\.\d+)?)",
                lambda match: match.group(1) + "__MAX_VALUE__",
                text,
            )
            text = (
                text.replace("__MIN_VALUE__", max_match.group(2).strip())
                .replace("__MAX_VALUE__", min_match.group(2).strip())
            )
            min_match = re.search(
                r"(?i)(\bmin\b\s*[:=]\s*)([$£€¥]?\s*\d[\d,]*(?:\.\d+)?)",
                text,
            )
            max_match = re.search(
                r"(?i)(\bmax\b\s*[:=]\s*)([$£€¥]?\s*\d[\d,]*(?:\.\d+)?)",
                text,
            )
        if min_match and max_match and max_match.start() < min_match.start() and ";" in text:
            segments = [segment.strip() for segment in text.split(";")]
            max_index = next((index for index, segment in enumerate(segments) if re.match(r"(?i)max\b", segment)), None)
            min_index = next((index for index, segment in enumerate(segments) if re.match(r"(?i)min\b", segment)), None)
            if max_index is not None and min_index is not None and max_index < min_index:
                segments[max_index], segments[min_index] = segments[min_index], segments[max_index]
                text = "; ".join(segments)

    # An unlabeled two-number range may also arrive reversed.  Swap the two
    # numeric literals only; currency symbols and separators stay in place.
    labeled = bool(re.search(r"(?i)\b(?:min|max)\b\s*[:=]", text))
    if not labeled and not period_marker and len(numbers) == 2 and re.search(r"\d\s*(?:-|–|to)\s*[$£€¥]?\s*\d", text):
        first_value = float(numbers[0].replace(",", ""))
        second_value = float(numbers[1].replace(",", ""))
        if first_value > second_value:
            first_match = re.search(r"(?<![A-Za-z])\d[\d,]*(?:\.\d+)?", text)
            second_match = re.search(r"(?<![A-Za-z])\d[\d,]*(?:\.\d+)?", text[first_match.end():]) if first_match else None
            if first_match and second_match:
                second_start = first_match.end() + second_match.start()
                second_end = first_match.end() + second_match.end()
                text = text[:first_match.start()] + second_match.group(0) + text[first_match.end():second_start] + first_match.group(0) + text[second_end:]
                numbers = re.findall(r"(?<![A-Za-z])\d[\d,]*(?:\.\d+)?", text)
                numeric_values = [float(item.replace(",", "")) for item in numbers]

    # Three or more numbers with no pay period are usually a bonus/stipend
    # sentence or a broken serialization.  Do not guess.
    numeric_values = [float(item.replace(",", "")) for item in numbers]
    if len(numbers) >= 3 and not period_marker:
        return None

    # U8-5: Reject truncated/corrupt asymmetric ranges where max >= 10x min
    # (e.g. ``0.70 to $28.00 per hour``, ``1.20 to $59.16``, ``9 to $115,680``,
    # ``$1 to $250,000``). Also reject explicit yearly stipends (``€1,000 annually``,
    # ``USD 2,000 per year``, ``min: 20; max: 30; interval: per-year-salary``) and
    # sub-legal truncated hourly rates (``$3.95 per hour``).
    positive_vals = [v for v in numeric_values if v > 0]
    if len(positive_vals) == 2:
        lo_val, hi_val = min(positive_vals), max(positive_vals)
        if lo_val > 0 and (hi_val / lo_val) >= 10.0 and not re.search(r"(?i)\b\d+(?:\.\d+)?\s*[kK]\b", text):
            return None
    if positive_vals:
        cur_code = _detect_salary_currency_code(text)
        is_explicit_year = bool(re.search(r"(?i)(?:per[\s_-]*(?:year|yr|annum)|/\s*(?:year|yr|annum)\b|annually|yearly)", text))
        is_explicit_hour = bool(re.search(r"(?i)(?:per[\s_-]*(?:hour|hr)|/\s*(?:hour|hr)\b|hourly)", text))
        if is_explicit_hour and min(positive_vals) < _CURRENCY_MIN_HOURLY.get(cur_code or "", 5.0):
            return None
        if is_explicit_year and max(positive_vals) < _CURRENCY_MIN_EXPLICIT_ANNUAL.get(cur_code or "", 10_000.0):
            if not re.search(r"(?i)\d\s*[kK]\b", text):
                return None

    # A bare dollar amount below 1,000 with no period is unusable as a salary
    # (``$7``, ``$85``, ``$500``).  Keep explicitly labeled ranges intact:
    # those may be weekly/monthly even when the period was omitted.
    amount_only = re.fullmatch(
        r"(?i)(?:(?:USD|US\$|HKD|SGD|GBP|EUR|AUD|CAD|MYR|PHP|INR|JPY|CNY|"
        r"CHF|SEK|PLN|AED|SAR|BRL|MXN|NZD|KRW|TWD|THB|IDR|VND|TRY|ZAR)\s*)?"
        r"[$£€¥]?\s*\d[\d,]*(?:\.\d+)?"
        r"(?:\s*(?:-|–|to)\s*(?:(?:USD|US\$|HKD|SGD|GBP|EUR|AUD|CAD|MYR|PHP|"
        r"INR|JPY|CNY|CHF|SEK|PLN|AED|SAR|BRL|MXN|NZD|KRW|TWD|THB|IDR|VND|"
        r"TRY|ZAR)\s*)?[$£€¥]?\s*\d[\d,]*(?:\.\d+)?)?"
        r"\s*(?:(?:USD|US\$|HKD|SGD|GBP|EUR|AUD|CAD|MYR|PHP|INR|JPY|CNY|CHF|"
        r"SEK|PLN|AED|SAR|BRL|MXN|NZD|KRW|TWD|THB|IDR|VND|TRY|ZAR)\s*)?",
        text,
    )
    if amount_only and not period_marker and len(numbers) == 1 and max(numeric_values or [0]) < 1000:
        return None

    currency_or_semantic = re.search(
        r"(?i)(?:USD|US\$|HKD|SGD|GBP|EUR|AUD|CAD|[$£€¥]|salary|compensation|pay\b|annually|per\s+(?:year|hour))",
        text,
    )
    if not currency_or_semantic and re.fullmatch(
        r"\s*\d[\d,]*(?:\.\d+)?(?:\s*(?:-|–|to)\s*\d[\d,]*(?:\.\d+)?)?\s*",
        text,
    ):
        numeric_values = [float(item.replace(",", "")) for item in numbers]
        # Leading-zero five digit values are overwhelmingly postal/ATS codes,
        # not pay. Bare values below 1,000 are similarly ambiguous without a
        # currency or an explicit salary label.
        if any(len(item.split(".", 1)[0].replace(",", "")) >= 4 and item.replace(",", "").startswith("0") for item in numbers):
            return None
        if not allow_bare_numeric and not any("," in item or "." in item for item in numbers):
            return None
        if max(numeric_values or [0]) < 1000:
            return None
    return text


def _payload_list(payload: Mapping[str, Any], *names: str, limit: int = 30) -> list[str]:
    """Normalize an explicitly labelled ATS list without inventing entries."""

    value = _payload_value(payload, *names)
    if value in (None, "", []):
        return []
    if isinstance(value, Mapping):
        value = value.get("items") or value.get("values") or value.get("skills") or value
    values = value if isinstance(value, (list, tuple, set)) else re.split(r"[,;|\n•]+", str(value))
    result: list[str] = []
    for item in values:
        text = _clean_text(_stringify_value(item)).strip(" -*\t")
        if text and text not in result:
            result.append(text[:255])
        if len(result) >= limit:
            break
    return result


_SECTION_ALIASES: dict[str, tuple[str, ...]] = {
    "responsibilities": (
        "key responsibilities", "responsibilities", "what you will do",
        "what you'll do", "what you will be doing", "what you'll be doing",
        "work you will do", "work you'll do",
        "your responsibilities", "duties", "role responsibilities", "the role",
        "your impact", "job duties", "primary functions and essential responsibilities",
        "primary functions", "essential responsibilities", "core responsibilities",
        "key functions", "what you'll be responsible for", "primary responsibilities",
        "accountabilities", "key accountabilities", "essential functions", "essential duties",
        "in this role, you will", "in this role you will", "your opportunity", "your role",
        "your objectives", "what we do / the team", "job responsibilities", "job duties",
        "key duties", "key tasks", "role overview", "position overview", "job summary",
        "position summary", "about the role", "about this role", "the position",
        "the opportunity", "what you will deliver", "your mission",
        "what you'll be working on", "what you will be working on", "your day-to-day",
        "your day to day", "day-to-day responsibilities", "role and responsibilities",
        "key accountabilities and responsibilities", "what you can expect",
    ),
    "qualifications": (
        "minimum qualifications", "basic qualifications", "required qualifications",
        "qualifications", "requirements", "what we are looking for",
        "what we're looking for", "what we look for", "what you bring",
        "skills and experience", "candidate profile", "you have", "general requirements",
        "minimum requirements", "basic requirements", "your skills & talents",
        "your skills and talents", "skills & talents", "qualifications & experience",
        "qualifications and experience", "required skills", "required skills and experience",
        "key skills and experience required", "qualifications, experience and competencies required",
        "qualifications experience and competencies required", "qualifications & experience required",
        "requirements & qualifications", "general requirements", "key requirements",
        "essential qualifications", "candidate requirements", "candidate qualifications",
        "what you need", "your profile", "our expectations", "what we expect",
        "required competencies", "competencies", "experience and skills",
        "a successful candidate would possess these skills", "successful candidate",
        "who you are", "about you", "your background", "your profile",
        "what you bring to the role", "skills, experience and qualifications",
        "technical qualifications", "core competencies", "candidate profile",
    ),
    "preferred": (
        "preferred qualifications", "preferred skills", "preferred experience",
        "nice to have", "nice-to-have", "bonus qualifications", "desired qualifications",
        "desired skills", "additional qualifications", "beneficial / nice to have skills and experience",
        "bonus points", "additional skills", "preferred experience and skills",
    ),
    "education": (
        "education", "educational requirements", "academic requirements", "academic qualifications",
        "degree requirements", "education and qualifications", "education background",
        "education & certifications", "education and certifications", "academic background",
        "credentials",
    ),
    "experience": (
        "experience", "experience requirements", "professional experience", "required experience",
        "work experience", "years of experience", "relevant experience", "professional background",
        "years of relevant experience",
    ),
    "employment_type": (
        "employment type", "employment status", "job type", "time type", "work schedule",
        "schedule", "contract type", "worker type", "position type", "time commitment",
    ),
    "workplace": (
        "workplace", "work location", "location type", "work arrangement", "working arrangements",
        "remote work", "work model", "work mode", "location and work arrangement",
    ),
    "compensation": (
        "compensation", "salary", "salary range", "pay range", "base salary", "total rewards",
    ),
}

# These headings are not feature sections themselves, but they must terminate
# a preceding section so company boilerplate is not mistaken for requirements.
_BOUNDARY_LABELS = (
    "about us", "about the company", "about the firm", "about citadel", "about the team",
    "equal opportunity", "benefits", "what we offer", "compensation and benefits",
    "application process", "how to apply", "privacy policy",
)

_LABEL_TO_SECTION = {
    label.casefold(): section
    for section, labels in _SECTION_ALIASES.items()
    for label in labels
}
_LABEL_TO_SECTION.update({label.casefold(): "boundary" for label in _BOUNDARY_LABELS})
_ALL_LABELS = sorted(_LABEL_TO_SECTION, key=len, reverse=True)
_HEADING_RE = re.compile(
    r"(?im)(?:^|\n)\s*(?P<label>" + "|".join(re.escape(label) for label in _ALL_LABELS) + r")\s*:?\s*(?=\n|$)"
)
_INLINE_HEADING_RE = re.compile(
    r"(?i)(?<!\w)(?P<label>" + "|".join(re.escape(label) for label in _ALL_LABELS) + r")\s*:\s*"
)
_NO_COLON_HEADING_RE = re.compile(
    r"(?im)(?<!\w)(?P<label>job\s+responsibilities|job\s+duties|key\s+responsibilities|"
    r"key\s+duties|what\s+you\s+will\s+do|what\s+you'll\s+do|primary\s+responsibilities)"
    r"\s+(?=[A-Z0-9•*-])"
)


def _sections(text: str) -> dict[str, str]:
    # Some Oracle/Workday bodies render a heading without a colon directly
    # after the preceding sentence (for example ``Job responsibilities Put``).
    # Add boundaries only for unambiguous heading phrases.
    text = _NO_COLON_HEADING_RE.sub(lambda match: f"\n{match.group('label')}\n", text)
    matches = list(_HEADING_RE.finditer(text))
    occupied = [(match.start(), match.end()) for match in matches]
    for match in _INLINE_HEADING_RE.finditer(text):
        if any(start <= match.start() < end for start, end in occupied):
            continue
        matches.append(match)
    matches.sort(key=lambda match: match.start())
    sections: dict[str, str] = {}
    for index, match in enumerate(matches):
        label = match.group("label").casefold()
        section = _LABEL_TO_SECTION.get(label)
        if not section or section == "boundary":
            continue
        end = matches[index + 1].start() if index + 1 < len(matches) else len(text)
        value = _compact(text[match.end():end])
        if value:
            current = sections.get(section)
            if not current or len(value) > len(current):
                sections[section] = value
    return sections


# Additional role facts are intentionally kept outside the completeness gate:
# employers publish these sections inconsistently, but preserving them makes
# the detailed record much more useful for downstream matching and review.
_EXTENDED_SECTION_ALIASES: dict[str, tuple[str, ...]] = {
    "team_context": (
        "about the team", "the team", "team overview", "our team",
        "who you'll work with", "who you will work with", "who you work with",
    ),
    "benefits": (
        "benefits", "what we offer", "total rewards", "perks", "our benefits",
    ),
    "application_process": (
        "how to apply", "application process", "selection process", "hiring process",
        "our hiring process", "interview process",
    ),
    "work_authorization": (
        "work authorization", "right to work", "visa sponsorship", "immigration",
        "employment authorization",
    ),
    "travel": (
        "travel", "travel requirements", "travel expectation", "travel expectations",
    ),
    "application_deadline": (
        "application deadline", "application closing date", "closing date", "apply by",
    ),
    "recruiting_program": (
        "early careers", "early career program", "campus recruiting", "graduate program",
        "graduate programme", "internship program", "analyst program", "summer analyst program",
    ),
}
_EXTENDED_LABEL_TO_FIELD = {
    label.casefold(): field
    for field, labels in _EXTENDED_SECTION_ALIASES.items()
    for label in labels
}
_EXTENDED_LABELS = sorted(_EXTENDED_LABEL_TO_FIELD, key=len, reverse=True)
_EXTENDED_HEADING_RE = re.compile(
    r"(?im)(?:^|\n)\s*(?P<label>" + "|".join(re.escape(label) for label in _EXTENDED_LABELS) + r")\s*:?[ \t]*(?=\n|$)"
)
_EXTENDED_INLINE_RE = re.compile(
    r"(?i)(?<!\w)(?P<label>" + "|".join(re.escape(label) for label in _EXTENDED_LABELS) + r")\s*:\s*"
)


def _extended_sections(text: str) -> dict[str, str]:
    """Extract optional, explicitly headed sections from a posting body."""

    matches = list(_EXTENDED_HEADING_RE.finditer(text))
    occupied = [(match.start(), match.end()) for match in matches]
    for match in _EXTENDED_INLINE_RE.finditer(text):
        if any(start <= match.start() < end for start, end in occupied):
            continue
        matches.append(match)
    matches.sort(key=lambda match: match.start())
    sections: dict[str, str] = {}
    for index, match in enumerate(matches):
        field = _EXTENDED_LABEL_TO_FIELD.get(match.group("label").casefold())
        if not field:
            continue
        end = matches[index + 1].start() if index + 1 < len(matches) else len(text)
        value = _compact(text[match.end():end], 6000)
        if value and len(value) > len(sections.get(field, "")):
            sections[field] = value
    return sections


_EXTENDED_PAYLOAD_NAMES: dict[str, tuple[str, ...]] = {
    "team_context": ("teamDescription", "aboutTheTeam", "teamOverview", "whoYoullWorkWith"),
    "benefits": ("benefits", "benefitSummary", "totalRewards", "perks"),
    "application_process": ("applicationProcess", "howToApply", "selectionProcess", "interviewProcess"),
    "work_authorization": ("workAuthorization", "rightToWork", "visaSponsorship", "sponsorship"),
    "travel": ("travelRequirements", "travelExpectation", "travelPercentage", "travel"),
    "application_deadline": ("applicationDeadline", "closingDate", "applyBy", "validThrough", "PostingEndDate"),
    "recruiting_program": ("programType", "programmeType", "experienceCategory", "careerProgram", "recruitingProgram"),
}


def _sentences(text: str) -> list[str]:
    return [
        item.strip(" -\t")
        for item in re.split(r"\n+|(?<=[.!?])\s+", text)
        if item.strip(" -\t")
    ]


_RESPONSIBILITY_ACTION_RE = re.compile(
    r"\b(?:manage|lead|develop|build|support|analy[sz]e|deliver|create|design|drive|own|"
    r"coordinate|execute|provide|perform|review|monitor|identify|partner|oversee|maintain|"
    r"prepare|advise|conduct|research|implement|organize|organise|ensure|work with|"
    r"collaborate|serve|assist|draft|handle|facilitate|improve)\b",
    re.IGNORECASE,
)
_QUALIFICATION_SIGNAL_RE = re.compile(
    r"\b(?:required|must|minimum|qualif(?:ication|ied)|experience|degree|bachelor|master|"
    r"skills?|knowledge|ability|proficien(?:t|cy)|looking for|ideal candidate|background)\b",
    re.IGNORECASE,
)
_QUALIFICATION_STRONG_RE = re.compile(
    r"\b(?:required|must|minimum|qualif(?:ication|ied)|\d+\+?\s*(?:years?|yrs?)|"
    r"degree|bachelor|master|skills?|ability|proficien(?:t|cy)|looking for|ideal candidate)\b",
    re.IGNORECASE,
)


def _fallback_sentences(text: str, pattern: re.Pattern[str], *, limit: int = 10) -> str | None:
    """Capture explicit signal-bearing sentences when a publisher omits headings."""

    matches: list[str] = []
    for sentence in _sentences(text):
        sentence = sentence.strip(" -*•\t")
        if len(sentence) < 30 or not pattern.search(sentence):
            continue
        if re.match(r"(?i)^(?:about us|about the company|who we are|founded in|our mission|"
                    r"equal opportunity|privacy policy|apply now)\b", sentence):
            continue
        if sentence not in matches:
            matches.append(sentence)
        if len(matches) >= limit:
            break
    return _compact("\n".join(matches), 6000)


_EDUCATION_RE = re.compile(
    r"\b(?:bachelor(?:'s)?(?:\s+degree)?|master's(?:\s+degree)?|masters?\s+degree|mba|"
    r"ph\.?d\.?|doctorate|doctoral\s+degree|undergraduate\s+degree|graduate\s+degree|"
    r"college\s+degree|university\s+degree|associate(?:'s)?\s+degree|b\.?s\.?c\.?|m\.?s\.?c\.?|"
    r"b\.a\.\s*/\s*b\.s\.|ba/bs|bs/ms)\b",
    re.IGNORECASE,
)
_EXPERIENCE_RE = re.compile(
    r"\b\d+\+?\s*(?:years?|yrs?)\b|\b(?:prior experience|relevant experience|experience with|"
    r"experience in|background in|proven experience)\b",
    re.IGNORECASE,
)
_PREFERRED_RE = re.compile(
    r"\b(?:preferred|preferably|nice[- ]to[- ]have|bonus|desired|plus|ideal(?:ly)?)\b",
    re.IGNORECASE,
)
_REQUIRED_RE = re.compile(
    r"\b(?:required|must|required to|essential|minimum|need to|ability to|proficien(?:t|cy)|"
    r"strong knowledge|demonstrated)\b",
    re.IGNORECASE,
)

_SKILL_PATTERNS: tuple[tuple[str, str], ...] = (
    ("Python", r"\bpython\b"),
    ("SQL", r"\bsql\b"),
    ("R", r"(?<![A-Za-z])R(?![A-Za-z])"),
    ("Excel", r"\bexcel\b"),
    ("VBA", r"\bvba\b"),
    ("Java", r"\bjava\b"),
    ("C++", r"c\+\+"),
    ("JavaScript", r"\bjavascript\b"),
    ("TypeScript", r"\btypescript\b"),
    ("AWS", r"\baws\b|amazon web services"),
    ("Azure", r"\bazure\b"),
    ("GCP", r"\bgcp\b|google cloud"),
    ("Tableau", r"\btableau\b"),
    ("Power BI", r"\bpower\s*bi\b"),
    ("Bloomberg", r"\bbloomberg\b"),
    ("FactSet", r"\bfactset\b"),
    ("Capital IQ", r"capital\s*iq"),
    ("Financial modeling", r"financial\s+model(?:ing|ling)?"),
    ("Valuation", r"\bvaluation\b|discounted cash flow|\bDCF\b"),
    ("M&A", r"\bm\s*&\s*a\b|mergers?\s+and\s+acquisitions?"),
    ("Accounting", r"\baccount(?:ing|ancy)\b"),
    ("Audit", r"\baudit(?:ing)?\b"),
    ("Risk management", r"risk\s+management|\brisk\b"),
    ("Derivatives", r"\bderivatives?\b"),
    ("Statistics", r"\bstatistics?\b|statistical"),
    ("Machine learning", r"machine\s+learning|\bML\b"),
    ("Data analysis", r"data\s+anal(?:ysis|ytics)"),
    ("Project management", r"project\s+management"),
    ("Research", r"\bresearch\b"),
    ("Presentation", r"presentation\s+skills?|present(?:ing|ation)"),
    ("Communication", r"communication\s+skills?|written\s+and\s+verbal"),
    ("PowerPoint", r"\bpower\s*point\b|\bpptx?\b"),
    ("PitchBook", r"\bpitchbook\b"),
    ("Refinitiv", r"\brefinitiv\b|\bthomson\s+reuters\b"),
    ("Power Query", r"power\s+query"),
    ("SAP", r"\bsap\b"),
    ("SAS", r"\bsas\b"),
    ("Oracle", r"\boracle\b"),
    ("CFA", r"\bcfa\b|chartered\s+financial\s+analyst"),
    ("CPA", r"\bcpa\b|certified\s+public\s+accountant"),
    ("ACCA", r"\bacca\b"),
)


def _skills(required_text: str, preferred_text: str) -> tuple[list[str], list[str]]:
    required: list[str] = []
    preferred: list[str] = []
    for label, expression in _SKILL_PATTERNS:
        if re.search(expression, preferred_text, re.IGNORECASE):
            preferred.append(label)
        if re.search(expression, required_text, re.IGNORECASE):
            required.append(label)
    # A skill explicitly marked preferred should not also be presented as a
    # hard requirement when the same posting repeats it in another section.
    preferred = [item for item in preferred if item not in required]
    return required, preferred


def _first_explicit_sentences(text: str, pattern: re.Pattern[str], limit: int = 8) -> str | None:
    matches: list[str] = []
    for sentence in _sentences(text):
        if pattern.search(sentence) and sentence not in matches:
            matches.append(sentence)
        if len(matches) >= limit:
            break
    return _compact("\n".join(matches), 4000)


_EDUCATION_NON_DEGREE_SCRUB_RE = re.compile(
    r"\b(?:scrum|agile|security|item|vendor|customer|material|project|program|integrated|digital|"
    r"automation|web|post|toast|station|harbou?r)\s+masters?\b|"
    r"\bmasters?\s+(?:data|plan\w*|schedul\w*|agreements?|services?\s+agreements?|technicians?|"
    r"electricians?|plumbers?|mechanics?|instructors?|train\w*|branch\w*|nodes?)\b|"
    r"\bm\.?s\.?\s+(?:office|word|excel|powerpoint|outlook|project|teams|sql|dynamics|windows|azure|365)\b|"
    r"\b(?:to\s+master|ability\s+to\s+master|master\s+(?:the|new|complex|our))\b|"
    r"\bmasters?\s+of\s+(?:multitasking|ceremonies|your\s+craft|the\s+craft|none)\b",
    re.IGNORECASE,
)

_EDUCATION_LEVEL_PATTERNS: tuple[tuple[str, str], ...] = (
    ("High School Diploma / GED", r"\b(?:high\s+school\s*(?:diploma|degree|equivalen\w*|graduate|or\s+g\.?e\.?d\.?|or\s+equivalent|/\s*(?:g\.?e\.?d\.?|college|university|equivalent|diploma))|h\.?s\.?\s+(?:diploma|degree|equivalen\w*|graduate|or\s+g\.?e\.?d\.?)|h\.?s\.?\s*/\s*g\.?e\.?d\.?|general\s+education(?:al)?\s+(?:development|degree|diploma)|(?:diploma\s+or\s+)?(?:\(\s*)?g\.?e\.?d\.?(?:\s*\))?\s*(?:required|preferred|equivalent|diploma|certificate|or\s+(?:higher|above|equivalent)|\+\s*\d+)|secondary\s+school\s*(?:diploma|certificate|graduation|degree|education|or\s+(?:college|university|technical|equivalent|higher)))\b|(?:^|;|\bdegree\b[^.;\n]{0,140})\s*(?:,\s*)?\bor\s+high\s+school\b(?=\s*(?:$|[.,;)]|\+|(?:with|and)\s+\d+))|高中|高卒|고졸"),
    ("Associate Degree", r"\b(?:associate(?:'s)?\s+degree|associates\s+degree|associate(?:'s)?\s*(?:\+\s*\d+|with\s+\d+|or\s+(?:bachelor|higher|above|equivalent)|and/or\s+bachelor)|a\.a\.s\.?|(?:a\.?s\.?|a\.?a\.?)\s*(?:/|\bor\b)\s*(?:b\.?s\.?|b\.?a\.?)\s+degree|(?:an?\s+|with\s+(?:an?\s+)?)(?:as|aa)\s+degree)\b|大专|大專|副学士|副學士|専門卒|短大卒|高専卒"),
    ("Bachelor's Degree", r"\b(?:bachelor(?:'s)?(?:\s+degree)?|b\.?s\.?c\.?|b\.?eng\.?|ba/bs|bs/ba|bs/ms|b\.s\./m\.s\.|undergraduate\s+degree|university\s+degree|college\s+degree|(?:4|four)[- ]year\s+degree)\b|本科|学士|學士|本硕|本碩|大學[／/]碩士|大學(?:及以上|以上)?(?:學歷|學位|畢業)|大卒|학사"),
    ("Master's Degree / MBA", r"\b(?:master's(?:\s+degree)?|masters?\s+degree|m\.?s\.?c\.?|m\.?eng\.?|mba|graduate\s+degree|post-?graduate\s+degree|ms\s*(?:/|or)\s*ph\.?d|m\.s\.)\b|硕士|碩士|硕博|碩博|修士|博士前期|석사"),
    ("Doctorate / PhD", r"\b(?:ph\.?d\.?|doctorate|doctoral\s+degree|d\.?phil\.?)\b|博士(?!\s*前期)|박사"),
    ("Law Degree", r"\b(?:juris\s+doctor|j\.d\.\s+degree|ll\.m\.|ll\.b\.)\b"),
    ("Professional Accounting Qualification", r"\b(?:chartered\s+accountant|\bcpa\b|\bacca\b|ca\s+qualification)\b"),
)


def _education_level(text: str | None) -> str | None:
    """Normalize minimum required degree label explicitly present in a posting."""

    if not text:
        return None
    cleaned = _EDUCATION_NON_DEGREE_SCRUB_RE.sub(" ", text)
    clauses = [c.strip() for c in re.split(r"[;；\n]+|(?<=[.!?。])\s+", cleaned) if c.strip()]
    req_clauses = [c for c in clauses if not _PREFERRED_RE.search(c) or _REQUIRED_RE.search(c)]
    target = "\n".join(req_clauses) if req_clauses else ""
    if not target:
        return None
    # Ordered from lowest to highest academic tier so alternatives ("Bachelor's, Master's, or PhD")
    # return the minimum accepted floor first rather than inflating to PhD.
    academic_tiers = _EDUCATION_LEVEL_PATTERNS[:5]
    for label, expression in academic_tiers:
        if re.search(expression, target, re.IGNORECASE):
            return label
    extras = [
        label for label, expression in _EDUCATION_LEVEL_PATTERNS[5:]
        if re.search(expression, target, re.IGNORECASE)
    ]
    return "; ".join(extras) if extras else None


_COUNTRY_NAME_TO_ISO2: dict[str, str] = {
    "united states": "US", "united states of america": "US", "usa": "US", "us": "US", "u.s.": "US",
    "canada": "CA", "ca": "CA",
    "united kingdom": "GB", "uk": "GB", "gb": "GB", "great britain": "GB", "england": "GB", "scotland": "GB",
    "ireland": "IE", "ie": "IE",
    "germany": "DE", "deutschland": "DE", "de": "DE",
    "france": "FR", "fr": "FR",
    "netherlands": "NL", "nl": "NL",
    "spain": "ES", "es": "ES",
    "italy": "IT", "it": "IT",
    "belgium": "BE", "be": "BE",
    "austria": "AT", "at": "AT",
    "portugal": "PT", "pt": "PT",
    "finland": "FI", "fi": "FI",
    "luxembourg": "LU", "lu": "LU",
    "switzerland": "CH", "ch": "CH",
    "sweden": "SE", "se": "SE",
    "norway": "NO", "no": "NO",
    "denmark": "DK", "dk": "DK",
    "poland": "PL", "pl": "PL",
    "czechia": "CZ", "czech republic": "CZ", "cz": "CZ",
    "hungary": "HU", "hu": "HU",
    "romania": "RO", "ro": "RO",
    "australia": "AU", "au": "AU",
    "new zealand": "NZ", "nz": "NZ",
    "singapore": "SG", "sg": "SG",
    "hong kong": "HK", "hk": "HK",
    "taiwan": "TW", "tw": "TW",
    "japan": "JP", "jp": "JP",
    "south korea": "KR", "korea": "KR", "kr": "KR",
}

_COUNTRY_EXPECTED_CURRENCIES: dict[str, tuple[str, ...]] = {
    "US": ("USD",),
    "CA": ("CAD",),
    "GB": ("GBP",),
    "AU": ("AUD",),
    "NZ": ("NZD",),
    "SG": ("SGD",),
    "HK": ("HKD",),
    "TW": ("TWD",),
    "JP": ("JPY",),
    "KR": ("KRW",),
    "CH": ("CHF",),
    "SE": ("SEK",),
    "NO": ("NOK",),
    "DK": ("DKK",),
    "PL": ("PLN", "EUR"),
    "CZ": ("CZK", "EUR"),
    "HU": ("HUF", "EUR"),
    "RO": ("RON", "EUR"),
    "DE": ("EUR",), "FR": ("EUR",), "NL": ("EUR",), "IE": ("EUR",),
    "ES": ("EUR",), "IT": ("EUR",), "BE": ("EUR",), "AT": ("EUR",),
    "PT": ("EUR",), "FI": ("EUR",), "LU": ("EUR",), "GR": ("EUR",),
    "SK": ("EUR",), "EE": ("EUR",), "LV": ("EUR",), "LT": ("EUR",),
    "SI": ("EUR",), "MT": ("EUR",), "CY": ("EUR",), "HR": ("EUR",),
    "ME": ("EUR",),
}

_BARE_DOLLAR_CURRENCY: dict[str, str] = {
    "US": "USD", "CA": "CAD", "AU": "AUD", "NZ": "NZD", "SG": "SGD",
}

_CURRENCY_MIN_EXPLICIT_ANNUAL: dict[str, float] = {
    "USD": 12000.0, "EUR": 10000.0, "GBP": 10000.0,
    "CAD": 15000.0, "AUD": 18000.0, "NZD": 18000.0,
    "CHF": 18000.0, "SGD": 14000.0, "HKD": 75000.0,
    "TWD": 220000.0, "JPY": 1500000.0, "KRW": 16000000.0,
    "SEK": 120000.0, "NOK": 120000.0, "DKK": 90000.0, "PLN": 36000.0,
}

_CURRENCY_MIN_HOURLY: dict[str, float] = {
    "USD": 5.0, "EUR": 5.0, "GBP": 5.0, "CAD": 6.0, "AUD": 8.0,
    "NZD": 8.0, "CHF": 8.0, "SGD": 5.0, "HKD": 30.0, "TWD": 120.0,
    "JPY": 800.0, "KRW": 7500.0, "SEK": 60.0, "NOK": 60.0, "DKK": 50.0,
}

_EUROZONE_CODES: frozenset[str] = frozenset({
    "DE", "FR", "NL", "IE", "ES", "IT", "BE", "AT", "PT", "FI", "LU",
    "GR", "SK", "EE", "LV", "LT", "SI", "MT", "CY", "HR", "ME",
})

_NON_SALARY_SNIPPET_RE = re.compile(
    r"(?i)\b(?:revenue|funding|raised|valuation|arr|gmv|series\s+[a-f]|aum|"
    r"assets\s+under\s+management|market\s+cap|stipend|relocation|sign-?on\s+bonus|"
    r"signing\s+bonus|reimbursement|401k|401\(k\)|deductible|copay|match\s+up\s+to|"
    r"tuition|wellness|learning\s+budget|education\s+budget)\b"
)

_JURISDICTION_CUE_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("US", re.compile(r"(?i)(?:^|[\s(\[•\-|,;])(?:U\.S\.A?\.?|USA|United\s+States|US\s*(?:based|remote|only|roles?|positions?|locations?|candidates?|employees?|base|pay|salary|range|:|-)|San\s+Francisco|\bSF\b|New\s+York|\bNYC\b|California|Seattle|Austin|Boston|Chicago|Washington\s*,?\s*D\.?C\.?|Colorado|Connecticut|Maryland|Massachusetts|New\s+Jersey|Texas|Virginia)(?=$|[\s:)\],.;/\-])")),
    ("CA", re.compile(r"(?i)(?:^|[\s(\[•\-|,;])(?:Canada|Canadian|Ontario|British\s+Columbia|\bBC\b|Qu[eé]bec|Toronto|Vancouver|Montr[eé]al|Ottawa|Calgary|Edmonton|Charlottetown|Halifax)(?=$|[\s:)\],.;/\-])")),
    ("GB", re.compile(r"(?i)(?:^|[\s(\[•\-|,;])(?:United\s+Kingdom|U\.K\.|UK\s*(?:based|remote|only|roles?|positions?|locations?|salary|range|:|-)|London|England|Scotland|Manchester|Edinburgh)(?=$|[\s:)\],.;/\-])")),
    ("IE", re.compile(r"(?i)(?:^|[\s(\[•\-|,;])(?:Ireland|Irish|Dublin|Cork|Galway)(?=$|[\s:)\],.;/\-])")),
    ("DE", re.compile(r"(?i)(?:^|[\s(\[•\-|,;])(?:Germany|Deutschland|Berlin|Munich|M[uü]nchen|Hamburg|Frankfurt|Freiburg|Stuttgart)(?=$|[\s:)\],.;/\-])")),
    ("FR", re.compile(r"(?i)(?:^|[\s(\[•\-|,;])(?:France|French|Paris|Lyon|Toulouse)(?=$|[\s:)\],.;/\-])")),
    ("NL", re.compile(r"(?i)(?:^|[\s(\[•\-|,;])(?:Netherlands|Dutch|Amsterdam|Rotterdam|Utrecht)(?=$|[\s:)\],.;/\-])")),
    ("EU", re.compile(r"(?i)(?:^|[\s(\[•\-|,;])(?:EU|Europe|European|EMEA|Eurozone)(?=$|[\s:)\],.;/\-])")),
    ("CH", re.compile(r"(?i)(?:^|[\s(\[•\-|,;])(?:Switzerland|Swiss|Z[uü]rich|Geneva|Basel)(?=$|[\s:)\],.;/\-])")),
    ("AU", re.compile(r"(?i)(?:^|[\s(\[•\-|,;])(?:Australia|Australian|Sydney|Melbourne|Brisbane|Perth)(?=$|[\s:)\],.;/\-])")),
    ("NZ", re.compile(r"(?i)(?:^|[\s(\[•\-|,;])(?:New\s+Zealand|Auckland|Wellington)(?=$|[\s:)\],.;/\-])")),
    ("SG", re.compile(r"(?i)(?:^|[\s(\[•\-|,;])Singapore(?=$|[\s:)\],.;/\-])")),
    ("JP", re.compile(r"(?i)(?:^|[\s(\[•\-|,;])(?:Japan|Tokyo|Osaka)(?=$|[\s:)\],.;/\-])")),
    ("HK", re.compile(r"(?i)(?:^|[\s(\[•\-|,;])Hong\s+Kong(?=$|[\s:)\],.;/\-])")),
    ("TW", re.compile(r"(?i)(?:^|[\s(\[•\-|,;])(?:Taiwan|Taipei|Hsinchu)(?=$|[\s:)\],.;/\-])")),
)


def _detect_salary_currency_code(raw: str, country_code: str | None = None) -> str | None:
    if not raw:
        return None
    checks: tuple[tuple[str, str], ...] = (
        (r"(?i)\b(?:HKD|HK)\$", "HKD"),
        (r"(?i)\b(?:SGD|S)\$", "SGD"),
        (r"(?i)\b(?:CAD|CA|C)\$", "CAD"),
        (r"(?i)\b(?:AUD|AU|A)\$", "AUD"),
        (r"(?i)\b(?:NZD|NZ)\$", "NZD"),
        (r"(?i)\b(?:NTD|NT)\$|\bTWD\b", "TWD"),
        (r"(?i)\bUS\$|\bUSD\$?", "USD"),
        (r"(?i)\b(USD|EUR|GBP|CAD|AUD|NZD|SGD|HKD|TWD|CHF|SEK|NOK|DKK|PLN|CZK|HUF|RON|CNY|RMB|JPY|KRW|INR)\b", ""),
        (r"€", "EUR"),
        (r"£", "GBP"),
    )
    for pat, code in checks:
        m = re.search(pat, raw)
        if m:
            return code or m.group(1).upper()
    if "¥" in raw:
        return "JPY" if country_code == "JP" else "CNY"
    if "$" in raw:
        if country_code and country_code in _BARE_DOLLAR_CURRENCY:
            return _BARE_DOLLAR_CURRENCY[country_code]
        return "USD"
    return None


def _resolve_target_country_code(country: str | None, location: str | None) -> str | None:
    # Prefer the primary office segment of `location` before `;` (multi-office rows
    # like "New York, NY, USA; Dublin, Ireland" have primary country US).
    primary_loc = (location or "").split(";")[0].strip()
    for probe in (primary_loc, country or ""):
        clean = probe.strip().lower()
        if not clean:
            continue
        if clean in _COUNTRY_NAME_TO_ISO2:
            return _COUNTRY_NAME_TO_ISO2[clean]
        for name, iso2 in _COUNTRY_NAME_TO_ISO2.items():
            if len(name) >= 4 and re.search(rf"(?<![a-z]){re.escape(name)}(?![a-z])", clean):
                return iso2
        if re.search(r"(?:^|[\s,])(?:USA|U\.S\.A\.?|U\.S\.)(?:$|[\s,])", probe, re.IGNORECASE):
            return "US"
        if re.search(r"(?:^|[\s,])(?:GB|UK|GBR)(?:$|[\s,])", probe):
            return "GB"
        parts = [p.strip() for p in probe.split(",") if p.strip()]
        if parts:
            tail = parts[-1]
            if tail == "CA" and any(p.upper() in {"ON", "QC", "BC", "AB", "MB", "NS", "NB", "SK", "NL"} or "canada" in p.lower() for p in parts[:-1]):
                return "CA"
            if tail in {"AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "FL", "GA", "HI", "ID", "IL", "IN", "IA", "KS", "KY", "LA", "ME", "MD", "MA", "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH", "NJ", "NM", "NY", "NC", "ND", "OH", "OK", "OR", "PA", "RI", "SC", "SD", "TN", "TX", "UT", "VT", "VA", "WA", "WV", "WI", "WY", "DC"}:
                return "US"
    return None


def _is_currency_compatible(currency: str | None, country_code: str | None) -> bool:
    if not currency or not country_code:
        return True
    expected = _COUNTRY_EXPECTED_CURRENCIES.get(country_code.upper())
    if not expected:
        return True
    return currency.upper() in expected


def _detect_local_cue(before_text: str, after_text: str) -> str | None:
    best_before: tuple[int, str] | None = None
    for code, pat in _JURISDICTION_CUE_PATTERNS:
        for m in pat.finditer(before_text):
            end = m.end()
            if best_before is None or end > best_before[0]:
                best_before = (end, code)
    if best_before is not None:
        return best_before[1]
    best_after: tuple[int, str] | None = None
    for code, pat in _JURISDICTION_CUE_PATTERNS:
        m = pat.search(after_text)
        if m and (best_after is None or m.start() < best_after[0]):
            best_after = (m.start(), code)
    return best_after[1] if best_after is not None else None


def _cue_matches_country(cue: str, target_cc: str) -> bool:
    if cue == target_cc:
        return True
    if cue == "EU" and target_cc in _EUROZONE_CODES:
        return True
    return False


_MIXED_CURRENCY_SPLIT_RE = re.compile(
    r"(?i)^([^\n–—-]+?\b(?:USD|CAD|AUD|NZD|GBP|EUR|CHF|SGD|HKD|TWD|JPY|KRW)\b)\s*(?:-|–|—|to)\s*(.+\b(?:USD|CAD|AUD|NZD|GBP|EUR|CHF|SGD|HKD|TWD|JPY|KRW)\b.*)$"
)


def _extract_salary_from_text_candidates(
    text: str,
    target_cc: str | None,
) -> list[tuple[int, int, str, str | None]]:
    """Return scored `(score, position, normalized_text, currency)` salary candidates."""

    if not text:
        return []
    cur_tok = r"(?:\b(?:USD|CAD|AUD|NZD|HKD|SGD|NTD)\s*\$|\b(?:US|CA|AU|NZ|HK|NT|S|C|A)\$|[$£€¥]|\b(?:USD|CAD|AUD|NZD|GBP|EUR|CHF|SEK|NOK|DKK|PLN|CZK|HUF|RON|TWD|HKD|SGD|CNY|RMB|JPY|KRW)\b)"
    suf_cur = r"(?:\b(?:USD|CAD|AUD|NZD|GBP|EUR|CHF|SEK|NOK|DKK|PLN|CZK|HUF|RON|TWD|HKD|SGD|CNY|RMB|JPY|KRW)\b|€|£)"
    amt_tok = r"(?:\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d{1,3}(?:\.\d{3})+(?!\d)|\d{4,8}(?:\.\d{1,2})?|\d{1,3}(?:\.\d{1,2})?\s*[kK]|\d{2,3}(?:\.\d{1,2})?)(?!\d)"
    sep = r"\s*(?:-|–|—|~|to)\s*"
    period_sfx = r"(?:\s*(?:per\s*(?:year|yr|annum|month|mo|week|wk|day|hour|hr)|/\s*(?:yr|year|mo|month|wk|week|day|hr|hour)|annually|yearly|hourly|monthly|base\s+salary))?"
    range_core = (
        rf"(?:{cur_tok}\s*{amt_tok}(?:\s*\(?{suf_cur}\)?)?"
        rf"(?:(?:{sep}(?:{cur_tok})?|\s+and\s+{cur_tok})\s*{amt_tok})?(?:\s*\(?{suf_cur}\)?)?"
        rf"|{amt_tok}(?:\s*{suf_cur})?{sep}{amt_tok}\s*{suf_cur})"
        rf"{period_sfx}"
    )

    label_re = re.compile(
        r"(?i)\b(?:salary(?:\s+range|\s+band)?|compensation(?:\s+range)?|base\s+(?:salary|pay|annual\s+salary)|"
        r"annual\s+(?:base\s+)?salary|pay\s+(?:range|band|scale)|hourly\s+(?:rate|pay|range)|"
        r"individual\s+pay\s+is\s+determined|starting\s+(?:salary|pay))\b"
    )
    range_re = re.compile(rf"(?i)({range_core})")
    country_line_re = re.compile(
        rf"(?im)(?:^|\r?\n)\s*(?:US|U\.S\.|USA|United\s+States|SF|San\s+Francisco|NYC|New\s+York|California|"
        rf"Canada|Ontario|UK|U\.K\.|United\s+Kingdom|London|Ireland|Dublin|EU|Europe|Germany|Berlin|France|Paris|"
        rf"Netherlands|Amsterdam|Switzerland|Zurich|Australia|Sydney|Singapore|Japan|Tokyo)\s*(?::|-|–)?\s*({range_core})"
    )

    scored: list[tuple[int, int, str, str | None]] = []
    seen: set[tuple[int, str]] = set()

    def collect(raw_match: str, pos: int, boost: int, guard_min: int) -> None:
        pieces: list[tuple[str, int]] = []
        mixed = _MIXED_CURRENCY_SPLIT_RE.match(raw_match.strip())
        if mixed:
            c1 = _detect_salary_currency_code(mixed.group(1))
            c2 = _detect_salary_currency_code(mixed.group(2))
            if c1 and c2 and c1 != c2:
                pieces.append((mixed.group(1).strip(), 0))
                pieces.append((mixed.group(2).strip(), max(0, raw_match.find(mixed.group(2).strip()))))
        if not pieces:
            pieces.append((raw_match.strip(), 0))

        for piece, rel_off in pieces:
            p = pos + rel_off
            guard_ctx = text[max(guard_min, p - 45): p + len(piece) + 35]
            if _NON_SALARY_SNIPPET_RE.search(guard_ctx):
                continue
            normalized = _normalize_compensation(piece, allow_bare_numeric=False)
            if not normalized:
                continue

            raw_before = text[max(0, p - 140): p]
            nl = max(raw_before.rfind("\n"), raw_before.rfind("\r"))
            same_line = raw_before[nl + 1:] if nl >= 0 else raw_before
            before_cue = same_line if same_line.strip() else raw_before[-80:]
            clause_parts = re.split(r"(?i)(?:[.;]\s+|\band\s+between\b|\bor\s+between\b)", before_cue)
            if len(clause_parts) > 1:
                before_cue = clause_parts[-1]
            raw_after = text[p + len(piece): p + len(piece) + 90]
            after_cut = re.search(r"[\r\n.;]", raw_after)
            after_cue = raw_after[:after_cut.start()] if after_cut else raw_after

            cue = _detect_local_cue(before_cue, after_cue)
            disambig_cc = cue if (cue and cue != "EU") else target_cc
            cur = _detect_salary_currency_code(normalized, disambig_cc)
            if not cur:
                continue
            key = (p // 8, f"{cur}|{normalized}")
            if key in seen:
                continue
            seen.add(key)

            score = boost
            nums = re.findall(r"\d[\d,]*(?:\.\d+)?", normalized)
            if len(nums) >= 2:
                score += 60
            if target_cc:
                if _is_currency_compatible(cur, target_cc):
                    score += 1000
                else:
                    score -= 400
                if cue:
                    score += 500 if _cue_matches_country(cue, target_cc) else -600
            scored.append((score, p, normalized, cur))

    for lm in label_re.finditer(text):
        w_start = lm.end()
        window = "\n".join(text[w_start: w_start + 800].splitlines()[:12])
        for rm in range_re.finditer(window):
            collect(rm.group(1), w_start + rm.start(1), 120, lm.start())

    for cm in country_line_re.finditer(text):
        collect(cm.group(1), cm.start(1), 110, cm.start())

    for rm in range_re.finditer(text):
        # Free-body fallback requires explicit pay period or range to stay noise-free.
        candidate_str = rm.group(1)
        if re.search(r"(?i)(?:per\s*(?:year|yr|annum|month|hour|hr)|/\s*(?:yr|year|mo|month|hr|hour)|annually|hourly|monthly)", candidate_str):
            collect(candidate_str, rm.start(1), 80, max(0, rm.start(1) - 60))

    return scored


def _salary(
    text: str,
    payload: Mapping[str, Any],
    *,
    location: str | None = None,
    country: str | None = None,
) -> str | None:
    target_cc = _resolve_target_country_code(country, location)
    explicit = _payload_value(
        payload,
        "compensation", "salary", "salaryRange", "salary_range", "baseSalary",
        "basePay", "payRange", "primaryLocationFullTimeSalaryRange",
    )
    normalized_explicit = (
        _normalize_compensation(explicit, allow_bare_numeric=True)
        if explicit not in (None, "", [])
        else None
    )

    if normalized_explicit:
        if not target_cc:
            return normalized_explicit
        explicit_cur = _detect_salary_currency_code(normalized_explicit, target_cc)
        if _is_currency_compatible(explicit_cur, target_cc):
            return normalized_explicit
        # Multi-country rescue: payload carries a foreign currency (e.g. UK GBP on
        # a US posting or previously extracted Ireland EUR on a US Google posting).
        # Prefer a local-country band from the JD if present.
        candidates = _extract_salary_from_text_candidates(text, target_cc)
        if candidates:
            candidates.sort(key=lambda item: (-item[0], item[1]))
            best_score, _, best_text, best_cur = candidates[0]
            if best_cur and _is_currency_compatible(best_cur, target_cc) and best_score >= 800:
                return best_text
        return normalized_explicit

    candidates = _extract_salary_from_text_candidates(text, target_cc)
    if not candidates:
        return None
    if not target_cc:
        labeled = [c for c in candidates if c[0] >= 120]
        if labeled:
            labeled.sort(key=lambda item: item[1])
            return labeled[0][2]
        candidates.sort(key=lambda item: (-item[0], item[1]))
        return candidates[0][2]
    candidates.sort(key=lambda item: (-item[0], item[1]))
    return candidates[0][2]


def extract_structured_fields(
    title: str,
    description: str | None,
    payload: Mapping[str, Any] | None = None,
    *,
    location: str | None = None,
    country: str | None = None,
) -> dict[str, Any]:
    """Return only explicit, reproducible structured fields from a job record."""

    raw_payload = payload or {}
    candidates = [description or ""]
    detail = raw_payload.get("detail_payload")
    if isinstance(detail, Mapping):
        for key in (
            "jobDescription", "ExternalDescriptionStr", "ExternalResponsibilitiesStr",
            "ExternalQualificationsStr", "ShortDescriptionStr", "description", "content",
        ):
            value = detail.get(key)
            if value not in (None, ""):
                candidates.append(str(value))
    for key in (
        "description_html", "content", "description", "ExternalResponsibilitiesStr",
        "ExternalQualificationsStr", "ShortDescriptionStr",
    ):
        value = raw_payload.get(key)
        if value not in (None, ""):
            candidates.append(str(value))
    text = max((html_to_text(item) for item in candidates), key=len, default="")
    sections = _sections(text)
    qualification_section = sections.get("qualifications", "")
    preferred_section = sections.get("preferred", "")
    preferred_sentences = "\n".join(
        sentence for sentence in _sentences(qualification_section)
        if _PREFERRED_RE.search(sentence)
    )
    preferred_text = "\n".join(item for item in (preferred_section, preferred_sentences) if item)
    preferred_body_fallback = False
    if not preferred_text:
        preferred_text = _fallback_sentences(text, _PREFERRED_RE, limit=8) or ""
        preferred_body_fallback = bool(preferred_text)
    required_sentences = "\n".join(
        sentence for sentence in _sentences(qualification_section)
        if not _PREFERRED_RE.search(sentence)
    )
    if not required_sentences:
        required_sentences = "\n".join(
            sentence for sentence in _sentences(text) if _REQUIRED_RE.search(sentence)
        )
    required_skill_text = "\n".join(
        item for item in (required_sentences, sections.get("responsibilities", "")) if item
    )
    required_skills, preferred_skills = _skills(required_skill_text, preferred_text)
    explicit_required_skills = _payload_list(
        raw_payload, "required_skills", "requiredSkills", "mustHaveSkills", "keySkills",
        "requiredCompetencies", "requiredCapabilities", "essentialSkills", "skills",
    )
    explicit_preferred_skills = _payload_list(
        raw_payload, "preferred_skills", "preferredSkills", "preferredQualifications",
        "desiredSkills", "niceToHaveSkills", "preferredCompetencies", "desiredCompetencies",
    )
    for skill in explicit_required_skills:
        if skill not in required_skills:
            required_skills.append(skill)
    for skill in explicit_preferred_skills:
        if skill not in preferred_skills and skill not in required_skills:
            preferred_skills.append(skill)

    result: dict[str, Any] = {
        "structured_extraction_version": STRUCTURED_EXTRACTION_VERSION,
        "structured_extraction_method": "deterministic_rules",
    }
    explicit_responsibilities = _payload_text(
        raw_payload, "responsibilities", "ExternalResponsibilitiesStr", "jobResponsibilities",
    )
    explicit_qualifications = _payload_text(
        raw_payload, "qualifications", "ExternalQualificationsStr", "jobQualifications",
    )
    inferred_fields: set[str] = set()
    if _looks_like_full_body(explicit_responsibilities, text):
        responsibilities = sections.get("responsibilities")
        if not responsibilities:
            responsibilities = _fallback_sentences(text, _RESPONSIBILITY_ACTION_RE)
            if responsibilities:
                inferred_fields.add("responsibilities")
    else:
        responsibilities = max(
            (value for value in (sections.get("responsibilities"), explicit_responsibilities) if value),
            key=len,
            default=None,
        )
    if not responsibilities and not explicit_responsibilities:
        responsibilities = _fallback_sentences(text, _RESPONSIBILITY_ACTION_RE)
        if responsibilities:
            inferred_fields.add("responsibilities")
    if _looks_like_full_body(explicit_qualifications, text):
        qualifications = sections.get("qualifications")
        if not qualifications:
            qualifications = _fallback_sentences(text, _QUALIFICATION_SIGNAL_RE)
            if qualifications:
                inferred_fields.add("qualifications")
    else:
        qualifications = max(
            (value for value in (sections.get("qualifications"), explicit_qualifications) if value),
            key=len,
            default=None,
        )
    if not qualifications and not explicit_qualifications:
        qualifications = _fallback_sentences(text, _QUALIFICATION_SIGNAL_RE)
        if qualifications:
            inferred_fields.add("qualifications")
    if qualifications and responsibilities and _same_normalized_text(qualifications, responsibilities):
        # A generic body sentence can satisfy both heuristics. Prefer a
        # stronger requirement signal. If an ATS repeated the full body into
        # both JSON-LD fields, leave qualifications unknown rather than
        # presenting the same evidence twice.
        stronger = _fallback_sentences(text, _QUALIFICATION_STRONG_RE)
        if stronger and not _same_normalized_text(stronger, responsibilities):
            qualifications = stronger
        elif (
            "qualifications" in inferred_fields
            or _looks_like_full_body(explicit_responsibilities, text)
            or _looks_like_full_body(explicit_qualifications, text)
            or len(_clean_text(qualifications)) < 200
        ):
            qualifications = None
    if responsibilities:
        result["responsibilities"] = responsibilities
    if qualifications:
        result["qualifications"] = qualifications
        # ``qualification`` is the legacy singular key used by older rows and
        # by the API model. Keep it as an alias of the same published section;
        # it is not a second, independently missing fact.
        result["qualification"] = qualifications
    education = _payload_text(
        raw_payload, "education", "StudyLevel", "educationRequirements", "EducationLevel",
        "education_level", "educationLevel", "minimumEducation", "degreeRequirement",
        limit=4000,
    ) or sections.get("education") or _first_explicit_sentences(qualifications or text, _EDUCATION_RE)
    if education:
        result["education"] = education
    experience = _payload_text(
        raw_payload, "experience", "Experience", "experienceRequirements", "YearsOfExperience",
        "yearsOfExperience", "minimumExperience", "experienceLevel",
        limit=4000,
    ) or sections.get("experience") or _first_explicit_sentences(qualifications or text, _EXPERIENCE_RE)
    if experience:
        result["experience"] = experience
    if required_skills:
        result["required_skills"] = required_skills
    if preferred_skills:
        result["preferred_skills"] = preferred_skills
        if preferred_body_fallback:
            inferred_fields.add("preferred_skills")

    employment_type = _payload_value(
        raw_payload, "employment_type", "EmploymentType", "JobSchedule", "WorkerType", "WorkerTypeName",
        "JobType", "timeType", "ContractType", "employmentType", "employeeType",
    )
    if employment_type in (None, "", []):
        employment_type = sections.get("employment_type")
    if employment_type in (None, "", []):
        match = re.search(r"\b(full[- ]time|part[- ]time|internship|temporary|permanent|contract(?:or)?)\b", text, re.IGNORECASE)
        employment_type = match.group(1) if match else None
    if employment_type not in (None, "", []):
        result["employment_type"] = _stringify_value(employment_type)

    workplace_type = _payload_value(
        raw_payload, "workplace_type", "WorkplaceType", "WorkplaceTypeCode", "workplaceType",
        "workLocationType", "locationType",
    )
    if workplace_type in (None, "", []):
        workplace_type = _compact(sections.get("workplace"), 500)
    if workplace_type in (None, "", []):
        match = re.search(r"\b(remote|hybrid|on[- ]site|onsite|in[- ]office)\b", text, re.IGNORECASE)
        workplace_type = match.group(1) if match else None
    if workplace_type not in (None, "", []):
        result["workplace_type"] = _stringify_value(workplace_type)

    remote_type = _payload_text(
        raw_payload, "remote_type", "remoteType", "remoteWorkType", "telecommuteType",
        "workplaceType", "WorkplaceType", "WorkplaceTypeCode", "workLocationType",
        limit=500,
    )
    if not remote_type:
        remote_type = _compact(sections.get("workplace"), 500)
    if not remote_type:
        match = re.search(r"\b(remote|hybrid|on[- ]site|onsite|in[- ]office)\b", text, re.IGNORECASE)
        remote_type = match.group(1) if match else None
    if remote_type:
        result["remote_type"] = remote_type

    work_arrangement = _payload_text(
        raw_payload, "work_arrangement", "workArrangement", "work_arrangement_type",
        "workLocationType", "locationType", "workplaceType", "WorkplaceType",
        limit=500,
    )
    if not work_arrangement:
        work_arrangement = _compact(sections.get("workplace"), 500)
    if work_arrangement:
        result["work_arrangement"] = work_arrangement

    salary_value = _payload_value(
        raw_payload, "salary_range", "salaryRange", "basePay", "baseSalary",
        "primaryLocationFullTimeSalaryRange", "payRange", "compensation", "salary",
    )
    salary_range = _normalize_compensation(salary_value, allow_bare_numeric=True)
    if salary_range:
        result["salary_range"] = salary_range

    explicit_education_level = _payload_text(
        raw_payload, "education_level", "educationLevel", "StudyLevel",
        "minimumEducation", "degreeRequirement", limit=1000,
    )
    education_level = explicit_education_level or _education_level(education)
    if education_level:
        result["education_level"] = education_level

    qualification = _payload_text(
        raw_payload, "qualification", "qualificationSummary", "requiredQualifications",
        "ExternalQualificationsStr", "jobQualifications", limit=4000,
    )
    if result.get("qualifications"):
        # Keep the legacy singular alias tied to the canonical plural field;
        # some ATS payloads expose a stale, duplicated singular value.
        result["qualification"] = result["qualifications"]
    elif qualification:
        duplicate_short_alias = (
            result.get("responsibilities")
            and _same_normalized_text(qualification, result["responsibilities"])
            and (
                len(_clean_text(qualification)) < 200
                or _looks_like_full_body(qualification, text)
            )
        )
        if not duplicate_short_alias:
            result["qualification"] = qualification
            result["qualifications"] = qualification

    compensation = _salary(text, raw_payload, location=location, country=country)
    if compensation:
        result["compensation"] = compensation
        # If `_salary` rescued a country-compatible salary over a foreign-currency
        # payload value, keep `salary_range` aligned with the rescued value.
        if salary_range and compensation != salary_range:
            result["salary_range"] = compensation

    # These pairs describe one public fact under different ATS/API names. Fill
    # the missing alias so downstream consumers do not mistake a schema alias
    # for missing evidence.
    if result.get("workplace_type") and not result.get("work_arrangement"):
        result["work_arrangement"] = result["workplace_type"]
    elif result.get("work_arrangement") and not result.get("workplace_type"):
        result["workplace_type"] = result["work_arrangement"]
    if result.get("compensation") and not result.get("salary_range"):
        result["salary_range"] = result["compensation"]
    elif result.get("salary_range") and not result.get("compensation"):
        result["compensation"] = result["salary_range"]

    additional_locations = _payload_value(
        raw_payload, "additional_locations", "additionalLocations", "secondaryLocations", "otherWorkLocations",
    )
    if isinstance(additional_locations, list) and additional_locations:
        result["additional_locations"] = additional_locations

    date_posted = _payload_value(
        raw_payload, "date_posted", "ExternalPostedStartDate", "PostedDate", "PublicationStartDate",
        "applicationDate", "postedOn", "first_published",
    )
    if date_posted not in (None, "", []):
        result["date_posted"] = _stringify_value(date_posted)
    valid_through = _payload_value(raw_payload, "valid_through", "ExternalPostedEndDate", "PostingEndDate", "validThrough")
    if valid_through not in (None, "", []):
        result["valid_through"] = _stringify_value(valid_through)

    # Preserve optional facts that are useful to an AI selector without
    # treating their absence as a failed or incomplete crawl.
    extended_sections = _extended_sections(text)
    for field, names in _EXTENDED_PAYLOAD_NAMES.items():
        value = _payload_text(raw_payload, *names, limit=6000) or extended_sections.get(field)
        if value:
            result[field] = value

    if inferred_fields:
        result["_structured_inferred_fields"] = sorted(inferred_fields)
        result["structured_extraction_method"] = "deterministic_rules+body_fallback"

    return result


def structured_missing_fields(payload: Mapping[str, Any], *, required_skills: list | None = None,
                              preferred_skills: list | None = None) -> list[str]:
    missing: list[str] = []
    if payload.get("responsibilities") in (None, "", []):
        missing.append("responsibilities")
    if payload.get("qualifications") in (None, "", []) and payload.get("qualification") in (None, "", []):
        # Report the canonical plural name only. The singular key is an API
        # alias for the same qualifications section.
        missing.append("qualifications")
    if payload.get("education") in (None, "", []):
        missing.append("education")
    if payload.get("education_level") in (None, "", []):
        # Education text and its normalized level are related but distinct
        # facts; the latter is required only when the posting exposes a clear
        # degree level (the extractor derives it when possible).
        missing.append("education_level")
    if payload.get("experience") in (None, "", []):
        missing.append("experience")
    if payload.get("employment_type") in (None, "", []):
        missing.append("employment_type")
    if payload.get("workplace_type") in (None, "", []) and payload.get("work_arrangement") in (None, "", []):
        missing.append("workplace_type")
    if payload.get("remote_type") in (None, "", []):
        missing.append("remote_type")
    if payload.get("compensation") in (None, "", []) and payload.get("salary_range") in (None, "", []):
        missing.append("compensation")
    if not (required_skills or payload.get("required_skills")):
        missing.append("required_skills")
    if not (preferred_skills or payload.get("preferred_skills")):
        missing.append("preferred_skills")
    return missing
