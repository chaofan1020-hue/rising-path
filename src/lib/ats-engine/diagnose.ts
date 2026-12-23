// Engine entry point: one resume + one target job → one fully reproducible diagnosis.
//
// Storage is deliberately *not* touched here — the caller downloads the file bytes and passes
// them in, so the engine stays a pure function of (resume, file bytes, JD) and can be unit tested
// without Supabase.

import type { UserSegmentation } from '@/lib/user-segmentation';
import type { AppLocale } from '@/lib/request-locale';
import type { StageContext } from './score';
import { buildResumeCorpus, splitSections, textEntries, type ResumeCorpus } from './corpus';
import { analyzeFormat } from './format';
import { analyzeImpact } from './impact';
import { extractJdKeywords } from './jd-keywords';
import { matchKeywords } from './keywords';
import { buildSuggestions, scoreResume } from './score';
import type {
  AtsDiagnosis, FormatReport, JdKeyword, KeywordReport, KeywordCoverage,
} from './types';
import { ATS_ENGINE_NAME, ATS_ENGINE_VERSION } from './types';
import type { OptimizedResumeLike } from './render';

export interface DiagnoseTarget {
  jobId?: number | null;
  position: string;
  company: string;
  region: string;
  jdContent: string;
}

export interface DiagnoseResume {
  id: number;
  fileName: string;
  parsedContent: string;
  profile: unknown;
  userInfo: unknown;
  segmentation?: UserSegmentation | null;
}

export interface DiagnoseInput {
  resume: DiagnoseResume;
  target: DiagnoseTarget;
  buffer: Uint8Array | null;
  /** Curated keywords captured earlier (LLM pass or a previous diagnosis) — reusing them keeps the scale identical. */
  keywords?: readonly JdKeyword[] | null;
  locale?: AppLocale;
}

export interface DiagnoseResult extends AtsDiagnosis {
  warnings: string[];
  language: 'zh' | 'en' | 'mixed';
  fileType: 'pdf' | 'docx' | 'txt' | 'unknown';
  sizeBytes: number;
  pages: number | null;
}

export function emptyCoverage(): KeywordCoverage {
  return { total: 0, matchedCount: 0, missingCount: 0, matched: [], missing: [] };
}

export function emptyKeywordReport(): KeywordReport {
  return { hard: emptyCoverage(), soft: emptyCoverage(), coverage: 0 };
}

export function resolveKeywords(jdText: string, provided?: readonly JdKeyword[] | null): JdKeyword[] {
  const curated = Array.isArray(provided) ? provided.filter((item) => item && item.name) : [];
  if (curated.length) return curated.map((item) => ({
    name: item.name,
    category: item.category,
    importance: item.importance,
  }));
  return extractJdKeywords(jdText);
}

export async function diagnoseResume(input: DiagnoseInput): Promise<DiagnoseResult> {
  const locale: AppLocale = input.locale ?? 'en';
  const warnings: string[] = [];
  const corpus = buildResumeCorpus({
    parsedContent: input.resume.parsedContent,
    profile: input.resume.profile,
    userInfo: input.resume.userInfo,
  });
  const jdKeywords = resolveKeywords(input.target.jdContent, input.keywords);
  const keywords = jdKeywords.length ? matchKeywords(corpus, jdKeywords) : emptyKeywordReport();

  const format = await analyzeFormat({
    buffer: input.buffer,
    fileName: input.resume.fileName,
    parsedText: corpus.plainText,
    headingCount: corpus.headingCount,
    careerStage: input.resume.segmentation?.careerStage,
    warnings,
    locale,
  });

  const impact = analyzeImpact(corpus.entries, locale);
  const score = scoreResume({
    corpus,
    keywords,
    format,
    impact,
    jdKeywords,
    targetPosition: input.target.position,
    targetRegion: input.target.region,
    jdText: input.target.jdContent,
    segmentation: input.resume.segmentation,
    locale,
  });
  const suggestions = buildSuggestions(keywords, impact, format, score, locale);

  return {
    engine: { name: ATS_ENGINE_NAME, version: ATS_ENGINE_VERSION },
    score,
    keywords,
    format,
    impact,
    jdKeywords,
    suggestions,
    warnings,
    language: corpus.language,
    fileType: format.file?.type || 'unknown',
    sizeBytes: format.file?.sizeBytes || 0,
    pages: format.file?.pages ?? null,
  };
}

export interface DiagnoseGeneratedInput {
  resumeData: OptimizedResumeLike;
  target: DiagnoseTarget;
  keywords: readonly JdKeyword[];
  segmentation?: StageContext;
  /** Format is a property of the uploaded file, not of the rewrite; reuse the "before" report so scores stay同口径. */
  format: FormatReport;
  locale?: AppLocale;
}

/**
 * Score a generated resume on exactly the same scale as the original: same keyword list,
 * same format report (the file has not changed yet), same weights.
 */
export function diagnoseGenerated(input: DiagnoseGeneratedInput): AtsDiagnosis {
  const locale: AppLocale = input.locale ?? 'en';
  const text = renderForDiagnosis(input.resumeData);
  const { sections, headingCount } = splitSections(text);
  const corpus: ResumeCorpus = {
    sections,
    entries: sections
      .filter((section) => section.key === 'experience' || section.key === 'projects')
      .flatMap((section) => textEntries(section)),
    plainText: text,
    language: 'en',
    headingCount,
  };
  const keywords = input.keywords.length ? matchKeywords(corpus, input.keywords) : emptyKeywordReport();
  const impact = analyzeImpact(corpus.entries, locale);
  const score = scoreResume({
    corpus,
    keywords,
    format: input.format,
    impact,
    jdKeywords: input.keywords,
    targetPosition: input.target.position,
    targetRegion: input.target.region,
    jdText: input.target.jdContent,
    segmentation: input.segmentation,
    locale,
  });
  return {
    engine: { name: ATS_ENGINE_NAME, version: ATS_ENGINE_VERSION },
    score,
    keywords,
    format: input.format,
    impact,
    jdKeywords: [...input.keywords],
    suggestions: buildSuggestions(keywords, impact, input.format, score, locale),
  };
}

function renderForDiagnosis(data: OptimizedResumeLike): string {
  const lines: string[] = [];
  if (data.name) lines.push(data.name);
  const contact = data.contact || {};
  const meta = [contact.email, contact.phone, contact.location, contact.linkedin].filter(Boolean);
  if (meta.length) lines.push(meta.join(' | '));
  if (data.summary) lines.push('SUMMARY', data.summary);
  if (data.skills?.length) lines.push('SKILLS', data.skills.join(', '));
  if (data.experience?.length) {
    lines.push('EXPERIENCE');
    data.experience.forEach((entry) => {
      lines.push([entry.title, entry.company, entry.location, entry.period].filter(Boolean).join(' · '));
      (entry.highlights || []).forEach((highlight) => lines.push(`- ${highlight}`));
    });
  }
  if (data.projects?.length) {
    lines.push('PROJECTS');
    data.projects.forEach((entry) => {
      lines.push([entry.name, entry.role, entry.period].filter(Boolean).join(' · '));
      if (entry.description) lines.push(entry.description);
      (entry.highlights || []).forEach((highlight) => lines.push(`- ${highlight}`));
    });
  }
  if (data.education?.length) {
    lines.push('EDUCATION');
    data.education.forEach((entry) => {
      lines.push([entry.degree, entry.school, entry.major, entry.period, entry.gpa].filter(Boolean).join(' · '));
    });
  }
  if (data.certifications?.length) lines.push('CERTIFICATIONS', ...data.certifications.map((item) => `- ${item}`));
  return lines.join('\n');
}
