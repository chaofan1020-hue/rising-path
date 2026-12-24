// Lossless merge & non-regression guard for ATS resume optimization.
//
// Why this exists:
//   1. The LLM occasionally omits original skills, contact fields, education/certifications, or
//      entire secondary experience/project entries when focusing on the target JD, causing the
//      after-score to lose keywords that the original resume already matched.
//   2. A single rewrite item can accidentally drop a real metric ("34%") or a matched JD skill
//      from `before`, lowering the overall ATS score.
//   3. Computing the default-accepted `reviewed_content` must be strictly section-scoped and
//      non-destructive (never cross-section substring `.replace()`).

import { pickLocale, type AppLocale } from '@/lib/request-locale';
import type { OptimizationChange, OptimizedResumeData } from '@/lib/optimized-resume-contract';
import { matchTerm, normalizeKey } from './lexicon';
import { diagnoseGenerated, type DiagnoseResult, type DiagnoseTarget } from './diagnose';
import type { StageContext } from './score';
import { comparisonFromScores } from './snapshot';
import { flaggedChangeIds, type VerificationResult } from './verify';

function cloneData<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function splitSkillList(text: string): string[] {
  return String(text || '')
    .split(/[,;，；、·|\n]/)
    .map((item) => item.trim().replace(/^[-•*]\s*/, '').trim())
    .filter(Boolean);
}

function normLine(value: string): string {
  return String(value || '')
    .trim()
    .replace(/^[-•*·]\s*/, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function replaceSingleText(source: string, after: string, before: string): { next: string; hit: boolean } {
  if (!source || !after) return { next: source, hit: false };
  if (source.includes(after)) {
    const idx = source.indexOf(after);
    const replaced = `${source.slice(0, idx)}${before}${source.slice(idx + after.length)}`.trim();
    return { next: replaced, hit: true };
  }
  const cleanAfter = after.replace(/^[-•*·]\s*/, '').trim();
  const cleanBefore = before.replace(/^[-•*·]\s*/, '').trim();
  if (cleanAfter && source.includes(cleanAfter)) {
    const idx = source.indexOf(cleanAfter);
    const replaced = `${source.slice(0, idx)}${cleanBefore}${source.slice(idx + cleanAfter.length)}`.trim();
    return { next: replaced, hit: true };
  }
  if (normLine(source) && normLine(source) === normLine(after)) {
    return { next: cleanBefore, hit: true };
  }
  return { next: source, hit: false };
}

function revertHighlights(highlights: string[], after: string, before: string): { next: string[]; hit: boolean } {
  const afterLines = String(after || '').split(/\r?\n/).map((l) => l.replace(/^[-•*·]\s*/, '').trim()).filter(Boolean);
  const beforeLines = String(before || '').split(/\r?\n/).map((l) => l.replace(/^[-•*·]\s*/, '').trim()).filter(Boolean);
  const out = [...highlights];
  let hit = false;

  if (afterLines.length <= 1) {
    const target = afterLines[0] || after;
    const replacement = beforeLines.join(' ');
    for (let i = 0; i < out.length; i += 1) {
      const res = replaceSingleText(out[i], target, replacement);
      if (res.hit) {
        if (res.next) out[i] = res.next;
        else out.splice(i, 1);
        return { next: out, hit: true };
      }
    }
    return { next: out, hit: false };
  }

  afterLines.forEach((aLine, idx) => {
    const bLine = beforeLines[idx] ?? '';
    for (let i = 0; i < out.length; i += 1) {
      const res = replaceSingleText(out[i], aLine, bLine);
      if (res.hit) {
        hit = true;
        if (res.next) out[i] = res.next;
        else out.splice(i, 1);
        break;
      }
    }
  });
  return { next: out, hit };
}

/**
 * Deterministically compose a reviewed `OptimizedResumeData` from the full generated `baseOptimized`
 * by reverting ONLY the unaccepted changes inside their own `section` (never cross-section).
 */
export function composeReviewedResume(
  baseOptimized: Omit<OptimizedResumeData, 'change_items'>,
  changes: ReadonlyArray<Pick<OptimizationChange, 'id' | 'section' | 'before' | 'after'>>,
  acceptedIds: ReadonlySet<string>,
  originalData?: Omit<OptimizedResumeData, 'change_items'> | null,
): Omit<OptimizedResumeData, 'change_items'> {
  const out = cloneData(baseOptimized);

  for (const change of changes) {
    if (acceptedIds.has(change.id) || !change.after) continue;
    const sec = String(change.section || '').trim().toLowerCase();
    const before = String(change.before || '');
    const after = String(change.after || '');

    if (sec === 'summary') {
      const res = replaceSingleText(out.summary || '', after, before);
      if (res.hit) out.summary = res.next;
      else if (!before && originalData?.summary !== undefined) out.summary = originalData.summary;
      continue;
    }

    if (sec === 'contact') {
      const fields: Array<keyof OptimizedResumeData['contact']> = ['email', 'phone', 'location', 'linkedin'];
      for (const field of fields) {
        const res = replaceSingleText(out.contact[field] || '', after, before);
        if (res.hit) {
          out.contact[field] = res.next;
          break;
        }
      }
      continue;
    }

    if (sec === 'skills') {
      const afterSet = new Set(splitSkillList(after).map(normalizeKey));
      const beforeItems = splitSkillList(before);
      const nextSkills: string[] = [];
      let replaced = false;
      (out.skills || []).forEach((skill) => {
        const key = normalizeKey(skill);
        if (afterSet.has(key) || normalizeKey(after) === key) {
          if (!replaced) {
            beforeItems.forEach((b) => {
              if (!nextSkills.some((x) => normalizeKey(x) === normalizeKey(b))) nextSkills.push(b);
            });
            replaced = true;
          }
          return;
        }
        if (!nextSkills.some((x) => normalizeKey(x) === key)) nextSkills.push(skill);
      });
      if (!replaced && beforeItems.length) {
        beforeItems.forEach((b) => {
          if (!nextSkills.some((x) => normalizeKey(x) === normalizeKey(b))) nextSkills.push(b);
        });
      }
      out.skills = nextSkills;
      continue;
    }

    if (sec === 'experience') {
      for (const entry of out.experience || []) {
        const hl = revertHighlights(entry.highlights || [], after, before);
        if (hl.hit) { entry.highlights = hl.next; break; }
        const tRes = replaceSingleText(entry.title || '', after, before);
        if (tRes.hit) { entry.title = tRes.next; break; }
      }
      continue;
    }

    if (sec === 'projects') {
      for (const entry of out.projects || []) {
        const hl = revertHighlights(entry.highlights || [], after, before);
        if (hl.hit) { entry.highlights = hl.next; break; }
        const dRes = replaceSingleText(entry.description || '', after, before);
        if (dRes.hit) { entry.description = dRes.next; break; }
      }
      continue;
    }

    if (sec === 'education') {
      for (const entry of out.education || []) {
        const fields: Array<'degree' | 'school' | 'major' | 'period' | 'gpa'> = ['degree', 'school', 'major', 'period', 'gpa'];
        let matched = false;
        for (const f of fields) {
          const res = replaceSingleText(entry[f] || '', after, before);
          if (res.hit) { entry[f] = res.next; matched = true; break; }
        }
        if (matched) break;
      }
      continue;
    }

    if (sec === 'certifications') {
      const hl = revertHighlights(out.certifications || [], after, before);
      if (hl.hit) out.certifications = hl.next;
    }
  }

  return out;
}

/**
 * Restore any ground-truth contact fields, sections, entries, or already-matched JD skills from
 * the original resume that the LLM accidentally omitted during generation.
 */
export function preserveOriginalGroundTruth(
  originalData: Omit<OptimizedResumeData, 'change_items'>,
  resumeData: Omit<OptimizedResumeData, 'change_items'>,
  beforeDiagnosis: DiagnoseResult,
): Omit<OptimizedResumeData, 'change_items'> {
  const out = cloneData(resumeData);
  if (!out.name && originalData.name) out.name = originalData.name;
  out.contact = {
    email: out.contact?.email || originalData.contact?.email || '',
    phone: out.contact?.phone || originalData.contact?.phone || '',
    location: out.contact?.location || originalData.contact?.location || '',
    linkedin: out.contact?.linkedin || originalData.contact?.linkedin || '',
  };
  if (!out.education?.length && originalData.education?.length) {
    out.education = cloneData(originalData.education);
  }
  if (!out.certifications?.length && originalData.certifications?.length) {
    out.certifications = cloneData(originalData.certifications);
  }

  // Never let the LLM drop entire internship/work or project entries that existed in originalData.
  if (originalData.experience?.length) {
    const existingKeys = new Set(
      (out.experience || []).map((e) => normalizeKey(`${e.company || ''} ${e.title || ''}`)).filter(Boolean),
    );
    originalData.experience.forEach((origEntry) => {
      const compKey = normalizeKey(origEntry.company || '');
      const fullKey = normalizeKey(`${origEntry.company || ''} ${origEntry.title || ''}`);
      const hasCompany = compKey && (out.experience || []).some((e) => normalizeKey(e.company || '').includes(compKey) || compKey.includes(normalizeKey(e.company || '')));
      if (!hasCompany && fullKey && !existingKeys.has(fullKey) && (origEntry.highlights?.length || origEntry.title || origEntry.company)) {
        out.experience = [...(out.experience || []), cloneData(origEntry)];
        existingKeys.add(fullKey);
      }
    });
  }
  if (originalData.projects?.length) {
    const existingProj = new Set((out.projects || []).map((p) => normalizeKey(p.name || '')).filter(Boolean));
    originalData.projects.forEach((origProj) => {
      const nameKey = normalizeKey(origProj.name || '');
      const hasProj = nameKey && [...existingProj].some((k) => k.includes(nameKey) || nameKey.includes(k));
      if (!hasProj && (origProj.highlights?.length || origProj.description || origProj.name)) {
        out.projects = [...(out.projects || []), cloneData(origProj)];
        if (nameKey) existingProj.add(nameKey);
      }
    });
  }

  // Preserve original skills and any JD hard skills that already matched the original resume text
  // (e.g. tools mentioned in raw PDF coursework/sub-lines) so keyword coverage never regresses.
  const fullText = JSON.stringify(out);
  const nextSkills = [...(out.skills || [])];
  const hasSkill = (term: string) => matchTerm(fullText, term).matched
    || nextSkills.some((s) => normalizeKey(s) === normalizeKey(term) || matchTerm(s, term).matched);

  (originalData.skills || []).forEach((origSkill) => {
    const trimmed = String(origSkill || '').trim();
    if (trimmed && !hasSkill(trimmed)) nextSkills.push(trimmed);
  });
  beforeDiagnosis.keywords.hard.matched.forEach((matchedKw) => {
    const label = matchedKw.matchedText || matchedKw.name;
    if (label && !hasSkill(matchedKw.name)) nextSkills.push(label);
  });
  out.skills = nextSkills;

  return out;
}

export interface GuardOptimizeInput {
  originalData: Omit<OptimizedResumeData, 'change_items'>;
  resumeData: Omit<OptimizedResumeData, 'change_items'>;
  changeItems: OptimizationChange[];
  verification: VerificationResult;
  beforeDiagnosis: DiagnoseResult;
  target: DiagnoseTarget;
  segmentation?: StageContext;
  locale?: AppLocale;
}

/**
 * Ensures lossless ground-truth retention and checks each unflagged change item for score
 * regression: any change item whose inclusion lowers the aligned overall score is flagged so
 * the default-accepted rewrite never scores below the original resume.
 */
export function guardOptimizedResume(input: GuardOptimizeInput) {
  const locale: AppLocale = input.locale ?? 'en';
  const careerStage = input.segmentation?.careerStage || null;
  const baselineBullets = input.beforeDiagnosis.impact.bulletCount;
  const preservedFull = preserveOriginalGroundTruth(input.originalData, input.resumeData, input.beforeDiagnosis);

  const flaggedIds = flaggedChangeIds(input.verification);
  const acceptedIds = new Set(
    input.changeItems.filter((item) => !flaggedIds.has(item.id)).map((item) => item.id),
  );

  const scoreCandidate = (ids: ReadonlySet<string>) => {
    const composed = composeReviewedResume(preservedFull, input.changeItems, ids, input.originalData);
    const diag = diagnoseGenerated({
      resumeData: composed,
      target: input.target,
      keywords: input.beforeDiagnosis.jdKeywords,
      segmentation: input.segmentation,
      format: input.beforeDiagnosis.format,
      baselineBulletCount: baselineBullets,
      locale,
    });
    const cmp = comparisonFromScores(input.beforeDiagnosis.score, diag.score, careerStage, locale);
    return { composed, diag, cmp };
  };

  let current = scoreCandidate(acceptedIds);
  const extraFlags = [...input.verification.flagged];

  // Greedy single-item regression filter: if dropping an accepted item strictly improves the
  // aligned overall score, mark it skipped-by-default so a bad rewrite cannot drag the score down.
  for (const item of input.changeItems) {
    if (!acceptedIds.has(item.id)) continue;
    const trialIds = new Set(acceptedIds);
    trialIds.delete(item.id);
    const withoutItem = scoreCandidate(trialIds);
    if (withoutItem.cmp.optimized.match_score > current.cmp.optimized.match_score) {
      acceptedIds.delete(item.id);
      current = withoutItem;
      extraFlags.push({
        changeId: item.id,
        kind: 'empty_evidence',
        detail: pickLocale(locale, {
          en: 'This rewrite omitted a matched keyword or metric from the original line; left unchecked by default to prevent score drop',
          'zh-TW': '此改寫遺漏了原句已命中的關鍵字或量化數據，預設跳過以避免降分',
          'zh-CN': '该条改写遗漏了原句已命中的关键词或量化数据，默认跳过以避免降分',
        }),
      });
    }
  }

  const fullAfterDiagnosis = diagnoseGenerated({
    resumeData: preservedFull,
    target: input.target,
    keywords: input.beforeDiagnosis.jdKeywords,
    segmentation: input.segmentation,
    format: input.beforeDiagnosis.format,
    baselineBulletCount: baselineBullets,
    locale,
  });

  return {
    resumeData: preservedFull,
    defaultReviewedData: current.composed,
    defaultComparison: current.cmp,
    defaultAfterDiagnosis: current.diag,
    fullAfterDiagnosis,
    verification: {
      flaggedCount: extraFlags.length,
      flagged: extraFlags,
      engineVersion: input.verification.engineVersion,
    },
  };
}
