// Shared types for the deterministic ATS engine (`src/lib/ats-engine`).
// The engine never calls a model: the same resume + job description always yields the same score.

export const ATS_ENGINE_NAME = 'Liorvix ATS';
export const ATS_ENGINE_VERSION = '1.0';

export type KeywordCategory = 'technical' | 'tool' | 'domain' | 'method' | 'soft' | 'credential';
export type KeywordImportance = 'must_have' | 'nice_to_have';
export type MatchKind = 'exact' | 'version' | 'alias' | 'none';

/** Where a keyword was found in the resume. `experience` / `projects` count as real evidence. */
export type ResumeSectionKey =
  | 'experience'
  | 'projects'
  | 'skills'
  | 'summary'
  | 'education'
  | 'certifications'
  | 'other';

export interface JdKeyword {
  name: string;
  category: KeywordCategory;
  importance: KeywordImportance;
}

export interface KeywordMatch extends JdKeyword {
  matched: boolean;
  matchKind: MatchKind;
  /** The resume wording that satisfied the match (differs from `name` on alias/version hits). */
  matchedText: string | null;
  sections: ResumeSectionKey[];
}

export interface KeywordCoverage {
  total: number;
  matchedCount: number;
  missingCount: number;
  matched: KeywordMatch[];
  missing: KeywordMatch[];
}

export interface KeywordReport {
  hard: KeywordCoverage;
  soft: KeywordCoverage;
  coverage: number;
}

export interface FormatCheck {
  key: string;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}

export interface FormatReport {
  score: number;
  checks: FormatCheck[];
  file: {
    name: string;
    type: 'pdf' | 'docx' | 'txt' | 'unknown';
    sizeBytes: number;
    pages: number | null;
  } | null;
}

export type ImpactIssueKind = 'weak_opener' | 'no_metric' | 'vague' | 'too_long' | 'repeated_verb';

export interface ImpactIssue {
  id: string;
  section: 'experience' | 'projects';
  entry: string;
  text: string;
  kind: ImpactIssueKind;
  note: string;
}

export interface ImpactReport {
  score: number;
  bulletCount: number;
  quantifiedCount: number;
  strongOpenerCount: number;
  issues: ImpactIssue[];
}

export type DimensionKey = 'ats' | 'keywords' | 'experience' | 'evidence' | 'region' | 'profile_fit';

export interface DimensionScore {
  key: DimensionKey;
  label: string;
  labelEn: string;
  score: number;
  /** Weight after renormalising over the dimensions that could be evaluated. */
  weight: number;
  applied: boolean;
  note: string;
}

export type AtsGrade = 'pass' | 'risk' | 'fail';

export interface AtsScore {
  overall: number;
  grade: AtsGrade;
  label: string;
  verdict: string;
  primaryReason: DimensionKey | null;
  dimensions: DimensionScore[];
}

export interface AtsDiagnosis {
  engine: { name: string; version: string };
  score: AtsScore;
  keywords: KeywordReport;
  format: FormatReport;
  impact: ImpactReport;
  /** Curated JD keywords the score was computed against; stored so later re-scores use the same scale. */
  jdKeywords: JdKeyword[];
  suggestions: string[];
}
