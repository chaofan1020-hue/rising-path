// Public surface of the deterministic ATS engine.
export * from './types';
export { buildResumeCorpus, splitSections, textEntries, locateSections } from './corpus';
export type { ResumeCorpus, ResumeEntry, ResumeSection } from './corpus';
export { extractJdKeywords, keywordsFromNames } from './jd-keywords';
export { matchKeyword, matchKeywords, keywordScore, listedOnlyKeywords } from './keywords';
export { analyzeBullets, analyzeImpact } from './impact';
export { analyzeFormat, detectFileType } from './format';
export type { FormatInput, ResumeFileType } from './format';
export { readDocxContent } from './docx-reader';
export type { DocxContent } from './docx-reader';
export { scoreResume, buildSuggestions } from './score';
export { verifyChanges, flaggedChangeIds, findNewNumbers } from './verify';
export type { FlaggedChange, FlagKind, VerificationResult, VerifiableChange } from './verify';
export {
  diagnoseResume, diagnoseGenerated, resolveKeywords, emptyKeywordReport, emptyCoverage,
} from './diagnose';
export type {
  DiagnoseInput, DiagnoseResume, DiagnoseResult, DiagnoseTarget, DiagnoseGeneratedInput,
} from './diagnose';
export {
  resumeToDocx, resumeToMarkdown, resumeToPlainText, safeExportName,
} from './render';
export type { OptimizedResumeLike } from './render';
