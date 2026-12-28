import { jobHtmlToPlainText, isDisplayableJobDescription } from '@/lib/job-content';
import { detectPollutedDescription } from '@/lib/job-description-quality';
import { extractFieldsFromDescription } from '@/lib/job-text-extractor';
import { parseSponsorshipFromText } from '@/lib/job-sponsorship-parser';
import { NATIVE_STRUCTURER_VERSION, structureJobNative } from '@/lib/job-native-structurer';

/**
 * Official-ATS description enrichment.
 *
 * Why this exists: the collector feed stores list rows (title / company / URL)
 * and only some of them carry the posting body. Measured on 2026-12-08 against
 * production: 75,375 active jobs had `description` empty, and 60,902 of those
 * (81%) were Greenhouse postings. Greenhouse exposes the same body the
 * employer's careers page renders (`/v1/boards/{token}/jobs/{id}` →
 * `content`), so those rows can be completed from the official source instead
 * of being left as shells.
 *
 * Everything here is pure: URL parsing, payload decoding, quality gating and
 * evidence merging. The network and the database live in
 * `scripts/backfill-greenhouse-descriptions.ts`.
 */

export interface GreenhouseTarget {
  token: string;
  jobId: string;
}

/** Parsed, displayable body taken from an official Greenhouse payload. */
export interface GreenhouseDescription {
  text: string;
  title: string | null;
}

export const MIN_DESCRIPTION_LENGTH = 200;
/** Mirrors the feed's own cap so the two writers cannot disagree. */
export const MAX_DESCRIPTION_LENGTH = 50_000;

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Greenhouse identifiers, in the order we trust them.
 *
 * `external_job_id` is written by the collector as
 * `greenhouse:<board-token>:<job-id>`; the URL is the fallback for rows that
 * predate that convention. The embed URL form only carries the job id in
 * `token` and the board in `for`.
 */
export function parseGreenhouseTarget(input: {
  job_url?: string | null;
  external_job_id?: string | null;
  source_key?: string | null;
}): GreenhouseTarget | null {
  const external = text(input.external_job_id);
  const fromExternal = /^greenhouse:([a-z0-9][a-z0-9_-]{0,80}):(\d{3,})$/.exec(external);
  if (fromExternal) return { token: fromExternal[1], jobId: fromExternal[2] };

  const url = text(input.job_url);
  if (!url) return null;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  const sourceKey = text(input.source_key);
  const boardFromSourceKey = /^greenhouse:([a-z0-9][a-z0-9_-]{0,80})$/i.exec(sourceKey);
  if (boardFromSourceKey) {
    const ghJid = text(parsed.searchParams.get('gh_jid'));
    if (/^\d{3,}$/.test(ghJid)) {
      return { token: boardFromSourceKey[1], jobId: ghJid };
    }
  }

  if (!/(^|\.)greenhouse\.io$/i.test(parsed.hostname)) return null;

  // https://{boards,job-boards}.greenhouse.io/{token}/jobs/{id}
  const path = /\/([a-z0-9][a-z0-9_-]*)\/jobs\/(\d{3,})\/?$/i.exec(parsed.pathname);
  if (path) return { token: path[1], jobId: path[2] };

  // https://boards.greenhouse.io/embed/job_app?for={token}&token={id}
  if (/\/embed\/job_app\/?$/i.test(parsed.pathname)) {
    const board = text(parsed.searchParams.get('for'));
    const jobId = text(parsed.searchParams.get('token'));
    if (board && /^\d{3,}$/.test(jobId)) return { token: board, jobId };
  }

  return null;
}

export function greenhouseApiUrl(target: GreenhouseTarget): string {
  return `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(target.token)}/jobs/${target.jobId}`;
}

export function greenhouseJobUrl(target: GreenhouseTarget): string {
  return `https://job-boards.greenhouse.io/${target.token}/jobs/${target.jobId}`;
}

function shareOfQuestions(value: string): number {
  if (!value) return 0;
  const marks = value.split('?').length - 1;
  return marks / value.length;
}

/**
 * Decide whether a payload body is worth writing.
 *
 * The gates are deliberately conservative: a wrong description is worse than an
 * empty one (the detail page already renders an honest "官网未提供正文" state),
 * and every enriched row is re-parsed into structured sections downstream, so
 * junk here would become junk there too.
 */
export function extractGreenhouseDescription(payload: unknown): GreenhouseDescription | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  const raw = text(record.content);
  if (!raw) return null;

  // Greenhouse returns the body as escaped HTML (`&lt;p&gt;…`); the shared
  // helper decodes entities and rebuilds paragraph / bullet boundaries.
  const body = jobHtmlToPlainText(raw).slice(0, MAX_DESCRIPTION_LENGTH);
  if (body.length < MIN_DESCRIPTION_LENGTH) return null;
  if (!isDisplayableJobDescription(body)) return null;
  if (detectPollutedDescription(body).polluted) return null;
  // Corrupted sources (mostly non-Latin encodings upstream) come through as
  // runs of question marks; the structurer already quarantines those.
  if (shareOfQuestions(body) > 0.25) return null;

  const title = text(record.title);
  return { text: body, title: title || null };
}

/** True when the stored row has no body yet (null, empty or whitespace). */
export function needsDescription(value: unknown): boolean {
  return text(value) === '';
}

/** True when the stored row is empty or holds scraped shell/nav pollution. */
export function needsDescriptionRefresh(value: unknown): boolean {
  return needsDescription(value) || detectPollutedDescription(value).polluted;
}

export interface DescriptionEvidence {
  status: 'verified';
  source: 'official_payload';
  evidence_url: string;
  evidence_kind: 'official_payload';
  verified_at: string;
}

/**
 * Merge `description` provenance into an existing `field_evidence` object
 * without dropping the other fields' evidence. The official-detail backfill
 * writes the same shape (`jobs.field_evidence.fields.<name>`), so both writers
 * stay readable by `readFieldEvidence` / the admin coverage screen.
 */
export function mergeDescriptionEvidence(
  existing: unknown,
  evidenceUrl: string,
  verifiedAt: string,
): Record<string, unknown> {
  const base = existing && typeof existing === 'object' && !Array.isArray(existing)
    ? { ...(existing as Record<string, unknown>) }
    : {};
  const fields = base.fields && typeof base.fields === 'object' && !Array.isArray(base.fields)
    ? { ...(base.fields as Record<string, unknown>) }
    : {};
  const entry: DescriptionEvidence = {
    status: 'verified',
    source: 'official_payload',
    evidence_url: evidenceUrl,
    evidence_kind: 'official_payload',
    verified_at: verifiedAt,
  };
  fields.description = entry;
  return {
    ...base,
    version: typeof base.version === 'number' ? base.version : 1,
    source_type: 'official_ats',
    source_url: evidenceUrl,
    fields,
  };
}

export interface ExistingJobFieldsForPatch {
  title?: string | null;
  company?: string | null;
  region?: string | null;
  country_code?: string | null;
  salary_range?: string | null;
  experience_min_years?: number | null;
  experience_max_years?: number | null;
  experience_text?: string | null;
  workplace_type?: string | null;
  sponsorship?: string | null;
}

/**
 * The patch a completed description implies.
 *
 * Immediately runs the zero-AI native structuring engine (`native-v2`) so
 * enriched rows gain structured sections and facets on the spot without
 * waiting for an offline script. If the body yields no structured content
 * (e.g. a very short string), the three columns are nulled together.
 */
export function descriptionPatch(input: {
  text: string;
  existingEvidence: unknown;
  evidenceUrl: string;
  verifiedAt: string;
  existingRow?: ExistingJobFieldsForPatch;
}): Record<string, unknown> {
  const evidence = mergeDescriptionEvidence(input.existingEvidence, input.evidenceUrl, input.verifiedAt);
  const structured = structureJobNative({
    title: input.existingRow?.title,
    company: input.existingRow?.company,
    description: input.text,
  });
  const hasNativeContent = Boolean(
    structured && (structured.item_count > 0 || Object.keys(structured.facets).length > 0),
  );
  const patch: Record<string, unknown> = {
    description: input.text,
    field_evidence: evidence,
    requirements_structured: hasNativeContent ? (structured as unknown as Record<string, unknown>) : null,
    requirements_structured_at: hasNativeContent ? input.verifiedAt : null,
    requirements_parser_version: hasNativeContent ? NATIVE_STRUCTURER_VERSION : null,
    updated_at: input.verifiedAt,
  };

  if (input.existingRow) {
    const extracted = extractFieldsFromDescription(
      input.text,
      input.existingRow.title,
      input.existingRow.region,
      input.existingRow.country_code,
    );
    const fields = evidence.fields as Record<string, unknown>;
    const descEvidenceEntry = {
      status: 'verified',
      source: 'official_description',
      evidence_url: input.evidenceUrl,
      evidence_kind: 'official_detail_page',
      verified_at: input.verifiedAt,
    };

    if (!text(input.existingRow.salary_range) && extracted.salary) {
      const { rawText, parsed } = extracted.salary;
      patch.salary_range = rawText;
      patch.salary_source = 'official_description';
      patch.salary_min = parsed.min;
      patch.salary_max = parsed.max;
      patch.salary_currency = parsed.currency;
      patch.salary_period = parsed.period;
      patch.salary_annual_min = parsed.annualMin;
      patch.salary_annual_max = parsed.annualMax;
      patch.salary_period_guessed = parsed.periodGuessed;
      patch.salary_period_inferred = parsed.periodInferred;
      patch.salary_currency_inferred = Boolean(parsed.currencyInferred);
      fields.salary = descEvidenceEntry;
    }

    if (
      input.existingRow.experience_min_years == null
      && input.existingRow.experience_max_years == null
      && !text(input.existingRow.experience_text)
      && (extracted.experience.min != null || extracted.experience.max != null || extracted.experience.text)
    ) {
      patch.experience_min_years = extracted.experience.min;
      patch.experience_max_years = extracted.experience.max;
      patch.experience_text = extracted.experience.text?.slice(0, 500) || null;
      fields.experience = descEvidenceEntry;
    }

    if (!text(input.existingRow.workplace_type) && extracted.workplaceType) {
      patch.workplace_type = extracted.workplaceType;
      fields.workplace_type = descEvidenceEntry;
    }

    const currentSponsor = text(input.existingRow.sponsorship).toLowerCase();
    if (!currentSponsor || currentSponsor === 'unknown') {
      const parsedSponsor = parseSponsorshipFromText(input.text);
      if (parsedSponsor.state !== 'unknown') {
        patch.sponsorship = parsedSponsor.state;
        fields.sponsorship = {
          ...descEvidenceEntry,
          reason: parsedSponsor.reason,
          ...(parsedSponsor.quote ? { quote: parsedSponsor.quote } : {}),
        };
      }
    }
  }

  return patch;
}
