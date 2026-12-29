import asyncio
import hashlib
import json
import re
import unicodedata
from datetime import date, datetime, timedelta, timezone
from enum import Enum
from typing import Any
from urllib.parse import urlparse

import httpx
from sqlalchemy import and_, case, func, or_, select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.workday_pacing import WorkdayCooldown, workday_is_paused
from app.connectors import AppleCareersConnector, BeesiteConnector, EightfoldConnector, MicrosoftCareersConnector, OracleHCMConnector, RawJob, ShopifyCareersConnector, SmartRecruitersConnector, SuccessFactorsConnector, WorkdayConnector, fetch_public_detail, get_connector
from app.enrichment import extract_with_llm
from app.models import Company, CompanySource, CrawlRun, Job, JobLifecycleEvent, JobStatus, SyncEvent
from app.structured_extract import (
    STRUCTURED_EXTRACTION_VERSION,
    html_to_text,
    _payload_text,
    _payload_value,
    _normalize_compensation,
    _stringify_value,
    extract_structured_fields,
    structured_missing_fields,
)


def _hash(value: str) -> str:
    return hashlib.sha256(value.strip().lower().encode()).hexdigest()


_OFFICIAL_DATE_POSTED_KEYS = (
    "date_posted",
    "published_date",
    "publishedAt",
    "published_at",
    "publishedDate",
    "datePosted",
    "datePostedISO",
    "first_published",
    "firstPublished",
    "ExternalPostedStartDate",
    "PostedDate",
    "PublicationStartDate",
    "postedOn",
    "postedDate",
    "posted_date",
    "createdAt",
    "created_at",
)


def _parse_official_timestamp_utc(value: Any) -> datetime | None:
    """Parse an explicit official timestamp (ISO-8601 or unix epoch) into UTC datetime."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        num = float(value)
        if num <= 0:
            return None
        if num >= 1e16:
            num = num / 1_000_000.0
        elif num >= 1e11:
            num = num / 1_000.0
        elif num < 1e9:
            return None
        try:
            return datetime.fromtimestamp(num, tz=timezone.utc)
        except (OverflowError, OSError, ValueError):
            return None
    raw = str(value).strip()
    if not raw:
        return None
    if re.fullmatch(r"\d+(\.\d+)?", raw):
        return _parse_official_timestamp_utc(float(raw))
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", raw):
        raw = f"{raw}T00:00:00+00:00"
    elif raw.endswith(("Z", "z")):
        raw = raw[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(raw)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def _extract_official_posted_dt(payload: dict[str, Any] | None) -> tuple[datetime | None, str | None]:
    """Return the latest valid official posted timestamp found in a payload dict."""
    if not isinstance(payload, dict):
        return None, None
    containers: list[dict[str, Any]] = [payload]
    detail = payload.get("detail_payload")
    if isinstance(detail, dict):
        containers.append(detail)
    best_dt: datetime | None = None
    best_iso: str | None = None
    for container in containers:
        for key in _OFFICIAL_DATE_POSTED_KEYS:
            val = container.get(key)
            if val in (None, "", []):
                continue
            dt = _parse_official_timestamp_utc(val)
            if dt is None:
                continue
            if best_dt is None or dt > best_dt:
                best_dt = dt
                best_iso = dt.strftime("%Y-%m-%dT%H:%M:%SZ")
    return best_dt, best_iso


def _newer_official_date_posted(
    existing_payload: dict[str, Any] | None,
    incoming_payload: dict[str, Any] | None,
    now: datetime,
) -> str | None:
    """Return canonical ISO date_posted when incoming carries a strictly newer official date.

    Rejects implausible dates (<2015 or >24h in the future) and never fabricates
    a timestamp when the ATS itself did not advance its official posted date.
    """
    incoming_dt, incoming_iso = _extract_official_posted_dt(incoming_payload)
    if incoming_dt is None or incoming_iso is None:
        return None
    if incoming_dt.year < 2015 or incoming_dt > (now + timedelta(hours=24)):
        return None
    existing_dt, _ = _extract_official_posted_dt(existing_payload)
    if existing_dt is None or incoming_dt > existing_dt:
        return incoming_iso
    return None


_FEED_STRUCTURED_FIELDS = (
    "date_posted", "valid_through", "employment_type", "workplace_type",
    "remote_type", "work_arrangement", "responsibilities", "qualifications",
    "qualification", "education", "education_level", "experience",
    "compensation", "salary_range", "additional_locations", "team_context",
    "benefits", "application_process", "work_authorization", "travel",
    "application_deadline", "recruiting_program",
)


def _feed_content_signature(job: Job) -> str:
    """Hash only values that the downstream site is allowed to display.

    Crawl timestamps, retry state and detail-probe diagnostics are intentionally
    excluded. They change frequently but must not turn an otherwise unchanged
    role into a new downstream feed event.
    """

    payload = dict(job.raw_payload or {})
    projection = {
        "external_job_id": job.external_job_id,
        "source_type": job.source_type,
        "source_url": job.source_url,
        "title": job.title,
        "description": job.description,
        "location": job.location,
        "country": job.country,
        "city": job.city,
        "city_source": job.city_source,
        "department": job.department,
        "industry": job.industry,
        "job_function": job.job_function,
        "level": job.level,
        "required_skills": job.required_skills or [],
        "preferred_skills": job.preferred_skills or [],
        "visa_sponsorship": job.visa_sponsorship,
        "status": job.status.value if isinstance(job.status, JobStatus) else str(job.status),
        "closed_at": job.closed_at.isoformat() if job.closed_at else None,
        "structured": {name: getattr(job, name) for name in _FEED_STRUCTURED_FIELDS},
        "structured_field_sources": payload.get("structured_field_sources") or {},
        "enrichment_field_sources": payload.get("enrichment_field_sources") or {},
        "description_source": payload.get("description_source"),
        "description_status": payload.get("description_status"),
        "detail_status": payload.get("detail_status"),
    }
    serialized = json.dumps(projection, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(serialized.encode("utf-8")).hexdigest()


def refresh_feed_revision(job: Job, previous_signature: str | None, now: datetime) -> bool:
    """Advance the downstream cursor only when public job data changed."""

    payload = dict(job.raw_payload or {})
    payload.pop("feed_content_signature", None)
    job.raw_payload = payload
    signature = _feed_content_signature(job)
    payload["feed_content_signature"] = signature
    job.raw_payload = payload
    changed = signature != previous_signature
    if changed:
        job.feed_updated_at = now
    return changed


def identity_hash(company_id: str, title: str, location: str | None) -> str:
    return _hash(f"{company_id}|{title}|{location or ''}")


def _limit_text(value: str | None, maximum: int) -> str | None:
    return value[:maximum] if value else value


def _official_description(payload: dict[str, Any]) -> str | None:
    """Extract a public posting body when a connector only returned its JSON."""

    return _payload_text(
        payload,
        # Prefer full/detail fields over short listing teasers.
        "jobDescription", "ExternalDescriptionStr", "descriptionHtml", "jobDescriptionHtml",
        "contentHtml", "content", "postingDescription", "jobPostingDescription",
        "description",
        limit=30000,
    )


# Country inference is deliberately table-driven: a location's last segment is
# often a US state code, a city, or an ATS placeholder, none of which is a
# country.  Keep the table local to this module so the collector image keeps
# the same dependency surface.
_COUNTRY_NAME_ALIASES: tuple[tuple[str, str], ...] = (
    ("united states of america", "United States"),
    ("united states", "United States"),
    ("u s a", "United States"),
    ("usa", "United States"),
    ("u s", "United States"),
    ("us", "United States"),
    ("united kingdom", "United Kingdom"),
    ("great britain", "United Kingdom"),
    ("northern ireland", "United Kingdom"),
    ("england", "United Kingdom"),
    ("scotland", "United Kingdom"),
    ("wales", "United Kingdom"),
    ("u k", "United Kingdom"),
    ("uk", "United Kingdom"),
    ("canada", "Canada"),
    ("australia", "Australia"),
    ("new zealand", "New Zealand"),
    ("singapore", "Singapore"),
    ("hong kong", "Hong Kong"),
    ("macau", "Macau"),
    ("macao", "Macau"),
    ("india", "India"),
    ("japan", "Japan"),
    ("germany", "Germany"),
    ("deutschland", "Germany"),
    ("france", "France"),
    ("netherlands", "Netherlands"),
    ("the netherlands", "Netherlands"),
    ("holland", "Netherlands"),
    ("nederland", "Netherlands"),
    ("ireland", "Ireland"),
    ("republic of ireland", "Ireland"),
    ("switzerland", "Switzerland"),
    ("schweiz", "Switzerland"),
    ("suisse", "Switzerland"),
    ("israel", "Israel"),
    ("brazil", "Brazil"),
    ("brasil", "Brazil"),
    ("mexico", "Mexico"),
    ("méxico", "Mexico"),
    ("philippines", "Philippines"),
    ("malaysia", "Malaysia"),
    ("poland", "Poland"),
    ("polska", "Poland"),
    ("spain", "Spain"),
    ("españa", "Spain"),
    ("espana", "Spain"),
    ("italy", "Italy"),
    ("italia", "Italy"),
    ("sweden", "Sweden"),
    ("sverige", "Sweden"),
    ("united arab emirates", "United Arab Emirates"),
    ("uae", "United Arab Emirates"),
    ("saudi arabia", "Saudi Arabia"),
    ("ksa", "Saudi Arabia"),
    ("south korea", "South Korea"),
    ("korea", "South Korea"),
    ("china", "China"),
    ("taiwan", "Taiwan"),
    ("thailand", "Thailand"),
    ("vietnam", "Vietnam"),
    ("viet nam", "Vietnam"),
    ("indonesia", "Indonesia"),
    ("pakistan", "Pakistan"),
    ("bangladesh", "Bangladesh"),
    ("sri lanka", "Sri Lanka"),
    ("nepal", "Nepal"),
    ("south africa", "South Africa"),
    ("egypt", "Egypt"),
    ("morocco", "Morocco"),
    ("nigeria", "Nigeria"),
    ("kenya", "Kenya"),
    ("ghana", "Ghana"),
    ("argentina", "Argentina"),
    ("chile", "Chile"),
    ("peru", "Peru"),
    ("colombia", "Colombia"),
    ("costa rica", "Costa Rica"),
    ("guatemala", "Guatemala"),
    ("honduras", "Honduras"),
    ("el salvador", "El Salvador"),
    ("nicaragua", "Nicaragua"),
    ("venezuela", "Venezuela"),
    ("ecuador", "Ecuador"),
    ("panama", "Panama"),
    ("uruguay", "Uruguay"),
    ("paraguay", "Paraguay"),
    ("bolivia", "Bolivia"),
    ("dominican republic", "Dominican Republic"),
    ("puerto rico", "United States"),
    ("russia", "Russia"),
    ("russian federation", "Russia"),
    ("ukraine", "Ukraine"),
    ("belarus", "Belarus"),
    ("kazakhstan", "Kazakhstan"),
    ("azerbaijan", "Azerbaijan"),
    ("romania", "Romania"),
    ("bulgaria", "Bulgaria"),
    ("serbia", "Serbia"),
    ("croatia", "Croatia"),
    ("slovenia", "Slovenia"),
    ("slovakia", "Slovakia"),
    ("czech republic", "Czechia"),
    ("czechia", "Czechia"),
    ("hungary", "Hungary"),
    ("austria", "Austria"),
    ("österreich", "Austria"),
    ("osterreich", "Austria"),
    ("belgium", "Belgium"),
    ("luxembourg", "Luxembourg"),
    ("denmark", "Denmark"),
    ("norway", "Norway"),
    ("finland", "Finland"),
    ("iceland", "Iceland"),
    ("estonia", "Estonia"),
    ("latvia", "Latvia"),
    ("lithuania", "Lithuania"),
    ("greece", "Greece"),
    ("cyprus", "Cyprus"),
    ("malta", "Malta"),
    ("portugal", "Portugal"),
    ("turkey", "Turkey"),
    ("turkiye", "Turkey"),
    ("türkiye", "Turkey"),
    ("qatar", "Qatar"),
    ("kuwait", "Kuwait"),
    ("bahrain", "Bahrain"),
    ("oman", "Oman"),
    ("jordan", "Jordan"),
    ("lebanon", "Lebanon"),
    ("laos", "Laos"),
    ("moldova", "Moldova"),
    ("niger", "Niger"),
    ("sudan", "Sudan"),
    ("tunisia", "Tunisia"),
)

_US_STATE_NAMES: frozenset[str] = frozenset({
    "alabama", "alaska", "arizona", "arkansas", "california", "colorado",
    "connecticut", "delaware", "florida", "georgia", "hawaii", "idaho",
    "illinois", "indiana", "iowa", "kansas", "kentucky", "louisiana", "maine",
    "maryland", "massachusetts", "michigan", "minnesota", "mississippi",
    "missouri", "montana", "nebraska", "nevada", "new hampshire", "new jersey",
    "new mexico", "new york", "north carolina", "north dakota", "ohio",
    "oklahoma", "oregon", "pennsylvania", "rhode island", "south carolina",
    "south dakota", "tennessee", "texas", "utah", "vermont", "virginia",
    "washington", "west virginia", "wisconsin", "wyoming",
    "district of columbia",
})

_US_STATE_CODES: frozenset[str] = frozenset({
    "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "FL", "GA", "HI", "ID",
    "IL", "IN", "IA", "KS", "KY", "LA", "ME", "MD", "MA", "MI", "MN", "MS",
    "MO", "MT", "NE", "NV", "NH", "NJ", "NM", "NY", "NC", "ND", "OH", "OK",
    "OR", "PA", "RI", "SC", "SD", "TN", "TX", "UT", "VT", "VA", "WA", "WV",
    "WI", "WY", "DC", "PR", "VI", "GU", "AS", "MP",
})

_CA_PROVINCE_NAMES: frozenset[str] = frozenset({
    "alberta", "british columbia", "manitoba", "new brunswick",
    "newfoundland and labrador", "newfoundland", "labrador", "nova scotia",
    "ontario", "prince edward island", "quebec", "saskatchewan",
    "northwest territories", "nunavut", "yukon",
})

_CA_PROVINCE_CODES: frozenset[str] = frozenset({
    "AB", "BC", "MB", "NB", "NL", "NS", "NT", "NU", "ON", "PE", "QC", "SK",
    "YT",
})

_AU_STATE_NAMES: frozenset[str] = frozenset({
    "new south wales", "queensland", "south australia", "tasmania",
    "western australia", "australian capital territory", "northern territory",
})

_AU_STATE_CODES: frozenset[str] = frozenset({
    "NSW", "VIC", "QLD", "SA", "WA", "TAS", "ACT", "NT",
})

_IN_STATE_NAMES: frozenset[str] = frozenset({
    "andhra pradesh", "arunachal pradesh", "assam", "bihar", "chhattisgarh",
    "goa", "gujarat", "haryana", "himachal pradesh", "jharkhand", "karnataka",
    "kerala", "madhya pradesh", "maharashtra", "manipur", "meghalaya",
    "mizoram", "nagaland", "odisha", "punjab", "rajasthan", "sikkim",
    "tamil nadu", "telangana", "tripura", "uttar pradesh", "uttarakhand",
    "west bengal",
})

_BR_STATE_NAMES: frozenset[str] = frozenset({
    "espirito santo", "espírito santo", "sao paulo", "são paulo",
    "rio de janeiro", "minas gerais", "bahia", "parana", "paraná",
    "rio grande do sul", "santa catarina", "pernambuco", "ceara", "ceará",
    "goias", "goiás", "maranhao", "maranhão", "paraiba", "paraíba",
    "rio grande do norte", "alagoas", "sergipe", "piaui", "piauí",
    "tocantins", "acre", "amapa", "amapá", "roraima", "mato grosso",
    "mato grosso do sul",
})

_DE_STATE_NAMES: frozenset[str] = frozenset({
    "baden wuerttemberg", "baden württemberg", "baden-wuerttemberg", "baden-württemberg",
    "bavaria", "bayern", "berlin", "brandenburg", "bremen", "hamburg",
    "hesse", "hessen", "lower saxony", "niedersachsen",
    "mecklenburg vorpommern", "mecklenburg-vorpommern", "mecklenburg western pomerania",
    "north rhine westphalia", "north rhine-westphalia", "nordrhein westfalen", "nordrhein-westfalen",
    "rhineland palatinate", "rhineland-palatinate", "rheinland pfalz", "rheinland-pfalz",
    "saarland", "saxony", "sachsen", "saxony anhalt", "saxony-anhalt", "sachsen anhalt", "sachsen-anhalt",
    "schleswig holstein", "schleswig-holstein", "thuringia", "thuringen", "thüringen",
})

_DE_STATE_CODES: frozenset[str] = frozenset({
    "BW", "BY", "BE", "BB", "HB", "HH", "HE", "MV", "NI", "NW", "RP", "SL", "SN", "ST", "SH", "TH",
})

_ISO2_COUNTRY: dict[str, str] = {
    "AE": "United Arab Emirates", "AR": "Argentina", "AT": "Austria",
    "AU": "Australia", "BD": "Bangladesh", "BE": "Belgium", "BG": "Bulgaria",
    "BH": "Bahrain", "BO": "Bolivia", "BR": "Brazil", "CA": "Canada",
    "CH": "Switzerland", "CL": "Chile", "CN": "China", "CO": "Colombia",
    "CR": "Costa Rica", "CY": "Cyprus", "CZ": "Czechia", "DE": "Germany",
    "DK": "Denmark", "DO": "Dominican Republic", "EC": "Ecuador",
    "EE": "Estonia", "EG": "Egypt", "ES": "Spain", "FI": "Finland",
    "FR": "France", "GB": "United Kingdom", "GR": "Greece", "GT": "Guatemala",
    "HK": "Hong Kong", "HN": "Honduras", "HR": "Croatia", "HU": "Hungary",
    "ID": "Indonesia", "IE": "Ireland", "IL": "Israel", "IN": "India",
    "IS": "Iceland", "IT": "Italy", "JO": "Jordan", "JP": "Japan",
    "KE": "Kenya", "KR": "South Korea", "KW": "Kuwait", "KZ": "Kazakhstan",
    "LB": "Lebanon", "LK": "Sri Lanka", "LT": "Lithuania", "LU": "Luxembourg",
    "LV": "Latvia", "MA": "Morocco", "ME": "Montenegro", "MT": "Malta", "MX": "Mexico",
    "MY": "Malaysia", "NG": "Nigeria", "NL": "Netherlands", "NO": "Norway",
    "NP": "Nepal", "NZ": "New Zealand", "OM": "Oman", "PA": "Panama",
    "PE": "Peru", "PH": "Philippines", "PK": "Pakistan", "PL": "Poland",
    "PT": "Portugal", "QA": "Qatar", "RO": "Romania", "RS": "Serbia",
    "RU": "Russia", "SA": "Saudi Arabia", "SE": "Sweden", "SG": "Singapore",
    "SI": "Slovenia", "SK": "Slovakia", "TH": "Thailand", "TR": "Turkey",
    "TW": "Taiwan", "UA": "Ukraine", "US": "United States",
    "UY": "Uruguay", "VE": "Venezuela", "VN": "Vietnam", "ZA": "South Africa",
}

_CITY_COUNTRY: tuple[tuple[str, str], ...] = (
    ("new york", "United States"), ("san francisco", "United States"),
    ("los angeles", "United States"), ("santa clara", "United States"),
    ("menlo park", "United States"), ("palo alto", "United States"),
    ("mountain view", "United States"), ("sunnyvale", "United States"),
    ("cupertino", "United States"), ("redwood city", "United States"),
    ("san diego", "United States"), ("san jose", "United States"),
    ("salt lake city", "United States"), ("kansas city", "United States"),
    ("st louis", "United States"), ("saint louis", "United States"),
    ("new orleans", "United States"), ("baton rouge", "United States"),
    ("oklahoma city", "United States"), ("virginia beach", "United States"),
    ("fort lauderdale", "United States"), ("west palm beach", "United States"),
    ("boca raton", "United States"), ("jersey city", "United States"),
    ("silver spring", "United States"), ("chapel hill", "United States"),
    ("winston salem", "United States"), ("colorado springs", "United States"),
    ("little rock", "United States"), ("des moines", "United States"),
    ("grand rapids", "United States"), ("ann arbor", "United States"),
    ("washington", "United States"), ("chicago", "United States"),
    ("boston", "United States"), ("seattle", "United States"),
    ("austin", "United States"), ("dallas", "United States"),
    ("houston", "United States"), ("atlanta", "United States"),
    ("miami", "United States"), ("denver", "United States"),
    ("phoenix", "United States"), ("philadelphia", "United States"),
    ("pittsburgh", "United States"), ("cleveland", "United States"),
    ("columbus", "United States"), ("charlotte", "United States"),
    ("raleigh", "United States"), ("nashville", "United States"),
    ("memphis", "United States"), ("knoxville", "United States"),
    ("indianapolis", "United States"), ("cincinnati", "United States"),
    ("baltimore", "United States"), ("richmond", "United States"),
    ("arlington", "United States"), ("alexandria", "United States"),
    ("reston", "United States"), ("mclean", "United States"),
    ("bethesda", "United States"), ("rockville", "United States"),
    ("princeton", "United States"), ("newark", "United States"),
    ("stamford", "United States"), ("hartford", "United States"),
    ("providence", "United States"), ("buffalo", "United States"),
    ("rochester", "United States"), ("syracuse", "United States"),
    ("albany", "United States"), ("orlando", "United States"),
    ("tampa", "United States"), ("jacksonville", "United States"),
    ("sarasota", "United States"), ("tallahassee", "United States"),
    ("gainesville", "United States"), ("birmingham", "United States"),
    ("huntsville", "United States"), ("mobile", "United States"),
    ("montgomery", "United States"), ("jackson", "United States"),
    ("tulsa", "United States"), ("omaha", "United States"),
    ("madison", "United States"), ("milwaukee", "United States"),
    ("lansing", "United States"), ("toledo", "United States"),
    ("akron", "United States"), ("dayton", "United States"),
    ("louisville", "United States"), ("lexington", "United States"),
    ("chattanooga", "United States"), ("greenville", "United States"),
    ("columbia", "United States"), ("charleston", "United States"),
    ("savannah", "United States"), ("macon", "United States"),
    ("augusta", "United States"), ("durham", "United States"),
    ("greensboro", "United States"), ("norfolk", "United States"),
    ("boise", "United States"), ("reno", "United States"),
    ("scottsdale", "United States"), ("tempe", "United States"),
    ("tucson", "United States"), ("albuquerque", "United States"),
    ("san antonio", "United States"), ("el paso", "United States"),
    ("fort worth", "United States"), ("plano", "United States"),
    ("irving", "United States"), ("frisco", "United States"),
    ("toronto", "Canada"), ("montreal", "Canada"), ("vancouver", "Canada"),
    ("ottawa", "Canada"), ("calgary", "Canada"), ("edmonton", "Canada"),
    ("winnipeg", "Canada"), ("mississauga", "Canada"), ("brampton", "Canada"),
    ("waterloo", "Canada"), ("kitchener", "Canada"), ("hamilton", "Canada"),
    ("halifax", "Canada"), ("quebec city", "Canada"), ("gatineau", "Canada"),
    ("saskatoon", "Canada"), ("regina", "Canada"), ("st johns", "Canada"),
    ("moncton", "Canada"), ("fredericton", "Canada"),
    ("charlottetown", "Canada"), ("thunder bay", "Canada"),
    ("sudbury", "Canada"), ("barrie", "Canada"), ("oshawa", "Canada"),
    ("vaughan", "Canada"), ("markham", "Canada"), ("oakville", "Canada"),
    ("burlington", "Canada"), ("guelph", "Canada"), ("sarnia", "Canada"),
    ("brantford", "Canada"), ("london", "United Kingdom"),
    ("manchester", "United Kingdom"), ("birmingham", "United Kingdom"),
    ("leeds", "United Kingdom"), ("glasgow", "United Kingdom"),
    ("edinburgh", "United Kingdom"), ("belfast", "United Kingdom"),
    ("cardiff", "United Kingdom"), ("liverpool", "United Kingdom"),
    ("bristol", "United Kingdom"), ("sheffield", "United Kingdom"),
    ("newcastle", "United Kingdom"), ("nottingham", "United Kingdom"),
    ("leicester", "United Kingdom"), ("coventry", "United Kingdom"),
    ("southampton", "United Kingdom"), ("portsmouth", "United Kingdom"),
    ("brighton", "United Kingdom"), ("oxford", "United Kingdom"),
    ("reading", "United Kingdom"), ("slough", "United Kingdom"),
    ("watford", "United Kingdom"), ("luton", "United Kingdom"),
    ("milton keynes", "United Kingdom"), ("bournemouth", "United Kingdom"),
    ("dorset", "United Kingdom"), ("canary wharf", "United Kingdom"),
    ("paris", "France"), ("lyon", "France"), ("marseille", "France"),
    ("toulouse", "France"), ("nice", "France"), ("nantes", "France"),
    ("lille", "France"), ("strasbourg", "France"), ("bordeaux", "France"),
    ("grenoble", "France"), ("sophia antipolis", "France"),
    ("cergy", "France"), ("cergy pontoise", "France"),
    ("berlin", "Germany"), ("munich", "Germany"), ("munchen", "Germany"),
    ("hamburg", "Germany"), ("frankfurt", "Germany"), ("cologne", "Germany"),
    ("koln", "Germany"), ("stuttgart", "Germany"), ("dusseldorf", "Germany"),
    ("leipzig", "Germany"), ("dresden", "Germany"), ("bochum", "Germany"),
    ("nuremberg", "Germany"), ("karlsruhe", "Germany"), ("walldorf", "Germany"),
    ("amsterdam", "Netherlands"), ("rotterdam", "Netherlands"),
    ("utrecht", "Netherlands"), ("the hague", "Netherlands"),
    ("den haag", "Netherlands"), ("eindhoven", "Netherlands"),
    ("hilversum", "Netherlands"), ("haarlem", "Netherlands"),
    ("leiden", "Netherlands"), ("delft", "Netherlands"),
    ("dublin", "Ireland"), ("cork", "Ireland"), ("galway", "Ireland"),
    ("limerick", "Ireland"), ("kilkenny", "Ireland"), ("waterford", "Ireland"),
    ("zurich", "Switzerland"), ("geneva", "Switzerland"),
    ("basel", "Switzerland"), ("bern", "Switzerland"),
    ("lausanne", "Switzerland"), ("zug", "Switzerland"),
    ("lucerne", "Switzerland"),
    ("tel aviv", "Israel"), ("jerusalem", "Israel"), ("haifa", "Israel"),
    ("hertzlia", "Israel"), ("herzliya", "Israel"), ("netanya", "Israel"),
    ("raanana", "Israel"), ("rehovot", "Israel"),
    ("sydney", "Australia"), ("melbourne", "Australia"),
    ("brisbane", "Australia"), ("perth", "Australia"),
    ("adelaide", "Australia"), ("canberra", "Australia"),
    ("hobart", "Australia"), ("darwin", "Australia"),
    ("gold coast", "Australia"), ("wollongong", "Australia"),
    ("geelong", "Australia"),
    ("auckland", "New Zealand"), ("wellington", "New Zealand"),
    ("christchurch", "New Zealand"),
    ("tokyo", "Japan"), ("osaka", "Japan"), ("kyoto", "Japan"),
    ("yokohama", "Japan"), ("nagoya", "Japan"), ("shizuoka", "Japan"),
    ("chiyoda", "Japan"), ("minato", "Japan"), ("shibuya", "Japan"),
    ("fukuoka", "Japan"), ("sapporo", "Japan"),
    ("seoul", "South Korea"), ("busan", "South Korea"),
    ("incheon", "South Korea"), ("suwon", "South Korea"),
    ("seongnam", "South Korea"),
    ("beijing", "China"), ("shanghai", "China"), ("shenzhen", "China"),
    ("guangzhou", "China"), ("hangzhou", "China"), ("chengdu", "China"),
    ("nanjing", "China"), ("wuhan", "China"), ("suzhou", "China"),
    ("tianjin", "China"), ("qingdao", "China"),
    ("hong kong", "Hong Kong"), ("kowloon", "Hong Kong"),
    ("kwun tong", "Hong Kong"), ("singapore", "Singapore"),
    ("kuala lumpur", "Malaysia"), ("selangor", "Malaysia"),
    ("penang", "Malaysia"), ("george town", "Malaysia"),
    ("johor bahru", "Malaysia"), ("cyberjaya", "Malaysia"),
    ("petaling jaya", "Malaysia"), ("shah alam", "Malaysia"),
    ("manila", "Philippines"), ("metro manila", "Philippines"),
    ("taguig", "Philippines"), ("makati", "Philippines"),
    ("quezon city", "Philippines"), ("pasig", "Philippines"),
    ("cebu", "Philippines"), ("davao", "Philippines"),
    ("mandaluyong", "Philippines"), ("paranaque", "Philippines"),
    ("alabang", "Philippines"), ("muntinlupa", "Philippines"),
    ("mumbai", "India"), ("bangalore", "India"), ("bengaluru", "India"),
    ("hyderabad", "India"), ("pune", "India"), ("chennai", "India"),
    ("gurugram", "India"), ("gurgaon", "India"), ("noida", "India"),
    ("new delhi", "India"), ("delhi", "India"), ("kolkata", "India"),
    ("ahmedabad", "India"), ("kochi", "India"), ("coimbatore", "India"),
    ("jaipur", "India"), ("chandigarh", "India"), ("indore", "India"),
    ("bhopal", "India"), ("nagpur", "India"), ("nashik", "India"),
    ("thane", "India"), ("navi mumbai", "India"),
    ("visakhapatnam", "India"), ("mysore", "India"), ("mysuru", "India"),
    ("mangalore", "India"), ("trivandrum", "India"),
    ("thiruvananthapuram", "India"), ("hosur", "India"),
    ("hubli", "India"), ("belgaum", "India"), ("aurangabad", "India"),
    ("surat", "India"), ("vadodara", "India"), ("rajkot", "India"),
    ("karachi", "Pakistan"), ("lahore", "Pakistan"),
    ("islamabad", "Pakistan"), ("rawalpindi", "Pakistan"),
    ("dhaka", "Bangladesh"), ("chittagong", "Bangladesh"),
    ("colombo", "Sri Lanka"), ("kathmandu", "Nepal"),
    ("dubai", "United Arab Emirates"), ("abu dhabi", "United Arab Emirates"),
    ("sharjah", "United Arab Emirates"), ("ajman", "United Arab Emirates"),
    ("riyadh", "Saudi Arabia"), ("jeddah", "Saudi Arabia"),
    ("dammam", "Saudi Arabia"), ("khobar", "Saudi Arabia"),
    ("mecca", "Saudi Arabia"), ("medina", "Saudi Arabia"),
    ("doha", "Qatar"), ("kuwait city", "Kuwait"), ("muscat", "Oman"),
    ("istanbul", "Turkey"), ("ankara", "Turkey"), ("izmir", "Turkey"),
    ("antalya", "Turkey"), ("bursa", "Turkey"),
    ("cairo", "Egypt"), ("alexandria", "Egypt"),
    ("casablanca", "Morocco"), ("rabat", "Morocco"),
    ("marrakech", "Morocco"),
    ("johannesburg", "South Africa"), ("cape town", "South Africa"),
    ("durban", "South Africa"), ("pretoria", "South Africa"),
    ("sao paulo", "Brazil"), ("são paulo", "Brazil"),
    ("rio de janeiro", "Brazil"), ("belo horizonte", "Brazil"),
    ("campinas", "Brazil"), ("curitiba", "Brazil"),
    ("porto alegre", "Brazil"), ("salvador", "Brazil"),
    ("brasilia", "Brazil"), ("recife", "Brazil"), ("fortaleza", "Brazil"),
    ("florianopolis", "Brazil"), ("barueri", "Brazil"),
    ("alphaville", "Brazil"), ("osasco", "Brazil"), ("santos", "Brazil"),
    ("sorocaba", "Brazil"), ("jundiai", "Brazil"), ("joinville", "Brazil"),
    ("blumenau", "Brazil"),
    ("mexico city", "Mexico"), ("ciudad de mexico", "Mexico"),
    ("guadalajara", "Mexico"), ("monterrey", "Mexico"),
    ("tijuana", "Mexico"), ("queretaro", "Mexico"), ("puebla", "Mexico"),
    ("cancun", "Mexico"), ("cancún", "Mexico"), ("merida", "Mexico"),
    ("leon", "Mexico"), ("juarez", "Mexico"), ("chihuahua", "Mexico"),
    ("toluca", "Mexico"),
    ("buenos aires", "Argentina"), ("cordoba", "Argentina"),
    ("rosario", "Argentina"), ("mendoza", "Argentina"),
    ("santiago", "Chile"), ("valparaiso", "Chile"),
    ("bogota", "Colombia"), ("medellin", "Colombia"),
    ("cali", "Colombia"), ("barranquilla", "Colombia"),
    ("lima", "Peru"), ("montevideo", "Uruguay"),
    ("guatemala city", "Guatemala"), ("santo domingo", "Dominican Republic"),
    ("panama city", "Panama"), ("baku", "Azerbaijan"),
    ("almaty", "Kazakhstan"), ("astana", "Kazakhstan"),
    ("nur sultan", "Kazakhstan"),
    ("moscow", "Russia"), ("saint petersburg", "Russia"),
    ("st petersburg", "Russia"), ("perm", "Russia"),
    ("vladivostok", "Russia"), ("novosibirsk", "Russia"),
    ("yekaterinburg", "Russia"),
    ("kyiv", "Ukraine"), ("kiev", "Ukraine"), ("lviv", "Ukraine"),
    ("kharkiv", "Ukraine"), ("odesa", "Ukraine"), ("minsk", "Belarus"),
    ("bucharest", "Romania"), ("cluj", "Romania"),
    ("timisoara", "Romania"), ("iasi", "Romania"), ("brasov", "Romania"),
    ("sofia", "Bulgaria"), ("plovdiv", "Bulgaria"), ("varna", "Bulgaria"),
    ("belgrade", "Serbia"), ("novi sad", "Serbia"),
    ("zagreb", "Croatia"), ("split", "Croatia"),
    ("ljubljana", "Slovenia"), ("budapest", "Hungary"),
    ("debrecen", "Hungary"), ("prague", "Czechia"), ("brno", "Czechia"),
    ("ostrava", "Czechia"), ("warsaw", "Poland"), ("krakow", "Poland"),
    ("wroclaw", "Poland"), ("poznan", "Poland"), ("gdansk", "Poland"),
    ("katowice", "Poland"), ("olsztyn", "Poland"), ("lodz", "Poland"),
    ("vienna", "Austria"), ("linz", "Austria"), ("salzburg", "Austria"),
    ("graz", "Austria"), ("brussels", "Belgium"), ("antwerp", "Belgium"),
    ("ghent", "Belgium"), ("leuven", "Belgium"),
    ("luxembourg", "Luxembourg"), ("copenhagen", "Denmark"),
    ("aarhus", "Denmark"), ("odense", "Denmark"),
    ("oslo", "Norway"), ("bergen", "Norway"), ("trondheim", "Norway"),
    ("stavanger", "Norway"), ("stockholm", "Sweden"),
    ("gothenburg", "Sweden"), ("malmo", "Sweden"), ("uppsala", "Sweden"),
    ("helsinki", "Finland"), ("espoo", "Finland"), ("tampere", "Finland"),
    ("turku", "Finland"), ("reykjavik", "Iceland"),
    ("tallinn", "Estonia"), ("tartu", "Estonia"), ("riga", "Latvia"),
    ("vilnius", "Lithuania"), ("kaunas", "Lithuania"),
    ("athens", "Greece"), ("thessaloniki", "Greece"),
    ("nicosia", "Cyprus"), ("limassol", "Cyprus"), ("larnaca", "Cyprus"),
    ("valletta", "Malta"), ("sliema", "Malta"),
    ("lisbon", "Portugal"), ("porto", "Portugal"), ("braga", "Portugal"),
    ("coimbra", "Portugal"),
    ("madrid", "Spain"), ("barcelona", "Spain"), ("valencia", "Spain"),
    ("seville", "Spain"), ("malaga", "Spain"), ("bilbao", "Spain"),
    ("zaragoza", "Spain"),
    ("rome", "Italy"), ("milan", "Italy"), ("milano", "Italy"),
    ("turin", "Italy"), ("torino", "Italy"), ("florence", "Italy"),
    ("bologna", "Italy"), ("naples", "Italy"), ("napoli", "Italy"),
    ("ascoli piceno", "Italy"), ("ancarano", "Italy"), ("padua", "Italy"),
    ("verona", "Italy"),
    ("a coruna", "Spain"),
    ("aachen", "Germany"),
    ("aberdeen", "United Kingdom"),
    ("abstatt", "Germany"),
    ("abuja", "Nigeria"),
    ("aichi", "Japan"),
    ("aix-en-provence", "France"),
    ("alameda", "United States"),
    ("alicante", "Spain"),
    ("almere", "Netherlands"),
    ("amarillo", "United States"),
    ("amersfoort", "Netherlands"),
    ("amman", "Jordan"),
    ("anaheim", "United States"),
    ("anchorage", "United States"),
    ("angers", "France"),
    ("ansbach", "Germany"),
    ("asheville", "United States"),
    ("aubervilliers", "France"),
    ("augsburg", "Germany"),
    ("aveiro", "Portugal"),
    ("avignon", "France"),
    ("baden-baden", "Germany"),
    ("bakersfield", "United States"),
    ("bali", "Indonesia"),
    ("ballarat", "Australia"),
    ("bamberg", "Germany"),
    ("bandung", "Indonesia"),
    ("bangkok", "Thailand"),
    ("bari", "Italy"),
    ("basra", "Iraq"),
    ("bath", "United Kingdom"),
    ("bay area", "United States"),
    ("bedfordshire", "United Kingdom"),
    ("bekasi", "Indonesia"),
    ("bellevue", "United States"),
    ("bend", "United States"),
    ("berkeley", "United States"),
    ("berkshire", "United Kingdom"),
    ("beverly hills", "United States"),
    ("bhubaneswar", "India"),
    ("bielefeld", "Germany"),
    ("blagnac", "France"),
    ("boblingen", "Germany"),
    ("bogota", "Colombia"),
    ("bogotá", "Colombia"),
    ("bonn", "Germany"),
    ("boulder", "United States"),
    ("boulogne-billancourt", "France"),
    ("bradford", "United Kingdom"),
    ("brasilia", "Brazil"),
    ("brasília", "Brazil"),
    ("bratislava", "Slovakia"),
    ("braunschweig", "Germany"),
    ("breda", "Netherlands"),
    ("bremen", "Germany"),
    ("brescia", "Italy"),
    ("brest", "France"),
    ("bridgeport", "United States"),
    ("bronx", "United States"),
    ("brooklyn", "United States"),
    ("brossard", "Canada"),
    ("bruxelles", "Belgium"),
    ("buckinghamshire", "United Kingdom"),
    ("buhl", "Germany"),
    ("burnaby", "Canada"),
    ("bydgoszcz", "Poland"),
    ("böblingen", "Germany"),
    ("caen", "France"),
    ("cambridge", "United Kingdom"),
    ("cambridgeshire", "United Kingdom"),
    ("catania", "Italy"),
    ("cdmx", "Mexico"),
    ("chandler", "United States"),
    ("changsha", "China"),
    ("chemnitz", "Germany"),
    ("cheshire", "United Kingdom"),
    ("chester", "United Kingdom"),
    ("chiang mai", "Thailand"),
    ("chongqing", "China"),
    ("clearwater", "United States"),
    ("clermont-ferrand", "France"),
    ("cordoba", "Argentina"),
    ("courbevoie", "France"),
    ("crawley", "United Kingdom"),
    ("cumbria", "United Kingdom"),
    ("córdoba", "Argentina"),
    ("daegu", "South Korea"),
    ("dalian", "China"),
    ("danvers", "United States"),
    ("darmstadt", "Germany"),
    ("derby", "United Kingdom"),
    ("detroit", "United States"),
    ("deventer", "Netherlands"),
    ("devon", "United Kingdom"),
    ("dijon", "France"),
    ("dlf cybercity", "India"),
    ("dongguan", "China"),
    ("dortmund", "Germany"),
    ("dundee", "United Kingdom"),
    ("dusseldorf", "Germany"),
    ("düsseldorf", "Germany"),
    ("east riding of yorkshire", "United Kingdom"),
    ("east sussex", "United Kingdom"),
    ("el segundo", "United States"),
    ("elchingen", "Germany"),
    ("elmshorn", "Germany"),
    ("erfurt", "Germany"),
    ("erlangen", "Germany"),
    ("eschborn", "Germany"),
    ("essen", "Germany"),
    ("essex", "United Kingdom"),
    ("essex junction", "United States"),
    ("eugene", "United States"),
    ("exeter", "United Kingdom"),
    ("falls church", "United States"),
    ("florianopolis", "Brazil"),
    ("florianópolis", "Brazil"),
    ("fort collins", "United States"),
    ("foshan", "China"),
    ("foster city", "United States"),
    ("framingham", "United States"),
    ("fremont", "United States"),
    ("fresno", "United States"),
    ("gdansk", "Poland"),
    ("gdańsk", "Poland"),
    ("gennep", "Netherlands"),
    ("genoa", "Italy"),
    ("gent", "Belgium"),
    ("gentilly", "France"),
    ("gerlingen", "Germany"),
    ("gilbert", "United States"),
    ("glendale", "United States"),
    ("gloucestershire", "United Kingdom"),
    ("granada", "Spain"),
    ("groningen", "Netherlands"),
    ("guildford", "United Kingdom"),
    ("gunzenhausen", "Germany"),
    ("gutersloh", "Germany"),
    ("hampshire", "United Kingdom"),
    ("hampton", "United States"),
    ("hannover", "Germany"),
    ("hanoi", "Vietnam"),
    ("hanover", "Germany"),
    ("harsewinkel", "Germany"),
    ("hefei", "China"),
    ("heidelberg", "Germany"),
    ("henderson", "United States"),
    ("herefordshire", "United Kingdom"),
    ("hertfordshire", "United Kingdom"),
    ("hialeah", "United States"),
    ("ho chi minh", "Vietnam"),
    ("honolulu", "United States"),
    ("hoofddorp", "Netherlands"),
    ("hsinchu", "Taiwan"),
    ("immenstadt", "Germany"),
    ("ingolstadt", "Germany"),
    ("innsbruck", "Austria"),
    ("ipswich", "United Kingdom"),
    ("irvine", "United States"),
    ("jakarta", "Indonesia"),
    ("kassel", "Germany"),
    ("kempten", "Germany"),
    ("kent", "United Kingdom"),
    ("kiel", "Germany"),
    ("kindsbach", "Germany"),
    ("king abdullah economic city", "Saudi Arabia"),
    ("kingston", "Canada"),
    ("kirkland", "United States"),
    ("klagenfurt", "Austria"),
    ("knutsford", "United Kingdom"),
    ("koblenz", "Germany"),
    ("koln", "Germany"),
    ("krakow", "Poland"),
    ("kraków", "Poland"),
    ("kronberg", "Germany"),
    ("kuching", "Malaysia"),
    ("köln", "Germany"),
    ("lagos", "Nigeria"),
    ("lancashire", "United Kingdom"),
    ("larkspur", "United States"),
    ("las vegas", "United States"),
    ("laval", "Canada"),
    ("le mans", "France"),
    ("leamington spa", "United Kingdom"),
    ("lehi", "United States"),
    ("leicestershire", "United Kingdom"),
    ("leinfelden", "Germany"),
    ("leon", "Mexico"),
    ("lethbridge", "Canada"),
    ("lewisville", "United States"),
    ("león", "Mexico"),
    ("lincoln", "United States"),
    ("lisboa", "Portugal"),
    ("lohr am main", "Germany"),
    ("long beach", "United States"),
    ("longueuil", "Canada"),
    ("lorient", "France"),
    ("lucknow", "India"),
    ("ludwigsburg", "Germany"),
    ("ludwigshafen", "Germany"),
    ("lynn", "United States"),
    ("maastricht", "Netherlands"),
    ("magdeburg", "Germany"),
    ("mainz", "Germany"),
    ("malaga", "Spain"),
    ("malmo", "Sweden"),
    ("malmö", "Sweden"),
    ("manhattan", "United States"),
    ("mannheim", "Germany"),
    ("marcy-l'etoile", "France"),
    ("medan", "Indonesia"),
    ("medellin", "Colombia"),
    ("medellín", "Colombia"),
    ("merseyside", "United Kingdom"),
    ("mesa", "United States"),
    ("metz", "France"),
    ("midrand", "South Africa"),
    ("milton park", "United Kingdom"),
    ("minneapolis", "United States"),
    ("modesto", "United States"),
    ("montpellier", "France"),
    ("monza", "Italy"),
    ("munchen", "Germany"),
    ("munster", "Germany"),
    ("murcia", "Spain"),
    ("málaga", "Spain"),
    ("münchen", "Germany"),
    ("münster", "Germany"),
    ("nairobi", "Kenya"),
    ("nancy", "France"),
    ("nanterre", "France"),
    ("naperville", "United States"),
    ("neu-ulm", "Germany"),
    ("new haven", "United States"),
    ("newport", "United Kingdom"),
    ("newport beach", "United States"),
    ("nijmegen", "Netherlands"),
    ("ningbo", "China"),
    ("north york", "Canada"),
    ("north yorkshire", "United Kingdom"),
    ("northampton", "United Kingdom"),
    ("northamptonshire", "United Kingdom"),
    ("northumberland", "United Kingdom"),
    ("norwich", "United Kingdom"),
    ("nurnberg", "Germany"),
    ("nyc", "United States"),
    ("nürnberg", "Germany"),
    ("oakland", "United States"),
    ("orange county", "United States"),
    ("orleans", "France"),
    ("orly", "France"),
    ("osnabruck", "Germany"),
    ("osnabrück", "Germany"),
    ("oulu", "Finland"),
    ("oxfordshire", "United Kingdom"),
    ("oxnard", "United States"),
    ("palermo", "Italy"),
    ("pamplona", "Spain"),
    ("paramus", "United States"),
    ("parma", "Italy"),
    ("pasadena", "United States"),
    ("patras", "Greece"),
    ("pennington", "United States"),
    ("perpignan", "France"),
    ("petah tikva", "Israel"),
    ("plymouth", "United Kingdom"),
    ("port chester", "United States"),
    ("portland", "United States"),
    ("posneck", "Germany"),
    ("powys", "United Kingdom"),
    ("poznan", "Poland"),
    ("poznań", "Poland"),
    ("praha", "Czechia"),
    ("provo", "United States"),
    ("queens", "United States"),
    ("quezon", "Philippines"),
    ("redmond", "United States"),
    ("regensburg", "Germany"),
    ("reims", "France"),
    ("rennes", "France"),
    ("renningen", "Germany"),
    ("research triangle park", "United States"),
    ("reutlingen", "Germany"),
    ("reykjavik", "Iceland"),
    ("reykjavík", "Iceland"),
    ("richardson", "United States"),
    ("rijeka", "Croatia"),
    ("riverside", "United States"),
    ("roma", "Italy"),
    ("rostock", "Germany"),
    ("rouen", "France"),
    ("royal leamington spa", "United Kingdom"),
    ("rye brook", "United States"),
    ("saarbrucken", "Germany"),
    ("saarbrücken", "Germany"),
    ("sacramento", "United States"),
    ("saint-denis", "France"),
    ("salem", "United States"),
    ("san carlos", "United States"),
    ("san mateo", "United States"),
    ("sanand", "India"),
    ("santander", "Spain"),
    ("scarborough", "Canada"),
    ("schweinfurt", "Germany"),
    ("schwieberdingen", "Germany"),
    ("scotts valley", "United States"),
    ("sevilla", "Spain"),
    ("sherbrooke", "Canada"),
    ("shropshire", "United Kingdom"),
    ("silicon valley", "United States"),
    ("solihull", "United Kingdom"),
    ("somerset", "United Kingdom"),
    ("south yorkshire", "United Kingdom"),
    ("spokane", "United States"),
    ("staffordshire", "United Kingdom"),
    ("staten island", "United States"),
    ("stockton", "United States"),
    ("stoke-on-trent", "United Kingdom"),
    ("suffolk", "United Kingdom"),
    ("sunderland", "United Kingdom"),
    ("surabaya", "Indonesia"),
    ("suresnes", "France"),
    ("surprise", "United States"),
    ("surrey", "Canada"),
    ("sussex", "United Kingdom"),
    ("swansea", "United Kingdom"),
    ("szeged", "Hungary"),
    ("tacoma", "United States"),
    ("taichung", "Taiwan"),
    ("taipei", "Taiwan"),
    ("tarragona", "Spain"),
    ("tauranga", "New Zealand"),
    ("timisoara", "Romania"),
    ("timișoara", "Romania"),
    ("toulon", "France"),
    ("tours", "France"),
    ("trier", "Germany"),
    ("trieste", "Italy"),
    ("tysons", "United States"),
    ("ulm", "Germany"),
    ("venice", "Italy"),
    ("verl", "Germany"),
    ("victoria", "Canada"),
    ("vigo", "Spain"),
    ("vitry-sur-seine", "France"),
    ("warszawa", "Poland"),
    ("warwick", "United Kingdom"),
    ("warwickshire", "United Kingdom"),
    ("wernau", "Germany"),
    ("west midlands", "United Kingdom"),
    ("west sussex", "United Kingdom"),
    ("west yorkshire", "United Kingdom"),
    ("white plains", "United States"),
    ("wichita", "United States"),
    ("wien", "Austria"),
    ("wiesbaden", "Germany"),
    ("wilmington", "United States"),
    ("wiltshire", "United Kingdom"),
    ("windsor", "Canada"),
    ("winnersh", "United Kingdom"),
    ("woburn", "United States"),
    ("worcestershire", "United Kingdom"),
    ("wrocław", "Poland"),
    ("wuppertal", "Germany"),
    ("xian", "China"),
    ("york", "United Kingdom"),
    ("zadar", "Croatia"),
    ("zurich", "Switzerland"),
    ("zwolle", "Netherlands"),
    ("zürich", "Switzerland"),
    ("東京都中央区", "Japan"),
    # U8-5 Bucket 4 unambiguous DE/NL/CA/GB/FR cities
    ("oberhausen", "Germany"), ("heppenheim", "Germany"), ("paderborn", "Germany"),
    ("grafenau", "Germany"), ("wolkenstein", "Germany"), ("heilbronn", "Germany"),
    ("burscheid", "Germany"), ("schwabach", "Germany"), ("andernach", "Germany"),
    ("schwerin", "Germany"), ("hanau", "Germany"), ("ehningen", "Germany"),
    ("heidenheim an der brenz", "Germany"), ("luedinghausen", "Germany"),
    ("lüdinghausen", "Germany"), ("poppendorf", "Germany"),
    ("freiburg im breisgau", "Germany"), ("altenkirchen", "Germany"),
    ("lübeck", "Germany"), ("lubeck", "Germany"), ("erding", "Germany"),
    ("vianen", "Netherlands"), ("rijswijk", "Netherlands"), ("amstelveen", "Netherlands"),
    ("nunspeet", "Netherlands"), ("geleen", "Netherlands"), ("apeldoorn", "Netherlands"),
    ("rosmalen", "Netherlands"), ("terneuzen", "Netherlands"),
    ("capelle aan den ijssel", "Netherlands"),
    ("ste julie", "Canada"), ("sainte julie", "Canada"), ("boucherville", "Canada"),
    ("chateauguay", "Canada"), ("cowansville", "Canada"), ("brockville", "Canada"),
    ("red deer", "Canada"), ("hagersville", "Canada"), ("carseland", "Canada"),
    ("moberly lake", "Canada"), ("capitale nationale", "Canada"),
    ("monteregie", "Canada"), ("estrie", "Canada"),
    ("thetford", "United Kingdom"), ("fawley", "United Kingdom"),
    ("tutbury", "United Kingdom"), ("dalston", "United Kingdom"),
    ("la seyne sur mer", "France"),
)


def infer_country(location: str | None) -> str | None:
    """Return a canonical country name from a free-form ATS location.

    The previous implementation took the last comma-separated segment, which
    turned ``Lisle, IL`` into ``country="IL"`` and ``Paris (FR)`` into
    ``country="Paris (FR)"``.  This version only returns a country when a
    country, subdivision, or city table gives positive evidence; otherwise it
    returns ``None`` instead of inventing a country.
    """

    if not location:
        return None
    raw = str(location).replace("\u00a0", " ").replace("–", "-").replace("—", "-")
    raw = re.sub(r"[|/;]+", ",", raw)
    raw = re.sub(r"\s+", " ", raw).strip()
    if not raw:
        return None

    lowered = raw.casefold()
    # Keep parenthesised words: ATS feeds write ``Remote (United States)`` and
    # dropping the segment would lose the only country evidence on the row.
    # The brackets themselves are noise; ISO codes are resolved separately.
    flat = re.sub(r"[()]", " ", lowered)
    flat = re.sub(r"[^\w]+", " ", flat, flags=re.UNICODE)
    flat = re.sub(r"\s+", " ", flat).strip()
    if not flat:
        return None
    padded = f" {flat} "
    # The reference tables are ASCII ("montreal", "zurich") while ATS feeds
    # write "Montréal" / "Zürich". Fold diacritics once per row so both forms
    # match without duplicating every table entry.
    folded = "".join(
        ch for ch in unicodedata.normalize("NFKD", flat) if not unicodedata.combining(ch)
    )
    padded_folded = f" {folded} "

    def has(phrase: str) -> bool:
        # flat has only word characters and single spaces, so padding makes a
        # plain substring test a whole-token test.  This is materially faster
        # than compiling a regex per table entry on every feed row.
        return f" {phrase} " in padded or f" {phrase} " in padded_folded

    # These two phrases contain a country/region name as a substring but are
    # subdivisions of a different country.  Check them before the alias table.
    if "new mexico" in flat:
        return "United States"
    if "new south wales" in flat:
        return "Australia"
    if "northern ireland" in flat:
        return "United Kingdom"

    # Parenthesized ISO codes are common in European ATS feeds, e.g.
    # ``Paris (FR)``.  Keep them for the code resolver below.
    codes: set[str] = {
        code.upper() for code in re.findall(r"\(([A-Za-z]{2,3})\)", raw)
        if code.upper() in _ISO2_COUNTRY or code.upper() in {"UK", "UAE"}
    }

    country_matches: list[str] = []
    for phrase, country in _COUNTRY_NAME_ALIASES:
        if has(phrase) and country not in country_matches:
            country_matches.append(country)
    if len(country_matches) > 1:
        # A single feed row can list several offices in different countries.
        # Choosing one would silently mislabel the other; leave country unknown
        # rather than returning the first or last segment.
        return None
    if country_matches:
        return country_matches[0]

    # Longest matching phrase wins: "EssEX Junction" is the US town, "Essex" is
    # the English county, and "London, Ontario" is Canadian rather than British.
    city_hits: list[tuple[int, str]] = [
        (len(phrase), country) for phrase, country in _CITY_COUNTRY if has(phrase)
    ]
    city_matches: list[str] = []
    if city_hits:
        longest = max(length for length, _ in city_hits)
        for length, country in city_hits:
            if length == longest and country not in city_matches:
                city_matches.append(country)
    if len(city_matches) > 1:
        # One city name can belong to several countries ("Birmingham" is both GB
        # and US, "Alexandria" is EG/US/RO/...). Bailing out here discarded the
        # subdivision and ISO evidence resolved below, so keep the ambiguity as
        # an absent clue and let those passes decide instead.
        city_country: str | None = None
    else:
        city_country = city_matches[0] if city_matches else None

    # European ATS feeds type the country suffix in lower case
    # ("Gütersloh, Nordrhein-Westfalen, de", "Lelystad, Flevoland, nl"), while
    # US/CA/AU subdivision codes are upper case by convention. The case
    # therefore decides: a lower-case two-letter tail is the ISO country, unless
    # a city in the same string points at a different one ("san jose, ca").
    tail = raw.split(",")[-1].strip()
    if re.fullmatch(r"[a-z]{2}", tail):
        tail_country = _ISO2_COUNTRY.get(tail.upper())
        if tail_country is None:
            tail_country = {"uk": "United Kingdom", "uae": "United Arab Emirates"}.get(tail)
        if tail_country:
            return tail_country if city_country in (None, tail_country) else city_country

    # Require non-alphanumeric boundaries on both sides so UK postcodes like
    # ``DE13 9LY``, ``CA3 0HA``, ``CO10 2XD`` never emit bogus US state codes
    # ``DE`` / ``CA`` / ``CO``.
    for token in re.findall(r"(?<![A-Za-z0-9])[A-Z]{2,3}(?![A-Za-z0-9])", raw):
        code = token.upper()
        if code in _US_STATE_CODES or code in _CA_PROVINCE_CODES:
            codes.add(code)
        elif code in _AU_STATE_CODES or code in _ISO2_COUNTRY or code in {"UK", "GBR", "UAE"}:
            codes.add(code)

    has_ca_province = bool(codes & _CA_PROVINCE_CODES) or any(has(name) for name in _CA_PROVINCE_NAMES)
    has_de_state = any(has(name.replace("-", " ")) for name in _DE_STATE_NAMES)
    raw_upper_tokens = set(re.findall(r"(?<![A-Za-z0-9])[A-Z]{2}(?![A-Za-z0-9])", raw))
    has_de_subdivision_code = bool(raw_upper_tokens & _DE_STATE_CODES)
    has_india_pin = bool(re.search(r",\s*IN,\s*\d{6}\b", raw))

    # Explicit non-colliding UK markers (`GB`, `GBR`, `UK`) win over colliding
    # 2-letter tokens (`CA`, `DE`, `ME`) in UK addresses like `Tutbury, GB, DE13 9LY`.
    if codes & {"GB", "GBR", "UK"} and not any(has(name) for name in _US_STATE_NAMES):
        return "United Kingdom"

    def resolve_code(code: str) -> str | None:
        # Codes that collide with a country code or another country's
        # subdivision are resolved only by a matching city clue; absent that
        # clue, the state/province meaning wins for US/CA/AU styles.
        if code in _US_STATE_CODES:
            if code == "CA" and (has_ca_province or city_country == "Canada"):
                return "Canada"
            if code == "IN" and (city_country == "India" or has_india_pin):
                return "India"
            if code == "DE" and (city_country == "Germany" or has_de_state or has_de_subdivision_code):
                return "Germany"
            if code == "WA" and city_country == "Australia":
                return "Australia"
            if code == "AR" and city_country == "Argentina":
                return "Argentina"
            if code == "CO" and city_country == "Colombia":
                return "Colombia"
            if code == "ID" and city_country == "Indonesia":
                return "Indonesia"
            if code == "LA" and city_country == "Laos":
                return "Laos"
            if code == "MD" and city_country == "Moldova":
                return "Moldova"
            if code == "MO" and city_country == "Macau":
                return "Macau"
            if code == "MT" and city_country == "Malta":
                return "Malta"
            if code == "NE" and city_country == "Niger":
                return "Niger"
            if code == "PA" and city_country == "Panama":
                return "Panama"
            if code == "SD" and city_country == "Sudan":
                return "Sudan"
            if code == "TN" and city_country == "Tunisia":
                return "Tunisia"
            return "United States"
        if code in _CA_PROVINCE_CODES:
            if code == "NL" and city_country == "Netherlands":
                return "Netherlands"
            if code == "NT" and city_country == "Australia":
                return "Australia"
            if code == "PE" and city_country == "Peru":
                return "Peru"
            if code == "SK" and city_country == "Slovakia":
                return "Slovakia"
            return "Canada"
        if code in _AU_STATE_CODES:
            if code == "SA":
                if city_country == "Australia":
                    return "Australia"
                if city_country == "Saudi Arabia":
                    return "Saudi Arabia"
                return "Saudi Arabia"
            if code == "NT" and city_country == "Australia":
                return "Australia"
            if code == "WA" and city_country == "Australia":
                return "Australia"
            return "Australia"
        if code in {"UK", "GBR"}:
            return "United Kingdom"
        if code == "UAE":
            return "United Arab Emirates"
        return _ISO2_COUNTRY.get(code)

    candidates: list[str] = []
    for code in sorted(codes):
        country = resolve_code(code)
        if country and country not in candidates:
            candidates.append(country)
    if candidates:
        if city_country in candidates:
            return city_country
        for preferred in ("United States", "Canada", "Australia", "United Kingdom"):
            if preferred in candidates:
                return preferred
        return candidates[0]

    for name in _US_STATE_NAMES:
        if has(name):
            return "United States"
    for name in _CA_PROVINCE_NAMES:
        if has(name):
            return "Canada"
    for name in _AU_STATE_NAMES:
        if has(name):
            return "Australia"
    for name in _IN_STATE_NAMES:
        if has(name):
            return "India"
    for name in _BR_STATE_NAMES:
        if has(name):
            return "Brazil"

    if city_country:
        return city_country
    return None


_CITY_REJECT_WORDS = frozenset({
    "remote", "hybrid", "onsite", "on-site", "in-office", "office", "anywhere",
    "worldwide", "global", "distributed", "virtual", "tbd", "unknown", "various",
    "multiple", "locations", "location", "cities", "nationwide", "flexible",
    "home", "field", "all", "any", "blank", "n/a", "na",
})

_CITY_ADDRESS_WORDS = frozenset({
    "street", "avenue", "boulevard", "floor", "suite", "building", "bldg",
    "unit", "road", "highway", "parkway", "plaza", "tower",
    "avenida", "calle", "rua", "rue", "strasse", "stra\u00dfe", "paseo",
})

_CITY_NOISE_WORDS = frozenset({
    "network", "division", "academy", "resort", "headquarter", "headquarters",
})

# Places where the country name is also the city name.
_CITY_STATE_CITIES = frozenset({"singapore", "hong kong", "macau", "macao", "monaco", "luxembourg", "gibraltar"})

_CITY_SUBDIVISION_NAMES: frozenset[str] = (
    _US_STATE_NAMES | _CA_PROVINCE_NAMES | _AU_STATE_NAMES | _IN_STATE_NAMES | _BR_STATE_NAMES
)

_CITY_KNOWN_PHRASES: frozenset[str] = frozenset(phrase for phrase, _ in _CITY_COUNTRY)

_CITY_COUNTRY_ALIASES: frozenset[str] = frozenset(phrase for phrase, _ in _COUNTRY_NAME_ALIASES)


def _fold(value: str) -> str:
    """Casefold plus diacritic folding, the form the lookup tables use."""

    decomposed = unicodedata.normalize("NFKD", value.casefold())
    return re.sub(r"\s+", " ", "".join(ch for ch in decomposed if not unicodedata.combining(ch))).strip()


def infer_city(location: str | None) -> tuple[str | None, str]:
    """Return ``(city, source)`` for a free-form ATS location.

    ``source`` is ``ats_location`` when a segment of the feed location names a
    place, ``remote`` for remote-only postings, ``multi`` for "2 Locations" /
    "Multiple Cities" style rows and ``null`` when there is nothing to show.

    The city is always a verbatim segment of the input, only trimmed of office
    and campus decoration. Nothing is inferred from outside knowledge, so a
    missing city stays missing instead of becoming a guess.
    """

    if not location:
        return None, "null"
    raw = str(location).replace("\u00a0", " ").replace("\u2013", "-").replace("\u2014", "-")
    raw = re.sub(r"[|/;]+", ",", raw)
    raw = re.sub(r"\s+", " ", raw).strip()
    if not raw:
        return None, "null"

    country = infer_country(raw)
    country_folded = _fold(country) if country else None

    parts: list[str] = []
    for chunk in raw.split(","):
        for piece in re.split(r"\s+-\s+", chunk):
            piece = re.sub(r"\s+", " ", piece.strip(" -/|~")).strip()
            if piece:
                parts.append(piece)
    if not parts:
        return None, "null"

    saw_remote = False
    saw_multi = False
    short_fallback: str | None = None
    state_city: str | None = None
    for part in parts:
        folded = _fold(part)
        if not folded:
            continue
        if re.match(r"^\d+ locations?$", folded) or "multiple" in folded:
            saw_multi = True
            continue
        words = [word for word in re.split(r"[^a-z0-9]+", folded) if word]
        if any(word in _CITY_REJECT_WORDS or word in _CITY_NOISE_WORDS for word in words):
            saw_remote = True
            continue
        if any(word in _CITY_ADDRESS_WORDS for word in words):
            continue
        if re.search(r"\d{3,}", folded) or len(folded) < 2 or len(folded) > 60:
            continue
        # City-states (Singapore, Hong Kong, Luxembourg) are both the country and
        # the city, so the country name only disqualifies a part when the same
        # word is not also a known city.
        if country_folded and folded == country_folded and folded not in _CITY_KNOWN_PHRASES:
            if folded in _CITY_STATE_CITIES:
                state_city = state_city or part
            continue
        if folded in _CITY_COUNTRY_ALIASES and folded not in _CITY_STATE_CITIES:
            continue
        # "US, WA, Seattle": the two-letter upper-case tokens are subdivision or
        # country codes, not city names (upper case is the convention for those;
        # "SF" / "NYC" survive because they are neither).
        if re.fullmatch(r"[A-Z]{2,3}", part) and (
            part in _US_STATE_CODES or part in _CA_PROVINCE_CODES or part in _AU_STATE_CODES
            or part in _ISO2_COUNTRY
        ):
            continue
        # Other two-letter upper-case tokens ("IN, TS, Hyderabad") are usually
        # subdivision codes too; only use one when nothing better turns up.
        if re.fullmatch(r"[A-Z]{2}", part) and len(parts) > 1:
            short_fallback = short_fallback or part
            continue
        # A subdivision is only a usable city when the same word is also a
        # known city ("New York", "Quebec"), never for "California" alone.
        if folded in _CITY_SUBDIVISION_NAMES and folded not in _CITY_KNOWN_PHRASES:
            continue
        cleaned = re.sub(r"\s*\([^)]*\)\s*$", "", part).strip()
        cleaned = re.sub(
            r"\s*\b(campus|building|bldg|office|hq|headquarters|facility|site)\b.*$",
            "",
            cleaned,
            flags=re.IGNORECASE,
        ).strip(" ,-")
        cleaned = re.sub(r"[\s,]+#?\d+$", "", cleaned).strip(" ,-")
        return _limit_text(cleaned or part, 80), "ats_location"
    if short_fallback:
        return short_fallback, "ats_location"
    if state_city:
        return state_city, "ats_location"
    if saw_multi:
        return None, "multi"
    return (None, "remote") if saw_remote else (None, "null")


def quality_missing_fields(raw: RawJob | Job) -> list[str]:
    """Fields required before a role can enter the AI matching feature store."""
    missing: list[str] = []
    if not raw.location:
        missing.append("location")
    if not raw.department:
        missing.append("department")
    if not raw.description or len(raw.description.strip()) < 300:
        missing.append("description")
    return missing


def record_job_lifecycle(session: Session, job: Job, event_type: str, observed_at: datetime,
                         *, reason: str | None = None, source_type: str | None = None) -> None:
    """Persist an immutable lifecycle observation for downstream consumers."""

    session.add(JobLifecycleEvent(
        job=job,
        event_type=event_type,
        observed_at=observed_at,
        reason=reason,
        source_type=source_type,
    ))


def backfill_lifecycle_events(session: Session, batch_size: int = 1000) -> dict[str, int]:
    """Seed lifecycle observations for roles created before event tracking."""

    inserted = 0
    opened = 0
    closed = 0
    event_exists = select(JobLifecycleEvent.id).where(JobLifecycleEvent.job_id == Job.id).exists()
    while True:
        jobs = session.scalars(
            select(Job).where(~event_exists).order_by(Job.first_seen_at, Job.id).limit(max(1, batch_size))
        ).all()
        if not jobs:
            break
        for job in jobs:
            record_job_lifecycle(
                session,
                job,
                "opened",
                job.first_seen_at,
                reason="backfill_first_seen",
                source_type=job.source_type,
            )
            opened += 1
            if job.closed_at:
                record_job_lifecycle(
                    session,
                    job,
                    "closed",
                    job.closed_at,
                    reason=(job.raw_payload or {}).get("closed_reason") or "backfill_closed_at",
                    source_type=job.source_type,
                )
                closed += 1
            inserted += 1
        session.commit()
    return {"jobs": inserted, "opened": opened, "closed": closed}


# These fields are extracted only when the official listing exposes an
# explicit value or a recognisable section.  Their absence is reported as
# feature-store coverage, not as a fabricated value or a crawl failure.
STRUCTURED_FEATURE_FIELDS = (
    "responsibilities",
    "qualifications",
    "qualification",
    "education",
    "education_level",
    "experience",
    "required_skills",
    "preferred_skills",
    "employment_type",
    "workplace_type",
    "remote_type",
    "work_arrangement",
    "compensation",
    "salary_range",
)

# Optional facts are measured separately from the core completeness gate. A
# missing optional section means the employer did not publish it, not that the
# crawler failed.
EXTENDED_FEATURE_FIELDS = (
    "team_context",
    "benefits",
    "application_process",
    "work_authorization",
    "travel",
    "application_deadline",
    "recruiting_program",
)

ENRICHMENT_EXTRACTION_VERSION = "4"

# Bump when deterministic classification coverage changes. The value is kept
# in the payload so existing open roles can be reclassified without a crawl.
DEPARTMENT_EXTRACTION_VERSION = "4"

ENRICHMENT_FEATURE_FIELDS = (
    "job_function",
    "level",
    "visa_sponsorship",
)


def structured_missing_for_job(raw: RawJob | Job) -> list[str]:
    """Return deterministic AI fields not present on a job record."""

    payload = dict(getattr(raw, "raw_payload", None) or getattr(raw, "payload", None) or {})
    missing = structured_missing_fields(
        payload,
        required_skills=list(getattr(raw, "required_skills", None) or []),
        preferred_skills=list(getattr(raw, "preferred_skills", None) or []),
    )
    return [field for field in STRUCTURED_FEATURE_FIELDS if field in missing]


def structured_coverage_for_job(raw: RawJob | Job) -> dict[str, object]:
    """Summarize deterministic field coverage without treating unknown facts as false."""

    missing = structured_missing_for_job(raw)
    total = len(STRUCTURED_FEATURE_FIELDS)
    present = total - len(missing)
    return {
        "fields": list(STRUCTURED_FEATURE_FIELDS),
        "present": present,
        "total": total,
        "rate": round(present / total, 4) if total else 1.0,
        "missing_fields": missing,
    }


def extended_missing_for_job(raw: RawJob | Job) -> list[str]:
    """Return optional published facts absent from one normalized role."""

    return [field for field in EXTENDED_FEATURE_FIELDS if getattr(raw, field, None) in (None, "", [])]


def enrichment_missing_for_job(raw: RawJob | Job) -> list[str]:
    """Return enrichment fields that are still unknown for a job."""

    return [
        field for field in ENRICHMENT_FEATURE_FIELDS
        if getattr(raw, field, None) in (None, "", [])
    ]


def _explicit_department(payload: dict[str, Any]) -> str | None:
    """Return a department/business classification explicitly present in ATS JSON."""

    value = _payload_value(
        payload,
        "department", "Department", "detail_department", "jobFamily", "JobFamily", "businessUnit",
        "BusinessUnit", "businessUnitName", "division", "Division", "team", "Team",
        "primary_category", "category",
    )
    if value in (None, "", []):
        return None
    text = _stringify_value(value).strip()
    return text[:255] if text else None


def _department_from_rules(text: str | None) -> str | None:
    if not text:
        return None
    for label, expression in _DEPARTMENT_RULES:
        if re.search(expression, text, re.IGNORECASE):
            return label
    return None


def _labelled_classification_text(description: str | None) -> str | None:
    """Read only an explicitly labelled team/function value from body text."""

    if not description:
        return None
    text = html_to_text(description)[:3000]
    match = re.search(
        r"(?im)(?:^|\n)\s*(?:department|division|business\s+unit|job\s+family\s+group|job\s+family|job\s+function|career\s+area|business\s+area|line\s+of\s+business|team|job\s+category|category)\s*[:\-]\s*([^\n.;]{2,160})",
        text,
    )
    return match.group(1).strip() if match else None


def resolve_department(title: str, description: str | None, payload: dict[str, Any]) -> tuple[str | None, str, str]:
    """Resolve department with an auditable publication/inference status."""

    explicit = _explicit_department(payload)
    if explicit:
        return explicit, "published", "official_payload"
    labelled = _labelled_classification_text(description)
    if labelled:
        inferred = _department_from_rules(labelled)
        return (inferred or labelled[:255]), "published", "official_description_label"
    inferred = _department_from_rules(title)
    if inferred:
        return inferred, "inferred", "title_rule"
    inferred = _department_from_context(description)
    if inferred:
        return inferred, "inferred", "description_rule"
    return None, "not_published", "none"


def _explicit_enrichment(payload: dict[str, Any]) -> dict[str, Any]:
    """Read enrichment fields exposed by an ATS without inferring missing facts."""

    result: dict[str, Any] = {}
    function = _payload_text(
        payload, "job_function", "jobFunction", "JobFunction", "function", "careerFunction",
        limit=100,
    )
    level = _payload_text(
        payload, "level", "job_level", "jobLevel", "JobLevel", "careerLevel", "experienceLevel",
        limit=100,
    )
    sponsorship = _payload_value(
        payload, "visa_sponsorship", "visaSponsorship", "VisaSponsorship", "sponsorship",
        "workAuthorizationSponsorship", "visaSupport",
    )
    if function:
        result["job_function"] = function
    if level:
        result["level"] = level
    if isinstance(sponsorship, bool):
        result["visa_sponsorship"] = sponsorship
    elif isinstance(sponsorship, (int, float)) and sponsorship in (0, 1):
        result["visa_sponsorship"] = bool(sponsorship)
    elif isinstance(sponsorship, str):
        normalized = sponsorship.strip().casefold()
        if normalized in {"yes", "true", "y", "1", "supported", "available"}:
            result["visa_sponsorship"] = True
        elif normalized in {"no", "false", "n", "0", "not supported", "unavailable"}:
            result["visa_sponsorship"] = False
    return result


def _explicit_enrichment_sources(payload: dict[str, Any]) -> dict[str, str]:
    values = _explicit_enrichment(payload)
    return {key: "official_payload" for key in values}


def _rule_enrichment(title: str, description: str | None) -> dict[str, Any]:
    """Infer only title-led enrichment fields and explicit visa statements."""

    result: dict[str, Any] = {}
    for label, expression in _JOB_FUNCTION_RULES:
        if re.search(expression, title or "", re.IGNORECASE):
            result["job_function"] = label
            break

    level_rules: tuple[tuple[str, str], ...] = (
        ("Internship", r"\bintern(?:ship)?\b|\bsummer\s+analyst\b|\bcampus\b"),
        ("Graduate", r"\bgraduate\s+(?:program|role)\b"),
        ("Managing Director", r"\bmanaging\s+director\b|\bMD\b"),
        ("Partner", r"\bpartner\b"),
        ("Director", r"\bdirector\b"),
        ("VP", r"\bvice\s+president\b|\b(?:senior\s+)?VP\b"),
        ("Manager / Lead", r"\bmanager\b|\blead\b|\bhead\s+of\b"),
        ("Senior Associate", r"\bsenior\s+associate\b"),
        ("Associate", r"\bassociate\b"),
        ("Analyst", r"\banalyst\b"),
        ("Coordinator / Assistant", r"\bcoordinator\b|\b(?:executive\s+)?assistant\b"),
    )
    for label, expression in level_rules:
        if re.search(expression, title or "", re.IGNORECASE):
            result["level"] = label
            break

    text = html_to_text(description or "")
    negative_visa = re.search(
        r"\b(?:no|without|not?)\s+(?:visa\s+)?sponsorship\b|\bwill\s+not\s+sponsor\b|\bsponsorship\s+(?:is\s+)?unavailable\b|\bdoes\s+not\s+sponsor\b|\bnot\s+eligible\s+for\s+sponsorship\b",
        text,
        re.IGNORECASE,
    )
    positive_visa = re.search(
        r"\bvisa\s+sponsorship\s+(?:is\s+)?(?:available|provided|supported)\b|\bwill\s+sponsor\b|\bsponsor(?:s|ing)?\s+(?:a\s+)?work\s+visa\b|\beligible\s+for\s+sponsorship\b",
        text,
        re.IGNORECASE,
    )
    if negative_visa:
        result["visa_sponsorship"] = False
    elif positive_visa:
        result["visa_sponsorship"] = True
    return result


VERIFIED_DETAIL_STATUSES = frozenset({
    "fetched",
    "fetched_json",
    "fetched_jsonld",
    "fetched_html",
})

# Availability is deliberately separate from detail quality. A public ATS can
# reject the crawler while the same URL still works in a normal browser.
LINK_HEALTH_VALID = "valid"
LINK_HEALTH_CLOSED = "closed"
LINK_HEALTH_BLOCKED = "blocked"
LINK_HEALTH_TIMEOUT = "timeout"
LINK_HEALTH_UNKNOWN = "unknown"

_CLOSED_TEXT_RE = re.compile(
    r"(?:job|position|role|opening|vacancy|requisition|opportunity|职位|岗位)"
    r".{0,120}(?:no longer available|has been filled|is closed|was closed|expired|"
    r"has been removed|was removed|is removed|not found|no longer accepting|已关闭|已过期|已下架|不存在)|"
    r"(?:no longer available|position filled|job expired|job not found|opening closed|"
    r"requisition closed|no longer accepting applications|posting has been removed|"
    r"this role is no longer|职位已关闭|岗位已下架|申请已结束)",
    re.IGNORECASE,
)
_JD_SECTION_GUARD_RE = re.compile(
    r"\b(?:responsibilities|qualifications|requirements|what you'?ll do|minimum qualifications|preferred qualifications)\b",
    re.IGNORECASE,
)


def _is_genuine_closed_page(body_text: str) -> bool:
    """Close-phrase length guard (Q3-1): avoid false-closing long live JDs that mention closure phrases."""
    text = (body_text or "").strip()
    if not text:
        return False
    m = _CLOSED_TEXT_RE.search(text)
    if not m:
        return False
    if len(text) <= 1200:
        return True
    # Medium page: only treat as closed if the phrase appears near the top AND there are no JD section headings
    if len(text) <= 2000 and m.start() <= 400 and not _JD_SECTION_GUARD_RE.search(text):
        return True
    return False


_PLACEHOLDER_LOCATION_RE = re.compile(
    r"^(?:multiple(?:\s+locations?)?|various(?:\s+locations?)?|unknown|tbd|n/?a|\d+\s+locations?)$",
    re.IGNORECASE,
)


def _should_replace_location_with_detail(current_location: str | None, detail_location: Any) -> bool:
    """Prevent noisy/redundant detail locations from overwriting a clean listing location (Q3-1)."""
    cand = str(detail_location or "").strip()
    if not cand or "{" in cand or "}" in cand:
        return False
    cur = str(current_location or "").strip()
    if not cur or _PLACEHOLDER_LOCATION_RE.match(cur):
        return True
    # Reject concatenated Phenom-style duplicates like "Boston, MA; Boston; MA; United States"
    if cand.count(";") >= 2 and cur.count(";") == 0:
        return False
    # Allow replacing only when detail location cleanly refines current location (e.g. "Boston" -> "Boston, MA, United States")
    if cur.casefold() in cand.casefold() and len(cand) <= len(cur) + 40 and ";" not in cand:
        return True
    return False


_BLOCKED_TEXT_RE = re.compile(
    r"(?:access denied|forbidden|captcha|verify you are human|unusual traffic|"
    r"enable javascript to continue|checking your browser|security verification|"
    r"cloudflare|akamai bot)",
    re.IGNORECASE,
)


def _availability_payload(
    *,
    availability: str,
    link_health: str,
    reason: str,
    checked_at: str,
    http_status: int | None = None,
) -> dict[str, Any]:
    """Build an auditable availability result without changing Job.status."""

    payload: dict[str, Any] = {
        "availability_status": availability,
        "link_health": link_health,
        "link_check_error": reason[:500],
        "availability_checked_at": checked_at,
        "details_checked_at": checked_at,
    }
    retry_hours = {
        LINK_HEALTH_BLOCKED: 12,
        LINK_HEALTH_TIMEOUT: 4,
        LINK_HEALTH_UNKNOWN: 6,
    }.get(link_health)
    if retry_hours is not None:
        payload["detail_retry_after"] = (
            datetime.fromisoformat(checked_at) + timedelta(hours=retry_hours)
        ).isoformat()
    if http_status is not None:
        payload["link_check_http_status"] = http_status
    return payload


def _classify_detail_exception(exc: Exception) -> tuple[str, str, int | None]:
    """Classify a failed detail request without treating bot protection as closure."""

    if isinstance(exc, httpx.HTTPStatusError) and exc.response is not None:
        status = exc.response.status_code
        if status in {404, 410}:
            return LINK_HEALTH_CLOSED, f"HTTP {status}: official detail is gone", status
        if status in {401, 403, 429}:
            return LINK_HEALTH_BLOCKED, f"HTTP {status}: official detail requires browser verification", status
        if status >= 500:
            return LINK_HEALTH_UNKNOWN, f"HTTP {status}: official detail server error", status
        return LINK_HEALTH_UNKNOWN, f"HTTP {status}: official detail request was inconclusive", status

    message = str(exc)
    if _BLOCKED_TEXT_RE.search(message):
        return LINK_HEALTH_BLOCKED, "official detail returned an anti-bot or browser-verification challenge", None
    if isinstance(exc, httpx.TimeoutException):
        return LINK_HEALTH_TIMEOUT, f"{type(exc).__name__}: official detail request timed out", None
    return LINK_HEALTH_UNKNOWN, f"{type(exc).__name__}: {message}"[:500], None


def _listing_state(raw: RawJob) -> tuple[str, str | None]:
    """Reject explicit closed rows before they reach the open-job table."""

    payload = raw.payload or {}
    for key in ("status", "job_status", "jobStatus", "state", "availability_status"):
        value = payload.get(key)
        if isinstance(value, str):
            normalized = value.strip().casefold().replace("-", "_").replace(" ", "_")
            if normalized in {"closed", "close", "expired", "withdrawn", "removed", "filled", "inactive", "not_found"}:
                return "closed", f"source payload {key}={value}"
            if normalized in {"blocked", "challenge", "captcha"}:
                return "blocked", f"source payload {key}={value}"
    if payload.get("is_active") is False or payload.get("isActive") is False:
        return "closed", "source payload marked the listing inactive"
    if not raw.url or not raw.url.strip():
        return "invalid", "listing did not provide a URL"
    try:
        parsed = urlparse(raw.url)
    except ValueError:
        return "invalid", "listing URL could not be parsed"
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        return "invalid", "listing URL is not an HTTP(S) URL"
    if not raw.title or not raw.title.strip() or raw.title.strip().casefold() in {"untitled", "job", "position"}:
        return "invalid", "listing did not provide a real title"
    return "open", None

# Listing connectors are allowed to add their own freshness metadata, but they
# must not replace evidence from a previously successful official detail fetch.
# Keep this list explicit so future connector payloads cannot accidentally
# downgrade the quality state by reusing a generic ``detail_status`` key.
DETAIL_METADATA_KEYS = frozenset({
    "detail_status",
    "detail_status_reason",
    "detail_source_url",
    "detail_url",
    "detail_request_url",
    "detail_payload",
    "detail_location",
    "detail_department",
    "metadata_quality",
    "official_page_title",
    "official_page_status",
    "department_status",
    "department_source",
    "department_extraction_version",
    "fetched_by",
    "fetched_at",
    "details_checked_at",
    "availability_status",
    "link_health",
    "link_check_http_status",
    "link_check_error",
    "availability_checked_at",
})


_DEPARTMENT_RULES: tuple[tuple[str, str], ...] = (
    ("Fund Accounting", r"\bfund\s+accounting\b"),
    ("Fund Services", r"\bfund\s+services?\b|\btransfer\s+agency\b|\bcustody\s+services?\b"),
    ("Private Equity", r"\bprivate\s+equity\b|\bprivate\s+markets?\b"),
    ("Investment Banking", r"\binvestment\s+bank(?:ing)?\b|\bm\s*&\s*a\b|mergers?\s+and\s+acquisitions?|\bleveraged\s+finance\b|\bfinancial\s+sponsors?\b"),
    ("Capital Markets", r"\bcapital\s+markets?\b|\bdebt\s+capital\b|\bequity\s+capital\b|\bcapital\s+origination\b"),
    ("Mortgage Banking", r"\bmortgage\b|\bhome\s+lending\b|\bloan\s+servicing\b"),
    ("Wealth Management", r"\bwealth\s+management\b|\bprivate\s+wealth\b|\bprivate\s+client\b|\bprivate\s+banker\b|\bfinancial\s+(?:solutions\s+)?advisor\b|\bfinancial\s+adviser\b|\bmerrill\b|\bregistered\s+client\s+associate\b|\binvestment\s+consultant\b|\btrust\s+officer\b"),
    ("Asset Management", r"\basset\s+management\b|\binvestment\s+management\b|\bportfolio\s+management\b|\bportfolio\s+manager\b"),
    ("Real Estate", r"\breal\s+estate\b|\bproperty\s+investment\b"),
    ("Commercial Banking", r"\bcommercial\s+(?:banking|loan|lending|relationship|term)\b|\bbusiness\s+banking\b|\bbusiness\s+relationship\s+manager\b|\btrade\s+services?\b|\bcash\s+management\b"),
    ("Corporate Banking", r"\bcorporate\s+banking\b|\bglobal\s+corporate\b"),
    ("Retail Banking", r"\brelationship\s+banker\b|\bpersonal\s+banker\b|\bbranch\b|\bfinancial\s+center\b|\bconsumer\s+banking\b|\bretail\s+banking\b|\bcustomer\s+service\s+representative\b"),
    ("Payments", r"\bpayments?\b|\bmerchant\s+services?\b|\bcard\s+(?:services?|products?)\b"),
    ("Product Management", r"\bproduct\s+(?:manager|owner|management)\b"),
    ("Sales & Trading", r"\bsales\s*&\s*trading\b|\bsales\s+and\s+trading\b|\btrader\b|\btrading\b"),
    ("Research", r"\bequity\s+research\b|\bcredit\s+research\b|\bresearch\s+(?:analyst|associate|scientist)\b"),
    ("Risk", r"\brisk\s+(?:management|analyst|manager|officer)\b|\bmarket\s+risk\b|\bcredit\s+risk\b|\boperational\s+risk\b"),
    ("Compliance", r"\bcompliance\b|\bfinancial\s+crime\b|\banti[- ]money\s+laundering\b|\bAML\b"),
    ("Legal", r"\blegal\b|\battorney\b|\bcounsel\b|\bsolicitor\b"),
    ("Audit", r"\binternal\s+audit\b|\bauditor\b|\baudit\b"),
    ("Tax", r"\btax\b|\btaxation\b"),
    ("Finance & Accounting", r"\baccount(?:ing|ancy)\b|\bfinance\b|\bfinancial\s+planning\b|\bcontroller\b|\btreasury\b"),
    ("Data & Analytics", r"\bdata\s+(?:analyst|analytics?|scientist|engineering)\b|\bmachine\s+learning\b|\banalytics\b"),
    ("Technology", r"\bsoftware\s+(?:engineer|developer)\b|\bsite\s+reliability\b|\bplatform\s+engineer(?:ing)?\b|\bapplications?\s+development\b|\btechnology\b|\bdeveloper\b|\bengineering\b|\bcyber\s*security\b|\bfull[- ]?stack\b"),
    ("Operations", r"\boperations?\b|\bmiddle\s+office\b|\bback\s+office\b|\btrade\s+support\b"),
    ("Client Service", r"\bclient\s+(?:service|support|relationship)\b|\bclient\s+management\b"),
    ("Investor Relations", r"\binvestor\s+relations?\b"),
    ("Human Resources", r"\bhuman\s+resources?\b|\bHR\b|\btalent\s+acquisition\b|\brecruit(?:er|ing)\b"),
    ("Marketing & Communications", r"\bmarketing\b|\bcommunications?\b|\bpublic\s+relations?\b"),
    ("Corporate Strategy", r"\bcorporate\s+strategy\b|\bstrateg(?:y|ic)\b"),
    ("Administrative", r"\badministrative\b|\badministrator\b|\bexecutive\s+assistant\b|\bcoordinator\b"),
)

# Body-level inference is intentionally narrower than title classification.
# Generic employer boilerplate often mentions finance, clients, or risk even
# for technology and HR roles, so only distinctive business phrases qualify.
_DEPARTMENT_CONTEXT_RULES: tuple[tuple[str, str], ...] = (
    ("Mortgage Banking", r"\b(?:mortgage|home\s+lending|loan\s+servicing)\b"),
    ("Retail Banking", r"\b(?:retail\s+bank|consumer\s+bank|financial\s+center|universal\s+banker|branch\s+banking)\b"),
    ("Commercial Banking", r"\b(?:commercial\s+bank|business\s+bank|cash\s+management|trade\s+services?)\b"),
    ("Corporate Banking", r"\b(?:corporate\s+bank|corporate\s+banking)\b"),
    ("Payments", r"\b(?:payments?|merchant\s+services?|commercial\s+cards?)\b"),
    ("Wealth Management", r"\b(?:wealth\s+management|private\s+bank(?:er|ing)|financial\s+solutions\s+advisor|investment\s+consultant)\b"),
    ("Investment Banking", r"\b(?:investment\s+bank(?:ing)?|mergers?\s+and\s+acquisitions?|leveraged\s+finance|financial\s+sponsors?)\b"),
    ("Private Equity", r"\b(?:private\s+equity|private\s+markets?)\b"),
    ("Asset Management", r"\b(?:asset\s+management|investment\s+management|portfolio\s+management|fixed\s+income)\b"),
    ("Sales & Trading", r"\b(?:sales\s+and\s+trading|trading\s+desk|physical\s+(?:gas|power)|energy\s+marketing|commodit(?:y|ies)\s+trading)\b"),
    ("Research", r"\b(?:equity\s+research|credit\s+research|quantitative\s+research)\b"),
    ("Risk", r"\b(?:market\s+risk|credit\s+risk|operational\s+risk|risk\s+management)\b"),
    ("Compliance", r"\b(?:financial\s+crime|anti[- ]money\s+laundering|AML|compliance\s+function)\b"),
    ("Technology", r"\b(?:site\s+reliability|software\s+engineering|platform\s+engineering|applications?\s+development|information\s+technology|cyber\s+security)\b"),
    ("Data & Analytics", r"\b(?:data\s+science|data\s+analytics|machine\s+learning|artificial\s+intelligence)\b"),
    ("Finance & Accounting", r"\b(?:fund\s+accounting|financial\s+reporting|general\s+ledger|corporate\s+finance|treasury\s+function)\b"),
)


def _department_from_context(text: str | None) -> str | None:
    if not text:
        return None
    for label, expression in _DEPARTMENT_CONTEXT_RULES:
        if re.search(expression, html_to_text(text), re.IGNORECASE):
            return label
    return None


def _department_matches(current: str | None, resolved: str | None) -> bool:
    """Compare normalized labels without requiring identical punctuation."""

    if not current or not resolved:
        return False
    left = re.sub(r"[^a-z0-9]+", "", current.casefold())
    right = re.sub(r"[^a-z0-9]+", "", resolved.casefold())
    return bool(left and right and (left == right or left in right or right in left))


_JOB_FUNCTION_RULES: tuple[tuple[str, str], ...] = (
    ("Investment Banking", r"\binvestment\s+bank(?:ing)?\b|\bm\s*&\s*a\b|mergers?\s+and\s+acquisitions?|\bleveraged\s+finance\b"),
    ("Private Equity", r"\bprivate\s+equity\b|\bprivate\s+markets?\b"),
    ("Asset Management", r"\basset\s+management\b|\binvestment\s+management\b"),
    ("Portfolio Management", r"\bportfolio\s+management\b|\bportfolio\s+manager\b"),
    ("Quantitative Research", r"\bquantitative\s+research\b|\bquant\s+research\b|\bquantitative\b|\bquant\b"),
    ("Trading", r"\btrader\b|\btrading\b"),
    ("Research", r"\bequity\s+research\b|\bcredit\s+research\b|\bresearch\s+(?:analyst|associate|scientist)\b"),
    ("Risk", r"\brisk\b"),
    ("Compliance", r"\bcompliance\b|\bfinancial\s+crime\b|\banti[- ]money\s+laundering\b|\bAML\b"),
    ("Legal", r"\blegal\b|\battorney\b|\bcounsel\b|\bsolicitor\b"),
    ("Finance", r"\bfinance\b|\bfinancial\s+planning\b|\btreasury\b"),
    ("Accounting", r"\baccount(?:ing|ancy)\b|\bcontroller\b"),
    ("Audit", r"\bauditor\b|\baudit\b"),
    ("Tax", r"\btax\b|\btaxation\b"),
    ("Operations", r"\boperations?\b|\bmiddle\s+office\b|\btrade\s+support\b"),
    ("Client Service", r"\bclient\s+(?:service|support|relationship|management)\b"),
    ("Wealth Management", r"\bwealth\s+management\b|\bprivate\s+wealth\b|\bprivate\s+client\b|\bprivate\s+banker\b|\bfinancial\s+(?:solutions\s+)?advisor\b|\bfinancial\s+adviser\b|\bmerrill\b|\bregistered\s+client\s+associate\b|\binvestment\s+consultant\b|\btrust\s+officer\b"),
    ("Mortgage Banking", r"\bmortgage\b|\bhome\s+lending\b|\bloan\s+servicing\b"),
    ("Commercial Banking", r"\bcommercial\s+(?:banking|loan|lending|relationship|term)\b|\bbusiness\s+banking\b|\bbusiness\s+relationship\s+manager\b|\btrade\s+services?\b|\bcash\s+management\b"),
    ("Corporate Banking", r"\bcorporate\s+banking\b|\bglobal\s+corporate\b"),
    ("Retail Banking", r"\brelationship\s+banker\b|\bpersonal\s+banker\b|\bbranch\b|\bfinancial\s+center\b|\bconsumer\s+banking\b|\bretail\s+banking\b|\bcustomer\s+service\s+representative\b"),
    ("Payments", r"\bpayments?\b|\bmerchant\s+services?\b|\bcard\s+(?:services?|products?)\b"),
    ("Product Management", r"\bproduct\s+(?:manager|owner|management)\b"),
    ("Technology", r"\btechnology\b|\bcyber\s*security\b|\bsite\s+reliability\b|\bplatform\s+engineering\b|\bapplications?\s+development\b"),
    ("Software Engineering", r"\bsoftware\s+(?:engineer|developer|development)\b|\bbackend\b|\bfrontend\b|\bfull[- ]stack\b|\bfullstack\b|\bdeveloper\b|\bSRE\b"),
    ("Data & Analytics", r"\bdata\s+(?:analyst|analytics?|scientist|engineer)\b|\banalytics\b|\bmachine\s+learning\b"),
    ("Real Estate", r"\breal\s+estate\b|\bproperty\s+investment\b"),
    ("Investor Relations", r"\binvestor\s+relations?\b"),
    ("Human Resources", r"\bhuman\s+resources?\b|\bHR\b|\btalent\s+acquisition\b"),
    ("Marketing", r"\bmarketing\b|\bcommunications?\b|\bpublic\s+relations?\b"),
    ("Corporate Strategy", r"\bcorporate\s+strategy\b|\bstrateg(?:y|ic)\b"),
    ("Administrative", r"\badministrative\b|\badministrator\b|\bexecutive\s+assistant\b|\bcoordinator\b"),
)


def _has_verified_detail(payload: dict) -> bool:
    """Return whether a stored payload contains a successful detail fetch."""

    return payload.get("detail_status") in VERIFIED_DETAIL_STATUSES or payload.get("metadata_quality") in {
        "official_browser_detail",
        "official_detail",
    }


_APPLICATION_DEADLINE_DATE_RE = re.compile(
    r"\b(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|"
    r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|"
    r"jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|"
    r"dec(?:ember)?)\s+\d{1,2}(?:,\s*\d{4})?)\b",
    re.IGNORECASE,
)
_APPLICATION_DEADLINE_STATUS_RE = re.compile(
    r"\b(?:rolling basis|open until filled|until filled|ongoing|no deadline|none)\b",
    re.IGNORECASE,
)


def _plausible_application_deadline(value: Any) -> bool:
    """Reject a whole posting body accidentally stored as a deadline."""

    if value in (None, "", []):
        return False
    if not isinstance(value, str):
        value = _stringify_value(value)
    text = re.sub(r"\s+", " ", str(value)).strip()
    if len(text) > 160:
        return False
    return bool(_APPLICATION_DEADLINE_DATE_RE.search(text) or _APPLICATION_DEADLINE_STATUS_RE.search(text))


def _merge_structured_fields(
    title: str,
    description: str | None,
    payload: dict,
    *,
    replace_longer: bool = False,
    location: str | None = None,
    country: str | None = None,
) -> tuple[dict, dict]:
    """Merge deterministic fields without overwriting better explicit values."""

    before = dict(payload)
    if "application_deadline" in payload and not _plausible_application_deadline(payload.get("application_deadline")):
        payload.pop("application_deadline", None)
        payload.pop("applicationDeadline", None)
        payload.pop("closingDate", None)
        payload.pop("applyBy", None)
    # Remove stale ATS sentinels from records created before salary validation
    # was added. Unknown compensation must remain unknown, never zero dollars.
    for salary_key in ("compensation", "salary_range"):
        if salary_key in payload:
            normalized_salary = _normalize_compensation(payload.get(salary_key))
            if normalized_salary is None:
                payload.pop(salary_key, None)
            else:
                payload[salary_key] = normalized_salary
    extracted = extract_structured_fields(
        title, description, payload, location=location, country=country,
    )
    inferred_fields = set(extracted.get("_structured_inferred_fields") or [])
    field_sources = dict(payload.get("structured_field_sources") or {})
    def normalized(value: Any) -> str:
        return re.sub(r"\s+", " ", html_to_text(str(value or ""))).strip().casefold()

    # A few ATS JSON-LD implementations copy the entire description into
    # both ``responsibilities`` and ``qualifications``. Remove that stale
    # top-level projection before merging the corrected section extraction;
    # the original detail payload remains intact as source evidence.
    current_responsibilities = normalized(payload.get("responsibilities"))
    current_qualifications = normalized(payload.get("qualifications"))
    current_qualification_alias = normalized(payload.get("qualification"))
    extracted_responsibilities = normalized(extracted.get("responsibilities"))
    extracted_qualifications = normalized(extracted.get("qualifications"))
    if (
        current_responsibilities
        and not current_qualifications
        and current_responsibilities == current_qualification_alias
        and len(current_responsibilities) < 200
    ):
        payload.pop("qualification", None)
        field_sources.pop("qualification", None)
    if (
        current_responsibilities
        and current_responsibilities == current_qualifications
        and (
            current_responsibilities != extracted_responsibilities
            or current_qualifications != extracted_qualifications
        )
    ):
        for stale_key in ("responsibilities", "qualifications", "qualification"):
            payload.pop(stale_key, None)
            field_sources.pop(stale_key, None)
    explicit_aliases: dict[str, tuple[str, ...]] = {
        "responsibilities": ("ExternalResponsibilitiesStr", "jobResponsibilities"),
        "qualifications": ("ExternalQualificationsStr", "jobQualifications", "requiredQualifications"),
        "qualification": ("ExternalQualificationsStr", "jobQualifications", "requiredQualifications"),
        "education": ("StudyLevel", "educationRequirements", "EducationLevel", "degreeRequirement"),
        "education_level": ("educationLevel", "StudyLevel", "minimumEducation", "degreeRequirement"),
        "experience": ("Experience", "experienceRequirements", "YearsOfExperience", "minimumExperience"),
        "required_skills": ("requiredSkills", "mustHaveSkills", "keySkills"),
        "preferred_skills": ("preferredSkills", "preferredQualifications", "desiredSkills", "niceToHaveSkills"),
        "employment_type": ("EmploymentType", "JobSchedule", "WorkerType", "WorkerTypeName", "JobType", "employmentType", "timeType", "commitment"),
        "workplace_type": ("WorkplaceType", "WorkplaceTypeCode", "workplaceType", "workLocationType", "locationType", "workLocationOption", "work_location_option", "remoteType", "jobLocationType"),
        "remote_type": ("remoteType", "remoteWorkType", "telecommuteType", "workplaceType", "WorkplaceType"),
        "work_arrangement": ("workArrangement", "work_arrangement_type", "workLocationType", "locationType", "workplaceType"),
        "compensation": ("salary", "salaryRange", "salary_range", "baseSalary", "basePay", "payRange", "compensation"),
        "salary_range": ("salaryRange", "baseSalary", "basePay", "payRange", "compensation", "salary"),
        "additional_locations": ("additionalLocations", "secondaryLocations", "otherWorkLocations", "allLocations"),
        "date_posted": Job.DATE_POSTED_ALIASES,
        "valid_through": ("ExternalPostedEndDate", "PostingEndDate", "validThrough", "endDate", "postingEndDate"),
        "team_context": ("teamDescription", "aboutTheTeam", "teamOverview", "whoYoullWorkWith"),
        "benefits": ("benefits", "benefitSummary", "totalRewards", "perks"),
        "application_process": ("applicationProcess", "howToApply", "selectionProcess", "interviewProcess"),
        "work_authorization": ("workAuthorization", "rightToWork", "visaSponsorship", "sponsorship"),
        "travel": ("travelRequirements", "travelExpectation", "travelPercentage", "travel"),
        "application_deadline": ("applicationDeadline", "closingDate", "applyBy", "validThrough", "PostingEndDate"),
        "recruiting_program": ("programType", "programmeType", "experienceCategory", "careerProgram", "recruitingProgram"),
    }

    def source_for(key: str) -> str:
        if key in inferred_fields:
            return "official_description_inferred"
        aliases = explicit_aliases.get(key, ())
        detail = before.get("detail_payload")
        if isinstance(detail, dict) and any(detail.get(name) not in (None, "", []) for name in (key, *aliases)):
            return "official_payload"
        if any(before.get(name) not in (None, "", []) for name in aliases):
            return "official_payload"
        if description:
            return "official_description"
        return "unknown"

    for key, value in extracted.items():
        if key in {"structured_extraction_version", "structured_extraction_method", "_structured_inferred_fields"}:
            payload[key] = value
            if key == "_structured_inferred_fields":
                payload.pop(key, None)
            continue
        if key == "application_deadline" and not _plausible_application_deadline(value):
            continue
        current = payload.get(key)
        if current in (None, "", []):
            payload[key] = value
            field_sources[key] = source_for(key)
            continue
        if replace_longer and isinstance(value, str) and isinstance(current, str) and len(value) > len(current):
            payload[key] = value
            field_sources[key] = source_for(key)
        elif replace_longer and isinstance(value, list) and isinstance(current, list) and len(value) > len(current):
            payload[key] = value
            field_sources[key] = source_for(key)
        else:
            field_sources.setdefault(key, source_for(key))
    payload["structured_field_sources"] = field_sources
    payload["structured_missing_fields"] = structured_missing_fields(payload)
    return payload, extracted


def upsert_job(
    session: Session,
    company: Company,
    raw: RawJob,
    source_type: str | None = None,
    *,
    create_if_missing: bool = True,
    reopen: bool = True,
    known: Any | None = None,
) -> tuple[Job | None, bool]:
    now = datetime.now(timezone.utc)
    external_job_id = _limit_text(raw.external_job_id, 255)
    source_url = _limit_text(raw.url, 2048) or company.career_url
    title = _limit_text(raw.title, 500) or "Untitled"
    incoming_payload = dict(raw.payload or {})
    payload_description = _official_description(incoming_payload)
    raw_description = raw.description
    description_from_payload = False
    if payload_description and len(payload_description.strip()) > len((raw_description or "").strip()):
        raw_description = payload_description
        description_from_payload = True
    payload_location = _payload_text(
        incoming_payload,
        "location", "Location", "primaryLocation", "PrimaryLocation", "locationsText",
        "jobRequisitionLocation", limit=500,
    )
    payload_department = _explicit_department(incoming_payload)
    location = _limit_text(raw.location or payload_location, 500)
    department = _limit_text(raw.department or payload_department, 255)
    url_hash = _hash(source_url)
    candidate_identity = identity_hash(str(company.id), title, location)
    # `known` is an optional pre-built index of the jobs this board already has.
    # A bulk poll loads the whole board once and passes it in, which turns the two
    # lookups below from one round-trip per job into one per board: profiled
    # 2026-12-01 on a 5,058-posting board, those lookups were 18.6 s of a 31.1 s
    # write (10,116 scalar() calls = 2 per job). A miss still runs the original
    # queries, so a job that already exists under another source key is still
    # found and never duplicated.
    existing = known.find(url_hash, external_job_id, company.id) if known else None
    if not existing:
        existing = session.scalar(select(Job).where(Job.url_hash == url_hash))
    if not existing and external_job_id:
        existing = session.scalar(select(Job).where(Job.company_id == company.id, Job.external_job_id == external_job_id))
    if not existing and not external_job_id:
        # Identity hashes are a fallback for sources without a stable job ID. Some
        # boards legitimately publish multiple roles with the same title/location.
        # Never apply this fallback when the source supplied a stable ID: two
        # distinct requisitions can intentionally share both fields.
        existing = session.scalars(select(Job).where(Job.identity_hash == candidate_identity).order_by(Job.first_seen_at)).first()
    created = existing is None
    if created and not create_if_missing:
        return None, False
    was_closed = bool(existing and existing.status == JobStatus.CLOSED)
    if was_closed and not reopen:
        return existing, False
    job = existing or Job(company_id=company.id, source_url=source_url, url_hash=url_hash,
                          identity_hash=candidate_identity, title=title)
    existing_payload = dict(job.raw_payload or {}) if existing else {}
    previous_feed_signature = existing_payload.get("feed_content_signature")
    if not department and existing_payload:
        department = _limit_text(_explicit_department(existing_payload), 255)
    incoming_detail = incoming_payload.get("detail_status") in VERIFIED_DETAIL_STATUSES
    existing_verified_detail = bool(existing and _has_verified_detail(existing_payload))
    # A later listing refresh often contains only a short teaser. Keep a
    # previously hydrated body and its structured detail payload unless the
    # incoming record is itself a verified detail response.
    effective_description = raw_description
    if existing and not incoming_detail and len((job.description or "").strip()) > len((raw_description or "").strip()):
        effective_description = job.description
    description_grew = existing and len((effective_description or "").strip()) > len((job.description or "").strip())
    effective_location = location or (job.location if existing else None)
    effective_department = department or (job.department if existing else None)
    if raw.department:
        department_status, department_source = "published", "connector_field"
    elif payload_department:
        department_status, department_source = "published", "official_payload"
    elif existing and effective_department:
        department_status = existing_payload.get("department_status") or (
            "published" if _explicit_department(existing_payload) else "legacy_unknown"
        )
        department_source = existing_payload.get("department_source") or "existing_record"
    else:
        resolved_department, department_status, department_source = resolve_department(
            title, effective_description, {**existing_payload, **incoming_payload}
        )
        if resolved_department:
            effective_department = _limit_text(resolved_department, 255)
    effective_source_type = source_type or company.connector_type
    if existing_verified_detail and not incoming_detail and job.source_type:
        # A sitemap/RSS listing refresh can carry a synthetic ``not_fetched``
        # marker. Preserve the source family that produced the authoritative
        # detail body so downstream repair and dashboard quality remain true.
        effective_source_type = job.source_type
        incoming_payload = {
            key: value for key, value in incoming_payload.items()
            if key not in DETAIL_METADATA_KEYS
        }
    job.external_job_id, job.source_url, job.source_type, job.title = external_job_id, source_url, effective_source_type, title
    explicit_official_country = incoming_payload.get("official_country")
    resolved_country = (
        str(explicit_official_country).strip()
        if isinstance(explicit_official_country, str) and explicit_official_country.strip()
        else infer_country(effective_location)
    )
    job.location, job.country, job.department, job.description = effective_location, resolved_country, effective_department, effective_description
    job.city, job.city_source = infer_city(effective_location)
    payload = {**existing_payload, **incoming_payload}
    # U8-8: Allow strictly newer official posted timestamps (e.g. Breezy
    # published_date bump/repost) to advance `date_posted` forward without ever
    # fabricating dates or overwriting with stale/future values.
    refreshed_posted = _newer_official_date_posted(existing_payload, incoming_payload, now)
    if refreshed_posted is not None:
        payload["date_posted"] = refreshed_posted
        refreshed_sources = dict(payload.get("structured_field_sources") or {})
        refreshed_sources["date_posted"] = "official_payload"
        payload["structured_field_sources"] = refreshed_sources
    if incoming_detail:
        # A successful remote/detail refresh supersedes a previous transient
        # error. Do not leave a stale failure reason visible in the dashboard.
        payload.pop("detail_status_reason", None)
    payload["department_status"] = department_status
    payload["department_source"] = department_source
    payload["department_extraction_version"] = DEPARTMENT_EXTRACTION_VERSION
    payload, extracted = _merge_structured_fields(
        title,
        effective_description,
        payload,
        replace_longer=bool(description_grew and incoming_detail),
        location=effective_location,
        country=resolved_country,
    )
    if description_from_payload and effective_description == raw_description:
        payload["description_source"] = "official_payload"
        payload["description_status"] = "official_payload_body"
    effective_raw = RawJob(raw.external_job_id, title, source_url, effective_location, effective_department, effective_description, payload)
    missing_fields = quality_missing_fields(effective_raw)
    payload["data_completeness"] = "complete" if not missing_fields else "partial"
    payload["missing_fields"] = missing_fields
    payload["quality_checked_at"] = now.isoformat()
    job.raw_payload, job.status, job.last_seen_at, job.closed_at, job.updated_at = payload, JobStatus.OPEN, now, None, now
    job.missing_streak = 0
    if created:
        session.add(job)
        record_job_lifecycle(session, job, "opened", now, reason="first_seen", source_type=effective_source_type)
    elif was_closed:
        record_job_lifecycle(
            session,
            job,
            "reopened",
            now,
            reason="present_in_successful_crawl",
            source_type=effective_source_type,
        )
    if not job.required_skills and extracted.get("required_skills"):
        job.required_skills = extracted["required_skills"]
    if not job.preferred_skills and extracted.get("preferred_skills"):
        job.preferred_skills = extracted["preferred_skills"]
    if description_grew:
        # A longer official body changes the feature-extraction input. Force a
        # fresh enrichment pass instead of serving vectors derived from a teaser.
        job.enriched_at = None
        job.enrichment_provider = None
        job.enrichment_error = None
        job.required_skills, job.preferred_skills = [], []
    refresh_feed_revision(job, previous_feed_signature, now)
    return job, created


# These values have appeared in legacy connectors as a fake "large enough"
# total. They are never a count that can be shown as official.
_OFFICIAL_COUNT_SENTINELS = {9999, 99999}
_COUNT_METADATA_KEYS = {
    "source_reported_count", "source_expected_count", "source_complete",
    "source_invalid_count", "source_duplicate_count", "source_missing_count",
}


def _safe_source_count(value: Any) -> int | None:
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return None
    if parsed < 0 or parsed > 1_000_000 or parsed in _OFFICIAL_COUNT_SENTINELS:
        return None
    return parsed


def _select_completeness_sources(sources: list[CompanySource]) -> list[CompanySource]:
    """Return the sources allowed to set official counts and close roles.

    An explicit ``completeness_source: true`` flag wins.  If none is marked,
    keep the historical behaviour of using every active source.
    """
    marked = [
        source for source in sources
        if bool((source.connector_config or {}).get("completeness_source"))
    ]
    return marked or list(sources)


def _is_enrichment_only_source(source: CompanySource, marked_completeness: list[CompanySource]) -> bool:
    """Return True when a source may fill fields but must not list or close.

    Explicit ``enrichment_only`` always wins. Once a company marks a
    completeness source, every other active source is field-fill only so a
    secondary RSS/Workday row cannot inflate open_jobs or block closing.
    """
    config = source.connector_config or {}
    if bool(config.get("enrichment_only")):
        return True
    if marked_completeness and source.id not in {item.id for item in marked_completeness}:
        return True
    return False


def _source_count_observation(source: CompanySource, source_jobs: list[RawJob]) -> dict[str, Any]:
    """Return an auditable official count for one fetched official source.

    Older adapters return only rows.  Their pagination still terminates at an
    empty page, so a non-empty result is an exact list count when no explicit
    publisher total exists.  Adapters that expose a publisher total retain it
    even when the fetched page set is short; that is useful for reconciliation,
    while ``source_complete`` continues to protect lifecycle closing.
    """
    payloads = [raw.payload or {} for raw in source_jobs]
    reported_values = [
        _safe_source_count(payload.get("source_reported_count"))
        for payload in payloads
        if payload.get("source_reported_count") is not None
    ]
    canonical_values = [
        _safe_source_count(payload.get("source_expected_count"))
        for payload in payloads
        if payload.get("source_expected_count") is not None
    ]
    reported = max((value for value in reported_values if value is not None), default=None)
    canonical = max((value for value in canonical_values if value is not None), default=None)
    complete_flags = [payload.get("source_complete") for payload in payloads if "source_complete" in payload]
    explicitly_incomplete = any(value is False for value in complete_flags)
    explicitly_complete = bool(complete_flags) and not explicitly_incomplete and all(value is True for value in complete_flags)
    unique_ids = {str(raw.external_job_id or raw.url) for raw in source_jobs if raw.external_job_id or raw.url}
    fetched_count = len(unique_ids)
    # Amazon's public search endpoint reports ``hits=10000`` as a provider
    # ceiling.  Older payloads do not carry a coverage note, so identify that
    # source explicitly and keep the number as a lower bound only.
    source_name = str(source.source_type or "").casefold()
    amazon_cap = source_name == "amazon" and reported == 10000 and fetched_count >= 10000
    capped = amazon_cap or any("ceiling" in str(payload.get("source_coverage_note") or "").casefold() for payload in payloads)

    # Greenhouse, Ashby, Lever, RSS and the other list adapters have no source
    # total but do fetch until the official listing ends. Record that exact
    # list count in the row metadata so the existing run aggregation and older
    # consumers can use it too. The generic HTML discovery adapter is excluded
    # because one page of JSON-LD is not a completeness boundary.
    inferred = None
    if reported is None and canonical is None and not explicitly_incomplete:
        if fetched_count > 0 and source.source_type != "official":
            inferred = fetched_count
            canonical = fetched_count
            explicitly_complete = True
            for raw in source_jobs:
                raw.payload.setdefault("source_reported_count", fetched_count)
                raw.payload.setdefault("source_expected_count", fetched_count)
                raw.payload.setdefault("source_complete", True)
                raw.payload.setdefault("source_count_basis", "complete_official_list")

    if capped:
        return {
            "source_type": source.source_type,
            "count": None,
            "status": "capped_unavailable",
            "basis": "provider_cap",
            "complete": False,
            "fetched_count": fetched_count,
            "lower_bound": reported or fetched_count or None,
        }
    if reported is not None:
        return {
            "source_type": source.source_type,
            "count": reported,
            "status": "publisher_reported_complete" if explicitly_complete else "publisher_reported",
            "basis": "publisher_total",
            "complete": explicitly_complete,
            "fetched_count": fetched_count,
            "lower_bound": None,
        }
    if canonical is not None and (explicitly_complete or not complete_flags):
        return {
            "source_type": source.source_type,
            "count": canonical,
            "status": "complete_official_list" if inferred is not None else "canonical_list_count",
            "basis": "complete_official_list" if inferred is not None else "connector_canonical_count",
            "complete": True,
            "fetched_count": fetched_count,
            "lower_bound": None,
        }
    return {
        "source_type": source.source_type,
        "count": None,
        "status": "unavailable",
        "basis": "unavailable",
        "complete": False,
        "fetched_count": fetched_count,
        "lower_bound": None,
    }


async def crawl_company(session: Session, company: Company) -> CrawlRun:
    run = CrawlRun(company_id=company.id, connector_type=company.connector_type, status="running")
    session.add(run); session.flush()
    try:
        sources = list(session.scalars(select(CompanySource).where(CompanySource.company_id == company.id, CompanySource.is_active.is_(True)).order_by(CompanySource.priority, CompanySource.created_at)))
        if not sources:
            sources = [CompanySource(company_id=company.id, source_type=company.connector_type,
                                     source_url=company.source_url or company.career_url,
                                     connector_config=company.connector_config, priority=1)]
        # The catalog stores a company's careers page for provenance and
        # discovery. Once a company has an explicit ATS/public-job source,
        # that generic page is neither a complete listing nor a useful crawl
        # dependency, and may be protected or slow.
        has_explicit_source = any(source.source_type != "official" for source in sources)
        if has_explicit_source:
            sources = [
                source for source in sources
                if not (source.source_type == "official" and source.connector_config.get("auto_discover"))
            ]
        listing_raw: list[tuple[RawJob, str]] = []
        enrichment_raw: list[tuple[RawJob, str]] = []
        source_errors: list[str] = []
        workday_cooldown_errors: list[str] = []
        completeness_errors: list[str] = []
        source_observations: list[dict[str, Any]] = []
        marked_completeness = [
            source for source in sources
            if bool((source.connector_config or {}).get("completeness_source"))
        ]
        completeness_sources = _select_completeness_sources(sources)
        completeness_ids = {source.id for source in completeness_sources}
        enrichment_source_ids = {
            source.id for source in sources
            if _is_enrichment_only_source(source, marked_completeness)
        }
        for source in sources:
            try:
                source_jobs = await get_connector(source.source_type).fetch(source.source_url, source.connector_config)
                observation = _source_count_observation(source, source_jobs)
                observation["completeness"] = source.id in completeness_ids
                source_observations.append(observation)
                bucket = enrichment_raw if source.id in enrichment_source_ids else listing_raw
                bucket.extend((raw, source.source_type) for raw in source_jobs)
                source.last_crawled_at = datetime.now(timezone.utc)
                source.last_error = None
            except Exception as exc:
                error = f"{source.source_type}: {type(exc).__name__}: {exc}"
                source.last_error = error[:4000]
                source_errors.append(error)
                if isinstance(exc, WorkdayCooldown):
                    workday_cooldown_errors.append(error)
                if source.id in completeness_ids:
                    completeness_errors.append(error)
        # Some ATS pagination endpoints repeat records across page boundaries.
        # Deduplicate the current payload before querying/inserting because the
        # session intentionally batches writes until the successful crawl ends.
        unique_jobs: dict[str, tuple[RawJob, str]] = {}
        for raw, source_type in listing_raw:
            unique_jobs.setdefault(raw.external_job_id or raw.url, (raw, source_type))
        unique_enrichment: dict[str, tuple[RawJob, str]] = {}
        for raw, source_type in enrichment_raw:
            unique_enrichment.setdefault(raw.external_job_id or raw.url, (raw, source_type))
        if sources and not unique_jobs:
            if workday_cooldown_errors and len(workday_cooldown_errors) == len(source_errors):
                # Transient per-pod Workday 429 cooldown deferral: preserve open roles
                # and record `deferred` instead of `failed` so watchdog retries promptly
                # once cooldown expires without triggering false outage alerts.
                run.status = "deferred"
                run.error = "; ".join(workday_cooldown_errors)[:4000]
                run.completed_at = datetime.now(timezone.utc)
                session.commit()
                return run
            detail = "; ".join(source_errors)
            message = "All listing sources returned zero jobs; preserving existing open roles"
            raise RuntimeError(f"{message}. {detail}" if detail else message)
        run.discovered_count = len(unique_jobs)
        partial_count = 0
        complete_count = 0
        missing_description_count = 0
        rejected_count = 0
        rejected_reasons: dict[str, int] = {}
        closed_from_source = 0
        now = datetime.now(timezone.utc)
        seen_ids: set[str] = set()
        valid_completeness_keys: set[str] = set()
        completeness_source_types = {item.source_type for item in completeness_sources}
        listing_jobs: list[tuple[Job, str]] = []
        for raw, source_type in unique_jobs.values():
            listing_state, listing_reason = _listing_state(raw)
            if listing_state == "invalid":
                rejected_count += 1
                reason_key = listing_reason or "invalid listing"
                rejected_reasons[reason_key] = rejected_reasons.get(reason_key, 0) + 1
                continue
            if not completeness_source_types or source_type in completeness_source_types:
                valid_completeness_keys.add(str(raw.external_job_id or raw.url))
            if listing_state == "closed":
                # A connector that explicitly reports closure must close the
                # existing requisition immediately instead of re-opening it.
                existing = None
                source_url = _limit_text(raw.url, 2048)
                if source_url:
                    existing = session.scalar(select(Job).where(Job.url_hash == _hash(source_url)))
                if not existing and raw.external_job_id:
                    existing = session.scalar(select(Job).where(
                        Job.company_id == company.id,
                        Job.external_job_id == _limit_text(raw.external_job_id, 255),
                    ))
                if existing and existing.status == JobStatus.OPEN:
                    previous_feed_signature = (existing.raw_payload or {}).get("feed_content_signature")
                    existing.status = JobStatus.CLOSED
                    existing.closed_at = now
                    existing.updated_at = now
                    closed_payload = dict(existing.raw_payload or {})
                    closed_payload["closed_reason"] = listing_reason or "source marked the listing closed"
                    closed_payload["closed_checked_at"] = now.isoformat()
                    existing.raw_payload = closed_payload
                    record_job_lifecycle(
                        session,
                        existing,
                        "closed",
                        now,
                        reason=closed_payload["closed_reason"],
                        source_type=source_type,
                    )
                    refresh_feed_revision(existing, previous_feed_signature, now)
                    closed_from_source += 1
                continue
            job, created = upsert_job(session, company, raw, source_type)
            if job is None:
                continue
            seen_ids.add(str(job.id))
            run.created_count += int(created); run.updated_count += int(not created)
            listing_jobs.append((job, source_type))
        for raw, source_type in unique_enrichment.values():
            listing_state, _listing_reason = _listing_state(raw)
            if listing_state in {"invalid", "closed"}:
                continue
            job, _created = upsert_job(
                session, company, raw, source_type, create_if_missing=False, reopen=False,
            )
            if job is None or job.status != JobStatus.OPEN:
                continue
        for job, source_type in listing_jobs:
            # Count the effective row after merge. A sitemap/RSS listing may
            # omit a body while an earlier official detail fetch is retained.
            missing = quality_missing_fields(job)
            if "description" in missing:
                missing_description_count += 1
            # A sitemap is an authoritative URL/listing source, but it may
            # intentionally omit detail bodies when the employer protects
            # individual pages. Do not report that expected limitation as a
            # crawl failure; missing location/department remains partial.
            quality_missing = [
                field for field in missing
                if not (source_type == "sitemap" and field == "description")
            ]
            if quality_missing:
                partial_count += 1
            else:
                complete_count += 1
        run.complete_count = complete_count
        run.partial_count = partial_count
        expected_values: list[int] = []
        boundary_warnings: list[str] = []
        source_metadata: dict[str, dict[str, Any]] = {}
        completeness_jobs = [
            (raw, source_type) for raw, source_type in unique_jobs.values()
            if source_type in {source.source_type for source in completeness_sources}
        ]
        metadata_rows = completeness_jobs or list(unique_jobs.values())
        for raw, source_type in metadata_rows:
            payload = raw.payload or {}
            if not any(key in payload for key in (
                "source_reported_count", "source_expected_count", "source_complete",
                "source_invalid_count", "source_duplicate_count", "source_missing_count",
            )):
                continue
            meta = source_metadata.setdefault(source_type, {})
            for key in ("source_reported_count", "source_expected_count", "source_invalid_count",
                        "source_duplicate_count", "source_missing_count"):
                value = payload.get(key)
                if value is not None:
                    try:
                        meta[key] = max(int(meta.get(key, 0)), int(value))
                    except (TypeError, ValueError):
                        pass
            if payload.get("source_complete") is False:
                meta["source_complete"] = False
            elif "source_complete" in payload:
                meta.setdefault("source_complete", True)
        count_sources = completeness_sources or sources
        for source in count_sources:
            config = source.connector_config or {}
            value = config.get("expected_count", config.get("source_expected_count", config.get("total_count")))
            if value is None:
                observed = {
                    raw.payload.get("source_expected_count")
                    for raw, source_type in unique_jobs.values()
                    if source_type == source.source_type and raw.payload.get("source_expected_count") is not None
                }
                if len(observed) == 1:
                    value = observed.pop()
            if value is None:
                pass
            else:
                try:
                    expected_values.append(max(0, int(value)))
                except (TypeError, ValueError):
                    completeness_errors.append(f"{source.source_type}: invalid expected_count")
            if config.get("complete") is False or config.get("source_complete") is False:
                boundary_warnings.append(f"{source.source_type}: source marked incomplete; no roles were closed")
            meta = source_metadata.get(source.source_type, {})
            reported = meta.get("source_reported_count")
            canonical = meta.get("source_expected_count")
            if meta.get("source_complete") is False:
                detail = f"{source.source_type}: source reported {reported}, canonical {canonical or run.discovered_count}"
                if meta.get("source_invalid_count") or meta.get("source_duplicate_count"):
                    detail += (
                        f", invalid={meta.get('source_invalid_count', 0)}"
                        f", duplicate={meta.get('source_duplicate_count', 0)}"
                    )
                boundary_warnings.append(f"{detail}; source coverage not verified; no roles were closed")
        # With multiple sources, summing totals would over-count roles that
        # appear on more than one board.  A single canonical total is still
        # safe to expose when all configured sources agree (or only one source
        # reports a total); this is common when the generic ``official`` row
        # sits alongside its explicit ATS source.  Never persist connector
        # sentinels such as 9999/99999 as an official count.
        valid_expected_values = [value for value in expected_values if value not in (9999, 99999)]
        run.expected_count = (
            valid_expected_values[0]
            if valid_expected_values and len(set(valid_expected_values)) == 1
            else None
        )

        # Persist a separate official count for the directory API.  Prefer a
        # publisher-reported total (even when the page set is short), because
        # it is still the most precise official number available. If no source
        # publishes a total, the union of fully fetched official lists is an
        # exact count. Never use the local database count here.
        completeness_observations = [
            item for item in source_observations
            if item.get("completeness") or not any(obs.get("completeness") for obs in source_observations)
        ]
        count_observations = [item for item in completeness_observations if item.get("count") is not None]
        publisher_observations = [item for item in count_observations if item.get("basis") == "publisher_total"]
        if publisher_observations:
            selected = max(publisher_observations, key=lambda item: int(item["count"]))
            run.official_count = int(selected["count"])
            run.official_count_status = str(selected.get("status") or "publisher_reported")
            run.official_count_source = ",".join(sorted({str(item.get("source_type")) for item in publisher_observations}))[:128]
            run.official_count_observed_at = now
        elif count_observations and all(item.get("complete") for item in count_observations) and not completeness_errors:
            run.official_count = run.discovered_count
            run.official_count_status = "complete_official_list"
            run.official_count_source = ",".join(sorted({str(item.get("source_type")) for item in count_observations}))[:128]
            run.official_count_observed_at = now
        else:
            run.official_count = None
            run.official_count_status = "unavailable"
            run.official_count_observed_at = None
            run.official_count_source = ",".join(sorted({source.source_type for source in completeness_sources}))[:128] or None
            run.official_count_lower_bound = max(
                (int(item.get("lower_bound")) for item in completeness_observations if item.get("lower_bound") is not None),
                default=None,
            )
        coverage_warning = None
        # Lifecycle Guard #2 (Q3-1): invalid listings are excluded from the completeness denominator
        # so malformed rows never inflate discovered counts and trigger false closures.
        completeness_discovered = len(valid_completeness_keys)
        if run.expected_count is not None and completeness_discovered < run.expected_count:
            coverage_warning = (
                f"incomplete source coverage: discovered={completeness_discovered}, "
                f"expected={run.expected_count}"
            )
        if boundary_warnings:
            coverage_warning = "; ".join(boundary_warnings) if not coverage_warning else f"{coverage_warning}; {'; '.join(boundary_warnings)}"
        now = datetime.now(timezone.utc)
        # A failed or short completeness source must not close old roles that
        # it may have omitted. Enrichment-only source failures stay isolated.
        if not completeness_errors and not coverage_warning:
            completeness_types = {source.source_type for source in completeness_sources}
            open_jobs = session.scalars(select(Job).where(Job.company_id == company.id, Job.status == JobStatus.OPEN)).all()
            scoped_open = [job for job in open_jobs if not completeness_types or job.source_type in completeness_types]
            to_close = [job for job in scoped_open if str(job.id) not in seen_ids]
            # Lifecycle Guard #1 (Q3-1): short-snapshot drop guard (>50% sudden drop without publisher total confirmation)
            if len(scoped_open) >= 20 and len(to_close) > len(scoped_open) * 0.5 and run.expected_count is None:
                short_msg = (
                    f"short_snapshot_drop_guard: refusing to close {len(to_close)}/{len(scoped_open)} open roles "
                    f"without publisher expected_count"
                )
                coverage_warning = f"{coverage_warning}; {short_msg}" if coverage_warning else short_msg
                to_close = []
            for job in to_close:
                previous_feed_signature = (job.raw_payload or {}).get("feed_content_signature")
                job.status, job.closed_at, job.updated_at = JobStatus.CLOSED, now, now
                payload = dict(job.raw_payload or {})
                payload["closed_reason"] = "source_missing_on_complete_crawl"
                payload["closed_checked_at"] = now.isoformat()
                job.raw_payload = payload
                record_job_lifecycle(
                    session,
                    job,
                    "closed",
                    now,
                    reason="source_missing_on_complete_crawl",
                    source_type=job.source_type,
                )
                refresh_feed_revision(job, previous_feed_signature, now)
        company.last_crawled_at, run.completed_at = now, now
        if rejected_count:
            boundary_warnings.append(
                f"rejected_invalid={rejected_count}"
                + (f" ({rejected_reasons})" if rejected_reasons else "")
            )
        quality_warning = (
            f"partial data: {partial_count}/{len(unique_jobs)} records miss one or more quality fields; "
            f"missing_description={missing_description_count}"
            if partial_count else None
        )
        coverage_incomplete = bool(completeness_errors or coverage_warning)
        coverage_messages = [*completeness_errors, *([coverage_warning] if coverage_warning else [])]
        # Quality-field gaps must not keep a complete snapshot in ``partial``.
        # They remain visible via complete_count/partial_count and, when
        # coverage is already incomplete, as extra context on the error.
        if coverage_incomplete and quality_warning:
            coverage_messages.append(quality_warning)
        run.status = "partial" if coverage_incomplete else "success"
        run.error = "; ".join(coverage_messages)[:4000] or None
    except Exception as exc:
        run.status = "failed"
        run.error = f"{type(exc).__name__}: {exc}"[:4000]
        run.completed_at = datetime.now(timezone.utc)
    session.commit()
    return run



PARKED_BLOCKED_DETAIL_COMPANIES = {"Citadel"}
PARKED_BLOCKED_DETAIL_HOSTS = ("www.citadel.com",)


def _exclude_parked_blocked_details(statement, *, already_joined: bool):
    """Keep access-controlled Citadel HTML details out of scheduled repair.

    The career sitemap is public and remains the completeness source. Detail
    pages return HTTP 403 from this collector, so retrying them every hour
    cannot hydrate a body. An operator can pass include_parked_blocked_details
    to re-enable an explicit audit.
    """

    host_clauses = [
        ~func.lower(func.coalesce(Job.source_url, "")).like(f"%://{host}/%")
        for host in PARKED_BLOCKED_DETAIL_HOSTS
    ]
    statement = statement.where(*host_clauses)
    if already_joined:
        return statement.where(Company.name.notin_(tuple(PARKED_BLOCKED_DETAIL_COMPANIES)))
    return statement.join(Company, Company.id == Job.company_id).where(
        Company.name.notin_(tuple(PARKED_BLOCKED_DETAIL_COMPANIES))
    )


# Stage U6-2: prioritize D11 target-market countries (and NULL-country rows whose
# detail page may reveal a target-market location) ahead of non-target countries
# during scheduled detail hydration so repair budget is never starved by India /
# China / LatAm / Middle East queues.
REPAIR_TARGET_MARKET_COUNTRIES: tuple[str, ...] = (
    "United States", "Canada",
    "United Kingdom", "Ireland", "Germany", "France", "Netherlands",
    "Switzerland", "Austria", "Belgium", "Luxembourg",
    "Sweden", "Norway", "Denmark", "Finland", "Iceland",
    "Spain", "Portugal", "Italy", "Greece", "Malta", "Cyprus",
    "Poland", "Czechia", "Czech Republic", "Slovakia", "Hungary",
    "Romania", "Bulgaria", "Croatia", "Slovenia", "Serbia", "Ukraine",
    "Estonia", "Latvia", "Lithuania",
    "Australia", "New Zealand",
    "Japan", "South Korea", "Singapore", "Hong Kong", "Taiwan",
)

DETAIL_PAGE_SOURCES = {
    "amazon", "avature", "beesite", "eightfold", "goldman_sachs", "google", "microsoft", "mckinsey", "oracle_hcm",
    "rothschild_web", "sitemap", "smartrecruiters", "successfactors", "symphony_talent", "talentbrew", "talent_gateway", "meta", "apple", "phenom", "jibe",
    # Some RSS feeds (Jefferies, Two Sigma, and Evercore) carry canonical job
    # URLs in each entry. Those URLs can be hydrated like any other public
    # detail page; the feed URL itself is never treated as a detail page.
    "rss",
}


async def _fetch_missing_detail(job: Job, config: dict, semaphore: asyncio.Semaphore,
                                client: httpx.AsyncClient) -> tuple[str, dict] | None:
    async with semaphore:
        detail_source_type = str(config.get("_detail_source_type") or job.source_type)
        checked_at = datetime.now(timezone.utc).isoformat()
        try:
            raw = RawJob(job.external_job_id, job.title, job.source_url, job.location, job.department,
                         job.description, dict(job.raw_payload or {}))
            if detail_source_type == "workday":
                detailed = await WorkdayConnector.fetch_detail(client, raw, config)
                description = detailed.description
                payload = dict(detailed.payload or {})
            elif detail_source_type == "apple":
                detailed = await AppleCareersConnector.fetch_detail(client, raw, config)
                description = detailed.description
                payload = dict(detailed.payload or {})
            elif detail_source_type == "microsoft":
                detailed = await MicrosoftCareersConnector.fetch_detail(client, raw, config)
                description = detailed.description
                payload = dict(detailed.payload or {})
            elif detail_source_type == "beesite":
                detailed = await BeesiteConnector.fetch_detail(client, raw, config)
                description = detailed.description
                payload = dict(detailed.payload or {})
            elif detail_source_type == "oracle_hcm":
                detailed = await OracleHCMConnector.fetch_detail(client, raw, config)
                description = detailed.description
                payload = dict(detailed.payload or {})
            elif detail_source_type == "eightfold":
                detailed = await EightfoldConnector.fetch_detail(client, raw, config)
                description = detailed.description
                payload = dict(detailed.payload or {})
            elif detail_source_type == "shopify":
                detailed = await ShopifyCareersConnector.fetch_detail(client, raw, config)
                description = detailed.description
                payload = dict(detailed.payload or {})
            elif detail_source_type == "smartrecruiters":
                detailed = await SmartRecruitersConnector.fetch_detail(client, raw, config)
                description = detailed.description
                payload = dict(detailed.payload or {})
            elif detail_source_type == "successfactors":
                detailed = await SuccessFactorsConnector.fetch_detail(client, raw, config)
                description = detailed.description
                payload = dict(detailed.payload or {})
            elif detail_source_type in DETAIL_PAGE_SOURCES:
                detail_headers = None
                if detail_source_type == "apple":
                    detail_headers = {
                        "User-Agent": str(config.get("user_agent") or "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"),
                        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                        "Referer": "https://jobs.apple.com/en-us/search",
                    }
                description, detail_meta = await fetch_public_detail(
                    job.source_url, client=client, headers=detail_headers
                )
                payload = {**raw.payload, **detail_meta}
            else:
                return None
            # Carry structured values from connectors through the repair result
            # so the database row is hydrated consistently with the body.
            if detail_source_type in {"workday", "oracle_hcm", "shopify", "successfactors"}:
                if detailed.location:
                    payload["detail_location"] = detailed.location
                if detailed.department:
                    payload["detail_department"] = detailed.department
            # A 200 response can still be a closed-role page or a bot challenge.
            # Check the extracted text before calling it a valid detail fetch.
            body_text = str(description or "")
            detail_job = payload.get("detail_payload") if isinstance(payload, dict) else None
            matching_phenom = (
                detail_source_type == "phenom"
                and isinstance(detail_job, dict)
                and str(detail_job.get("jobSeqNo") or "").strip() == str(job.external_job_id or "").strip()
            )
            if _is_genuine_closed_page(body_text) and not matching_phenom:
                return "detail_unavailable", {
                    **payload,
                    "detail_status": "detail_unavailable",
                    "detail_status_reason": "official detail page says the role is closed",
                    **_availability_payload(
                        availability="closed",
                        link_health=LINK_HEALTH_CLOSED,
                        reason="official detail page says the role is closed",
                        checked_at=checked_at,
                    ),
                }
            if _BLOCKED_TEXT_RE.search(body_text):
                return "detail_unavailable", {
                    **payload,
                    "detail_status": "detail_unavailable",
                    "detail_status_reason": "official detail page returned a browser-verification challenge",
                    **_availability_payload(
                        availability="open_unverified",
                        link_health=LINK_HEALTH_BLOCKED,
                        reason="official detail page returned a browser-verification challenge",
                        checked_at=checked_at,
                    ),
                }
            if not description:
                return "detail_unavailable", {
                    **payload,
                    "detail_status": "detail_unavailable",
                    "detail_status_reason": payload.get(
                        "detail_status_reason", "Official detail page returned no usable description"
                    ),
                    **_availability_payload(
                        availability="open_unverified",
                        link_health=LINK_HEALTH_UNKNOWN,
                        reason=payload.get(
                            "detail_status_reason", "Official detail page returned no usable description"
                        ),
                        checked_at=checked_at,
                    ),
                }
            return description, {
                **payload,
                "detail_status": payload.get("detail_status", "fetched"),
                **_availability_payload(
                    availability="open",
                    link_health=LINK_HEALTH_VALID,
                    reason="official detail content fetched successfully",
                    checked_at=checked_at,
                ),
            }
        except WorkdayCooldown:
            return None
        except Exception as exc:
            # Oracle can return HTTP 200 with an empty `items` array when the
            # requisition has been withdrawn or is no longer publicly exposed.
            # This is a terminal availability result, not a transient request
            # failure.
            if (detail_source_type == "oracle_hcm" and isinstance(exc, ValueError)
                    and "Oracle HCM detail response did not contain a requisition" in str(exc)):
                return "detail_unavailable", {
                    **(job.raw_payload or {}),
                    "detail_status": "detail_unavailable",
                    "detail_status_reason": "Oracle HCM detail returned no requisition",
                    **_availability_payload(
                        availability="closed",
                        link_health=LINK_HEALTH_CLOSED,
                        reason="Oracle HCM detail returned no requisition",
                        checked_at=checked_at,
                    ),
                }
            health, reason, http_status = _classify_detail_exception(exc)
            if isinstance(exc, ValueError) and "no externalPath" in str(exc):
                health, reason = LINK_HEALTH_UNKNOWN, "listing record has no externalPath"
            availability = "closed" if health == LINK_HEALTH_CLOSED else "open_unverified"
            detail_status = "detail_unavailable" if health == LINK_HEALTH_CLOSED else "detail_error"
            if health == LINK_HEALTH_BLOCKED:
                detail_status = "detail_unavailable"
            return_value = "detail_unavailable" if health in {LINK_HEALTH_CLOSED, LINK_HEALTH_BLOCKED} else "detail_error"
            return return_value, {
                **(job.raw_payload or {}),
                "detail_status": detail_status,
                "detail_status_reason": reason,
                **_availability_payload(
                    availability=availability,
                    link_health=health,
                    reason=reason,
                    checked_at=checked_at,
                    http_status=http_status,
                ),
            }


def repair_job_details(session: Session, batch_size: int = 250, source_type: str | None = None,
                       company_name: str | None = None,
                       include_structured_missing: bool = False,
                       include_unverified_detail: bool = False,
                       include_short_verified: bool = False,
                       include_closed: bool = False,
                       include_parked_blocked_details: bool = False) -> dict[str, int]:
    """Hydrate missing/short public descriptions without deleting existing data."""

    if (
        not include_parked_blocked_details
        and company_name in PARKED_BLOCKED_DETAIL_COMPANIES
    ):
        return {"selected": 0, "fetched": 0, "unavailable": 0, "errors": 0, "parked_excluded": 1}

    workday_paused = workday_is_paused()
    if workday_paused and source_type == "workday":
        return {"selected": 0, "fetched": 0, "unavailable": 0, "errors": 0}
    source_types = tuple(DETAIL_PAGE_SOURCES) if workday_paused else (*DETAIL_PAGE_SOURCES, "workday")
    detail_status = Job.raw_payload["detail_status"].as_string()
    link_health = Job.raw_payload["link_health"].as_string()
    detail_retry_after = Job.raw_payload["detail_retry_after"].as_string()
    details_checked_at = Job.raw_payload["details_checked_at"].as_string()
    error_cooldown_cutoff = (datetime.now(timezone.utc) - timedelta(hours=6)).isoformat()
    retryable_error = and_(
        detail_status == "detail_error",
        or_(details_checked_at.is_(None), details_checked_at <= error_cooldown_cutoff),
    )
    retryable_unverified = and_(
        detail_status == "detail_unavailable",
        link_health.in_((LINK_HEALTH_BLOCKED, LINK_HEALTH_TIMEOUT, LINK_HEALTH_UNKNOWN)),
        or_(detail_retry_after.is_(None), detail_retry_after <= datetime.now(timezone.utc).isoformat()),
    )
    short_body_gap = or_(Job.description.is_(None), func.length(Job.description) < 300)
    # Once an official detail request succeeded, a short body is evidence that
    # the publisher exposed only that amount of text. Never-fetched jobs get
    # priority over detail_error retries, and detail_error respects a 6h
    # cooldown so failing rows cannot starve healthy tenants.
    quality_gap = and_(
        short_body_gap,
        or_(
            detail_status.is_(None),
            retryable_error,
            and_(
                detail_status != "detail_error",
                ~detail_status.in_(tuple(VERIFIED_DETAIL_STATUSES)),
            ),
        ),
    )
    if include_structured_missing:
        # Some official ATS details expose a full body but omit structured
        # fields from the listing. Opt into those records for targeted audits;
        # the scheduled repair keeps the cheaper short-body-only behavior.
        # Do not repeatedly re-fetch a verified detail page that explicitly
        # omitted a location/department. Such a row is an official
        # "not-published" result, not an unresolved transport failure.
        structured_gap = and_(
            or_(Job.location.is_(None), Job.department.is_(None)),
            or_(detail_status.is_(None), ~detail_status.in_(tuple(VERIFIED_DETAIL_STATUSES))),
        )
        quality_gap = or_(quality_gap, structured_gap)
    if include_unverified_detail:
        # A listing can contain a long teaser while still lacking proof that
        # the official detail endpoint was read. Include those rows in an
        # explicit audit pass, but keep ``detail_unavailable`` out so a known
        # access-control response is not hammered on every run.
        unverified_gap = or_(
            detail_status.is_(None),
            ~detail_status.in_(tuple(VERIFIED_DETAIL_STATUSES | {"detail_unavailable"})),
            retryable_unverified,
        )
        quality_gap = or_(quality_gap, unverified_gap)
    if include_short_verified:
        # A bounded, operator-triggered audit may re-read a verified listing
        # whose body is shorter than the feature-store threshold. Scheduled
        # repairs keep the default no-hammer behavior above.
        quality_gap = short_body_gap
    # Retry anti-bot, timeout and other inconclusive outcomes after their
    # cooldown even when the listing already has a long teaser/body.
    quality_gap = or_(quality_gap, retryable_unverified)
    status_filter = Job.status.in_((JobStatus.OPEN, JobStatus.CLOSED)) if include_closed else Job.status == JobStatus.OPEN
    statement = select(Job).where(
        status_filter,
        quality_gap,
        Job.source_type == source_type if source_type else Job.source_type.in_(source_types),
        or_(Job.raw_payload["detail_status"].as_string().is_(None),
            Job.raw_payload["detail_status"].as_string() != "detail_unavailable",
            retryable_unverified),
    )
    if company_name:
        statement = statement.join(Company).where(Company.name == company_name)
    if not include_parked_blocked_details:
        statement = _exclude_parked_blocked_details(
            statement, already_joined=bool(company_name)
        )
    # Never-fetched rows (priority 0) always go before error retries (priority 1).
    # Prioritize target-market countries (and NULL-country rows whose detail page
    # may reveal a target-market location) before non-target queues, prefer
    # non-Workday enterprise sources first so Workday pod cooldowns never starve
    # SuccessFactors / Phenom / TalentBrew / Avature / Oracle HCM, and round-robin
    # across companies (row_number per company) so no single giant tenant can
    # monopolize a repair batch.
    priority = case((detail_status == "detail_error", 1), else_=0)
    source_prio = case((Job.source_type == "workday", 1), else_=0)
    market_prio = case(
        (or_(Job.country.is_(None), Job.country.in_(REPAIR_TARGET_MARKET_COUNTRIES)), 0),
        else_=1,
    )
    if company_name:
        candidates = session.scalars(
            statement.order_by(market_prio, priority, Job.last_seen_at.desc()).limit(max(1, batch_size))
        ).all()
    else:
        ranked = (
            statement.with_only_columns(
                Job.id.label("job_id"),
                market_prio.label("mkt_prio"),
                priority.label("prio"),
                source_prio.label("src_prio"),
                func.row_number().over(
                    partition_by=Job.company_id,
                    order_by=(market_prio.asc(), priority.asc(), Job.last_seen_at.desc()),
                ).label("co_rn"),
                Job.last_seen_at.label("last_seen_at"),
            )
            .subquery()
        )
        candidate_ids = session.scalars(
            select(ranked.c.job_id)
            .order_by(
                ranked.c.mkt_prio.asc(),
                ranked.c.prio.asc(),
                ranked.c.src_prio.asc(),
                ranked.c.co_rn.asc(),
                ranked.c.last_seen_at.desc(),
            )
            .limit(max(1, batch_size))
        ).all()
        candidates = (
            session.scalars(select(Job).where(Job.id.in_(candidate_ids))).all()
            if candidate_ids
            else []
        )
    if not candidates:
        return {"selected": 0, "fetched": 0, "unavailable": 0, "errors": 0}
    source_rows = session.scalars(
        select(CompanySource).where(CompanySource.is_active.is_(True))
    ).all()
    source_configs: dict[tuple[object, str], dict] = {}
    source_configs_by_company: dict[object, list[tuple[str, dict]]] = {}
    for source in source_rows:
        config = source.connector_config or {}
        source_configs.setdefault((source.company_id, source.source_type), config)
        source_configs_by_company.setdefault(source.company_id, []).append((source.source_type, config))

    def detail_config(job: Job) -> dict:
        config = dict(source_configs.get((job.company_id, job.source_type), {}))
        # A feed may contain canonical links from a different official ATS.
        # Jefferies' RSS feed is one such mixed source: Oracle links should use
        # the company's Oracle configuration instead of the RSS page parser.
        hostname = (urlparse(job.source_url).hostname or "").lower()
        if job.source_type == "rss" and "oraclecloud.com" in hostname:
            oracle_config = next(
                (candidate for source_type, candidate in source_configs_by_company.get(job.company_id, [])
                 if source_type == "oracle_hcm"),
                None,
            )
            if oracle_config:
                return {**oracle_config, "_detail_source_type": "oracle_hcm"}
        return config

    async def fetch_all() -> list[tuple[Job, tuple[str, dict] | None]]:
        # Bound concurrency globally AND per hostname so multi-company batches
        # hydrate quickly without sending >2 parallel requests to any one host.
        global_sem = asyncio.Semaphore(2 if company_name else 16)
        host_sems: dict[str, asyncio.Semaphore] = {}

        def _host_sem(url: str) -> asyncio.Semaphore:
            host = (urlparse(url).hostname or "").lower()
            if host not in host_sems:
                cap = 1 if (company_name in {"Barclays", "Citigroup"} or "myworkdayjobs.com" in host) else 2
                host_sems[host] = asyncio.Semaphore(cap)
            return host_sems[host]

        async def _bounded_fetch(job: Job) -> tuple[str, dict] | None:
            async with _host_sem(job.source_url):
                return await _fetch_missing_detail(
                    job,
                    {**detail_config(job), "detail_retry_client_errors": True},
                    global_sem,
                    client,
                )

        async with httpx.AsyncClient(
            headers={"User-Agent": get_settings().crawler_user_agent}, timeout=35, follow_redirects=True
        ) as client:
            results = await asyncio.gather(*(_bounded_fetch(job) for job in candidates))
        return list(zip(candidates, results, strict=True))

    hydrated = asyncio.run(fetch_all())
    fetched = unavailable = errors = closed = blocked = timeouts = unknown = 0
    now = datetime.now(timezone.utc)
    for job, result in hydrated:
        if result is None:
            continue
        previous_feed_signature = (job.raw_payload or {}).get("feed_content_signature")
        value, payload = result
        job.raw_payload = payload
        availability = payload.get("availability_status")
        link_health = payload.get("link_health")
        if availability == "closed" or link_health == LINK_HEALTH_CLOSED:
            closed += 1
            unavailable += 1
            if job.status != JobStatus.CLOSED:
                job.status = JobStatus.CLOSED
                job.closed_at = now
                job.updated_at = now
                closed_payload = dict(job.raw_payload or {})
                closed_payload["closed_reason"] = closed_payload.get(
                    "detail_status_reason", "official detail confirmed the role is closed"
                )
                closed_payload["closed_checked_at"] = now.isoformat()
                job.raw_payload = closed_payload
                record_job_lifecycle(
                    session,
                    job,
                    "closed",
                    now,
                    reason=closed_payload["closed_reason"],
                    source_type=job.source_type,
                )
            missing = quality_missing_fields(job)
            job.raw_payload = {
                **(job.raw_payload or {}),
                "data_completeness": "partial",
                "missing_fields": missing,
                "quality_checked_at": now.isoformat(),
                "details_checked_at": now.isoformat(),
            }
            refresh_feed_revision(job, previous_feed_signature, now)
            continue
        if link_health == LINK_HEALTH_BLOCKED:
            blocked += 1
        elif link_health == LINK_HEALTH_TIMEOUT:
            timeouts += 1
        elif link_health == LINK_HEALTH_UNKNOWN:
            unknown += 1
        if value == "detail_error":
            errors += 1
            missing = quality_missing_fields(job)
            job.raw_payload = {**(job.raw_payload or {}), "data_completeness": "partial",
                               "missing_fields": missing, "quality_checked_at": now.isoformat(),
                               "details_checked_at": now.isoformat()}
            refresh_feed_revision(job, previous_feed_signature, now)
            continue
        if value == "detail_unavailable":
            unavailable += 1
            missing = quality_missing_fields(job)
            job.raw_payload = {**(job.raw_payload or {}), "data_completeness": "partial",
                               "missing_fields": missing, "quality_checked_at": now.isoformat(),
                               "details_checked_at": now.isoformat()}
            refresh_feed_revision(job, previous_feed_signature, now)
            continue
        detail_location = payload.get("detail_location")
        if _should_replace_location_with_detail(job.location, detail_location):
            job.location = _limit_text(str(detail_location), 500)
            job.country = infer_country(job.location)
            job.city, job.city_source = infer_city(job.location)
        detail_department = payload.get("detail_department")
        if detail_department and not job.department:
            job.department = _limit_text(str(detail_department), 255)
        job.raw_payload, extracted = _merge_structured_fields(
            job.title,
            value if value not in {"detail_error", "detail_unavailable"} else job.description,
            dict(job.raw_payload or {}),
            replace_longer=True,
            location=job.location,
            country=job.country,
        )
        if not job.required_skills and extracted.get("required_skills"):
            job.required_skills = extracted["required_skills"]
        if not job.preferred_skills and extracted.get("preferred_skills"):
            job.preferred_skills = extracted["preferred_skills"]
        if len(value.strip()) > len((job.description or "").strip()):
            job.description = value
            job.enriched_at = None
            job.enrichment_provider = None
            job.enrichment_error = None
            job.required_skills, job.preferred_skills = [], []
            fetched += 1
        missing = quality_missing_fields(job)
        job.raw_payload = {**(job.raw_payload or {}), "data_completeness": "complete" if not missing else "partial",
                           "missing_fields": missing, "quality_checked_at": now.isoformat(),
                           "details_checked_at": now.isoformat()}
        refresh_feed_revision(job, previous_feed_signature, now)
    session.commit()
    return {
        "selected": len(candidates),
        "fetched": fetched,
        "unavailable": unavailable,
        "closed": closed,
        "blocked": blocked,
        "timeouts": timeouts,
        "unknown": unknown,
        "errors": errors,
    }


def enrich_job(job: Job) -> None:
    """Populate structured and enrichment fields while preserving evidence sources."""
    previous_feed_signature = (job.raw_payload or {}).get("feed_content_signature")
    job.raw_payload, structured = _merge_structured_fields(
        job.title, job.description, dict(job.raw_payload or {}), replace_longer=True,
        location=job.location, country=job.country,
    )
    payload = dict(job.raw_payload or {})
    field_sources = dict(payload.get("enrichment_field_sources") or {})
    explicit_values = _explicit_enrichment(payload)
    for key, value in explicit_values.items():
        if getattr(job, key, None) in (None, "", []):
            setattr(job, key, value)
        field_sources.setdefault(key, "official_payload")

    # Apply deterministic title/body rules before the optional LLM. This gives
    # every role a reproducible baseline and makes any later LLM value clearly
    # distinguishable from an ATS-published value.
    rule_values = _rule_enrichment(job.title, job.description)
    for key, value in rule_values.items():
        if getattr(job, key, None) in (None, "", []):
            setattr(job, key, value)
            field_sources[key] = "text_rule" if key == "visa_sponsorship" else "title_rule"

    if not job.required_skills and structured.get("required_skills"):
        job.required_skills = structured["required_skills"]
    if not job.preferred_skills and structured.get("preferred_skills"):
        job.preferred_skills = structured["preferred_skills"]
    payload["enrichment_extraction_version"] = ENRICHMENT_EXTRACTION_VERSION
    payload["enrichment_field_sources"] = field_sources
    payload["enrichment_metadata_source"] = (
        "official_payload" if explicit_values else ("title_rules" if rule_values else "llm_or_unknown")
    )
    job.raw_payload = payload
    if not job.industry and job.company and job.company.industry:
        job.industry = job.company.industry
    if not job.industry:
        if job.job_function in {"Investment Banking", "Private Equity", "Asset Management", "Portfolio Management", "Trading", "Research", "Quantitative Research"}:
            job.industry = "Investment Management"
        elif job.job_function in {"Technology", "Software Engineering", "Data & Analytics"}:
            job.industry = "Technology"
    try:
        extracted = extract_with_llm(job.title, job.location, job.description)
        for key, value in extracted.model_dump().items():
            if value not in (None, [], "") and getattr(job, key, None) in (None, "", []):
                setattr(job, key, value)
                field_sources[key] = "llm"
        payload["enrichment_field_sources"] = field_sources
        payload["enrichment_metadata_source"] = "official_payload+rules+llm"
        job.raw_payload = payload
        job.enrichment_provider, job.enrichment_error = "openai", None
        job.enriched_at = datetime.now(timezone.utc)
        refresh_feed_revision(job, previous_feed_signature, job.enriched_at)
        return
    except Exception as exc:
        job.enrichment_provider, job.enrichment_error = "rules", str(exc)[:500]
    payload["enrichment_field_sources"] = field_sources
    job.raw_payload = payload
    job.enriched_at = datetime.now(timezone.utc)
    refresh_feed_revision(job, previous_feed_signature, job.enriched_at)


def backfill_structured_fields(session: Session, batch_size: int = 1000,
                               company_name: str | None = None,
                               include_closed: bool = False) -> dict[str, int]:
    """Populate deterministic feature fields and auditable metadata.

    Open roles are the default operational scope; the one-time historical
    export can opt into closed roles so the downstream archive has the same
    feature contract.
    """

    version = STRUCTURED_EXTRACTION_VERSION
    department_version = DEPARTMENT_EXTRACTION_VERSION
    processed = changed = 0
    while True:
        structured_version = Job.raw_payload["structured_extraction_version"].as_string()
        department_extracted_version = Job.raw_payload["department_extraction_version"].as_string()
        status_clause = True if include_closed else Job.status == JobStatus.OPEN
        statement = select(Job).where(
            status_clause,
            or_(structured_version.is_(None), structured_version != version,
                department_extracted_version.is_(None), department_extracted_version != department_version),
        ).order_by(Job.last_seen_at.desc()).limit(max(1, batch_size))
        if company_name:
            statement = statement.join(Company).where(Company.name == company_name)
        jobs = session.scalars(statement).all()
        if not jobs:
            break
        for job in jobs:
            before = dict(job.raw_payload or {})
            previous_feed_signature = before.get("feed_content_signature")
            before_department = job.department
            description_before = job.description
            payload_description = _official_description(before)
            if payload_description and len(payload_description.strip()) > len((job.description or "").strip()):
                job.description = payload_description
            payload, extracted = _merge_structured_fields(
                job.title, job.description, dict(before), replace_longer=False,
                location=job.location, country=job.country,
            )
            if job.description != description_before:
                payload["description_source"] = "official_payload"
                payload["description_status"] = "official_payload_body"
                job.enriched_at = None
            if not job.department:
                resolved_department, status, source = resolve_department(
                    job.title, job.description, payload
                )
                if resolved_department:
                    job.department = _limit_text(resolved_department, 255)
            else:
                existing_status = payload.get("department_status")
                existing_source = payload.get("department_source")
                if existing_status in {"published", "inferred"}:
                    status = existing_status
                    source = existing_source or "existing_record"
                else:
                    resolved_department, resolved_status, resolved_source = resolve_department(
                        job.title, job.description, payload
                    )
                    if _department_matches(job.department, resolved_department):
                        status, source = resolved_status, resolved_source
                    else:
                        status = existing_status or "legacy_unknown"
                        source = existing_source or "existing_record"
            if status == "published_or_explicit":
                status = "published"
                source = "official_payload"
            payload["department_status"] = status
            payload["department_source"] = source
            payload["department_extraction_version"] = department_version
            missing_fields = quality_missing_fields(job)
            payload["data_completeness"] = "complete" if not missing_fields else "partial"
            payload["missing_fields"] = missing_fields
            payload["quality_checked_at"] = datetime.now(timezone.utc).isoformat()
            job.raw_payload = payload
            if not job.required_skills and extracted.get("required_skills"):
                job.required_skills = extracted["required_skills"]
            elif extracted.get("required_skills"):
                job.required_skills = list(dict.fromkeys(
                    list(job.required_skills or []) + list(extracted["required_skills"])
                ))
            if not job.preferred_skills and extracted.get("preferred_skills"):
                job.preferred_skills = extracted["preferred_skills"]
            elif extracted.get("preferred_skills"):
                job.preferred_skills = list(dict.fromkeys(
                    list(job.preferred_skills or []) + list(extracted["preferred_skills"])
                ))
            refresh_feed_revision(job, previous_feed_signature, datetime.now(timezone.utc))
            processed += 1
            changed += int(
                payload != before
                or job.department != before_department
                or job.description != description_before
            )
        session.commit()
    return {"processed": processed, "changed": changed}


def promote_listing_teasers(session: Session, batch_size: int = 500) -> dict[str, int]:
    """Use an explicit official listing teaser when the detail endpoint is unavailable.

    A teaser is never presented as a detail body: its provenance and limited
    completeness remain visible in the payload, and the normal 300-character
    quality gate still applies.
    """

    detail_status = Job.raw_payload["detail_status"].as_string()
    candidates = session.scalars(
        select(Job).where(
            Job.status == JobStatus.OPEN,
            or_(Job.description.is_(None), func.length(Job.description) < 300),
            detail_status == "detail_unavailable",
        ).order_by(Job.last_seen_at.desc()).limit(max(1, batch_size))
    ).all()
    updated = 0
    now = datetime.now(timezone.utc)
    for job in candidates:
        payload = dict(job.raw_payload or {})
        previous_feed_signature = payload.get("feed_content_signature")
        teaser = _payload_text(
            payload,
            "ShortDescriptionStr", "shortDescription", "listingDescription",
            "descriptionTeaser", "teaser", "summary", limit=12000,
        )
        if not teaser or len(teaser.strip()) <= len((job.description or "").strip()):
            continue
        job.description = teaser
        payload["description_source"] = "official_listing_teaser"
        payload["description_status"] = "listing_teaser_only"
        payload["description_checked_at"] = now.isoformat()
        payload, extracted = _merge_structured_fields(
            job.title, job.description, payload, replace_longer=True,
            location=job.location, country=job.country,
        )
        if not job.required_skills and extracted.get("required_skills"):
            job.required_skills = extracted["required_skills"]
        if not job.preferred_skills and extracted.get("preferred_skills"):
            job.preferred_skills = extracted["preferred_skills"]
        missing = quality_missing_fields(job)
        payload["data_completeness"] = "complete" if not missing else "partial"
        payload["missing_fields"] = missing
        payload["quality_checked_at"] = now.isoformat()
        job.raw_payload = payload
        refresh_feed_revision(job, previous_feed_signature, now)
        updated += 1
    session.commit()
    return {"selected": len(candidates), "updated": updated}


def sync_job(session: Session, job: Job) -> SyncEvent:
    settings = get_settings()
    event = session.scalar(select(SyncEvent).where(SyncEvent.job_id == job.id, SyncEvent.target == "table"))
    if event and event.status == "success" and event.last_synced_at and job.updated_at and event.last_synced_at >= job.updated_at:
        return event
    event = event or SyncEvent(job_id=job.id, target="table", status="skipped")
    if not settings.table_sync_enabled:
        session.add(event); return event
    if settings.table_sync_provider == "nocodb":
        if not all([settings.table_sync_token, settings.table_sync_base_id, settings.table_sync_table_id]):
            event.status, event.error = "failed", "NocoDB sync requires TABLE_SYNC_TOKEN, TABLE_SYNC_BASE_ID and TABLE_SYNC_TABLE_ID"
            session.add(event); return event
        endpoint = settings.table_sync_url or f"https://kekeio04.online/api/v1/db/data/noco/{settings.table_sync_base_id}/{settings.table_sync_table_id}"
        try:
            field_map = json.loads(settings.table_sync_field_map)
            values = {}
            for target, source in field_map.items():
                value = getattr(job, source, None)
                if isinstance(value, list):
                    value = ", ".join(str(item) for item in value)
                elif isinstance(value, (datetime, date)):
                    value = value.isoformat()
                elif isinstance(value, Enum):
                    value = value.value
                values[target] = value
            values.setdefault("Title", job.title)
            headers = {"xc-token": settings.table_sync_token, **({"xc-shared-base-id": settings.table_sync_shared_base_id} if settings.table_sync_shared_base_id else {})}
            if event.remote_id:
                response = httpx.patch(f"{endpoint.rstrip('/')}/{event.remote_id}", json=values, headers=headers, timeout=20)
            else:
                response = httpx.post(endpoint, json=values, headers=headers, timeout=20)
            response.raise_for_status(); event.status = "success"; event.remote_id = event.remote_id or str(response.json().get("Id") or response.json().get("id")); event.last_synced_at = datetime.now(timezone.utc)
        except Exception as exc:
            event.status, event.error = "failed", str(exc)[:4000]
        session.add(event); return event
    if not all([settings.table_sync_url, settings.table_sync_token, settings.table_sync_table_id]):
        event.status, event.error = "failed", "Table sync is enabled but not configured"
        session.add(event); return event
    payload = {"table_id": settings.table_sync_table_id, "record": {"job_id": str(job.id), "company_id": str(job.company_id),
        "title": job.title, "location": job.location, "country": job.country, "url": job.source_url, "status": job.status.value}}
    try:
        response = httpx.post(settings.table_sync_url, json=payload, headers={"Authorization": f"Bearer {settings.table_sync_token}"}, timeout=20)
        response.raise_for_status(); event.status = "success"; event.remote_id = response.json().get("id"); event.last_synced_at = datetime.now(timezone.utc)
    except Exception as exc:
        event.status, event.error = "failed", str(exc)[:4000]
    session.add(event); return event


def repair_workday_job_urls(session: Session) -> dict[str, int]:
    """Repair links created before Workday career-site paths were preserved."""
    sources = session.scalars(select(CompanySource).where(CompanySource.source_type == "workday", CompanySource.is_active.is_(True))).all()
    source_by_company = {source.company_id: source.source_url for source in sources}
    updated = 0
    skipped = 0
    jobs = session.scalars(select(Job).where(Job.source_type == "workday")).all()
    for job in jobs:
        source_url = source_by_company.get(job.company_id)
        external_path = (job.raw_payload or {}).get("externalPath")
        if not source_url or not external_path:
            skipped += 1
            continue
        corrected_url = WorkdayConnector.public_job_url(source_url, external_path)
        if corrected_url == job.source_url:
            continue
        corrected_hash = _hash(corrected_url)
        conflicting = session.scalar(select(Job.id).where(Job.url_hash == corrected_hash, Job.id != job.id))
        if conflicting:
            skipped += 1
            continue
        job.source_url = corrected_url
        job.url_hash = corrected_hash
        updated += 1
    session.commit()
    return {"updated": updated, "skipped": skipped}
