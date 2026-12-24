// Engine entry point: one resume + one target job → one fully reproducible diagnosis.
//
// Storage is deliberately *not* touched here — the caller downloads the file bytes and passes
// them in, so the engine stays a pure function of (resume, file bytes, JD) and can be unit tested
// without Supabase.

import type { UserSegmentation } from '@/lib/user-segmentation';
import { pickLocale, type AppLocale } from '@/lib/request-locale';
import type { StageContext } from './score';
import { buildResumeCorpus, type ResumeCorpus } from './corpus';
import { analyzeFormat } from './format';
import { analyzeImpact } from './impact';
import { cleanJdText, extractJdKeywords } from './jd-keywords';
import { matchKeywords } from './keywords';
import { buildSuggestions, scoreResume } from './score';
import type {
  AtsDiagnosis, FormatCheck, FormatReport, JdKeyword, KeywordReport, KeywordCoverage,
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
  const cleanedJd = cleanJdText(input.target.jdContent);
  const corpus = buildResumeCorpus({
    parsedContent: input.resume.parsedContent,
    profile: input.resume.profile,
    userInfo: input.resume.userInfo,
  });
  const jdKeywords = resolveKeywords(cleanedJd, input.keywords);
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
    jdText: cleanedJd,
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
  /** Baseline format report from the uploaded file; layout defects fixed by single-column export are upgraded cleanly. */
  format: FormatReport;
  /** Optional original bullet count so splitting/adding truthful bullets does not dilute quantification score. */
  baselineBulletCount?: number;
  locale?: AppLocale;
}

const FORMAT_STATUS_VALUE: Record<FormatCheck['status'], number> = { pass: 100, warn: 60, fail: 0 };
const FORMAT_CHECK_WEIGHT: Record<string, number> = {
  text_extractable: 0.34,
  layout_columns: 0.26,
  heading_hierarchy: 0.16,
  contact_block: 0.12,
  file_pages: 0.12,
};
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const PHONE_RE = /(?:\+?\d[\d\s().-]{7,}\d)/;

/**
 * Evaluate the format readiness of the generated resume when exported via Liorvix's standard
 * single-column DOCX / text-layer PDF template. Checks that already passed on the original file
 * are never downgraded; layout/text/heading/contact issues resolved by the structured single-column
 * export are upgraded with an explicit note.
 */
export function buildExportReadyFormat(
  resumeData: OptimizedResumeLike,
  corpus: ResumeCorpus,
  beforeFormat: FormatReport,
  locale: AppLocale,
): FormatReport {
  if (!beforeFormat.checks.length) return beforeFormat;
  const hasRichText = corpus.plainText.trim().length >= 160;
  const hasEmail = Boolean(resumeData.contact?.email && EMAIL_RE.test(resumeData.contact.email))
    || EMAIL_RE.test(corpus.plainText);
  const hasPhone = Boolean(resumeData.contact?.phone && PHONE_RE.test(resumeData.contact.phone))
    || PHONE_RE.test(corpus.plainText);

  let changed = false;
  const checks: FormatCheck[] = beforeFormat.checks.map((check) => {
    if (check.status === 'pass') return check;
    if (check.key === 'text_extractable' && hasRichText) {
      changed = true;
      return {
        ...check,
        status: 'pass',
        detail: pickLocale(locale, {
          en: '100% extractable text layer (effective upon exporting standard DOCX/PDF)',
          'zh-TW': '100% 純文字層可提取（匯出標準單欄 DOCX/PDF 後生效）',
          'zh-CN': '100% 纯文本层可提取（导出标准单栏 DOCX/PDF 后生效）',
        }),
      };
    }
    if (check.key === 'layout_columns' && hasRichText) {
      changed = true;
      return {
        ...check,
        status: 'pass',
        detail: pickLocale(locale, {
          en: 'Single column, no tables (effective upon exporting standard DOCX/PDF)',
          'zh-TW': '單欄無表格結構（匯出標準單欄 DOCX/PDF 後生效）',
          'zh-CN': '单栏无表格结构（导出标准单栏 DOCX/PDF 后生效）',
        }),
      };
    }
    if (check.key === 'heading_hierarchy' && corpus.headingCount >= 4) {
      changed = true;
      return {
        ...check,
        status: 'pass',
        detail: pickLocale(locale, {
          en: `${corpus.headingCount} standard ATS section headings (effective upon export)`,
          'zh-TW': `已規範為 ${corpus.headingCount} 個標準小節標題（匯出後生效）`,
          'zh-CN': `已规范为 ${corpus.headingCount} 个标准小节标题（导出后生效）`,
        }),
      };
    }
    if (check.key === 'contact_block' && hasEmail && hasPhone) {
      changed = true;
      return {
        ...check,
        status: 'pass',
        detail: pickLocale(locale, {
          en: 'Email and phone present in plain-text header',
          'zh-TW': '信箱與電話均位於純文字頁首',
          'zh-CN': '邮箱与电话均位于纯文本页眉区',
        }),
      };
    }
    return check;
  });

  if (!changed) return beforeFormat;
  const possible = checks.reduce((sum, item) => sum + (FORMAT_CHECK_WEIGHT[item.key] ?? 0), 0);
  const earned = checks.reduce(
    (sum, item) => sum + (FORMAT_CHECK_WEIGHT[item.key] ?? 0) * FORMAT_STATUS_VALUE[item.status],
    0,
  );
  const score = possible ? Math.round(earned / possible) : beforeFormat.score;
  return {
    ...beforeFormat,
    score: Math.max(beforeFormat.score, score),
    checks,
  };
}

/**
 * Score a generated resume on the exact same keyword list and stage weights as the original,
 * using symmetric structured corpus extraction and export-ready single-column format checks.
 */
export function diagnoseGenerated(input: DiagnoseGeneratedInput): AtsDiagnosis {
  const locale: AppLocale = input.locale ?? 'en';
  const cleanedJd = cleanJdText(input.target.jdContent);
  const corpus = buildResumeCorpus({
    structuredData: input.resumeData,
  });
  const format = buildExportReadyFormat(input.resumeData, corpus, input.format, locale);
  const keywords = input.keywords.length ? matchKeywords(corpus, input.keywords) : emptyKeywordReport();
  const impact = analyzeImpact(corpus.entries, locale, {
    baselineBulletCount: input.baselineBulletCount,
  });
  const score = scoreResume({
    corpus,
    keywords,
    format,
    impact,
    jdKeywords: input.keywords,
    targetPosition: input.target.position,
    targetRegion: input.target.region,
    jdText: cleanedJd,
    segmentation: input.segmentation,
    locale,
  });
  return {
    engine: { name: ATS_ENGINE_NAME, version: ATS_ENGINE_VERSION },
    score,
    keywords,
    format,
    impact,
    jdKeywords: [...input.keywords],
    suggestions: buildSuggestions(keywords, impact, format, score, locale),
  };
}
