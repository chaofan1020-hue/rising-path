// Lossless merge, language sanitization, & strict non-regression guard for ATS resume optimization.
//
// Invariants enforced here:
//   1. Resume language purity: English resumes never receive Chinese parser/LLM leaks ("美国", "硕士", "至今").
//   2. Lossless structure retention: original section order, titles, skill groups, custom sections,
//      contact links, and education details survive optimization untouched.
//   3. No unsolicited Summary bloat: if the original resume had no summary section
//      (`has_original_summary === false`), do not force an AI summary onto the top of the page.
//   4. No duplicate entries when the LLM tweaks company/project naming.
//   5. Strict non-regression: every default-accepted change must neither drop an experience/project
//      JD keyword into skills-only (1.00x -> 0.68x) nor lower the aligned overall ATS score; if
//      silent LLM mutations outside `change_items` drag the score down, rebuild cleanly from
//      `originalData` + forward-applied non-regressing patches.

import { pickLocale, type AppLocale } from '@/lib/request-locale';
import type { OptimizationChange, OptimizedResumeData, SkillGroup } from '@/lib/optimized-resume-contract';
import { matchTerm, normalizeKey } from './lexicon';
import { EVIDENCE_SECTIONS } from './corpus';
import { diagnoseGenerated, type DiagnoseResult, type DiagnoseTarget } from './diagnose';
import {
  containsUnexpectedCjk,
  detectResumeDataLanguage,
  sanitizeResumeForLanguage,
  type ResumeLang,
} from './language-guard';
import type { StageContext } from './score';
import { comparisonFromScores } from './snapshot';
import { flaggedChangeIds, type VerificationResult } from './verify';

type ResumeBody = Omit<OptimizedResumeData, 'change_items'>;

function cloneData<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function splitSkillList(text: string): string[] {
  const s = String(text || '');
  const out: string[] = [];
  let buf = '';
  let depth = 0;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === '(' || ch === '（' || ch === '[' || ch === '【') { depth += 1; buf += ch; continue; }
    if ((ch === ')' || ch === '）' || ch === ']' || ch === '】') && depth > 0) { depth -= 1; buf += ch; continue; }
    if (depth === 0 && /[,;，；、·|\n]/.test(ch)) {
      const part = buf.trim().replace(/^[-•*]\s*/, '').trim();
      if (part) out.push(part);
      buf = '';
      continue;
    }
    buf += ch;
  }
  const tail = buf.trim().replace(/^[-•*]\s*/, '').trim();
  if (tail) out.push(tail);
  return out;
}

function normLine(value: string): string {
  return String(value || '')
    .trim()
    .replace(/^[-•*·]\s*/, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

const ENTITY_STOP = new Set([
  'inc', 'llc', 'ltd', 'corp', 'corporation', 'company', 'co', 'group', 'holdings',
  'technologies', 'technology', 'tech', 'labs', 'lab', 'studio', 'systems', 'solutions',
  'the', 'of', 'and', 'for', 'in', 'at', 'app', 'project', 'platform', 'system',
]);

function entityTokens(value: string): string[] {
  return normalizeKey(value)
    .split(/\s+/)
    .filter((tok) => tok.length >= 2 && !ENTITY_STOP.has(tok));
}

function entriesRepresentSameEntity(
  leftA: string,
  leftB: string,
  rightA: string,
  rightB: string,
): boolean {
  const a1 = normalizeKey(leftA);
  const a2 = normalizeKey(rightA);
  if (a1 && a2 && (a1 === a2 || a1.includes(a2) || a2.includes(a1))) return true;
  const toks1 = entityTokens(`${leftA} ${leftB}`);
  const toks2 = entityTokens(`${rightA} ${rightB}`);
  if (!toks1.length || !toks2.length) return false;
  const set2 = new Set(toks2);
  const overlap = toks1.filter((t) => set2.has(t)).length;
  const minLen = Math.min(toks1.length, toks2.length);
  return overlap >= Math.max(1, Math.ceil(minLen * 0.6));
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

function syncSkillGroupsWithSkills(
  groups: SkillGroup[] | undefined,
  skills: string[],
): SkillGroup[] | undefined {
  if (!Array.isArray(groups) || !groups.length) return groups;
  const allowed = new Set(skills.map(normalizeKey));
  const nextGroups = groups
    .map((g) => ({
      category: g.category || '',
      items: (g.items || []).filter((item) => allowed.has(normalizeKey(item))),
    }))
    .filter((g) => g.items.length > 0);

  const covered = new Set(nextGroups.flatMap((g) => g.items.map(normalizeKey)));
  const extras = skills.filter((s) => !covered.has(normalizeKey(s)));
  if (extras.length) {
    if (nextGroups.length) {
      nextGroups[nextGroups.length - 1] = {
        ...nextGroups[nextGroups.length - 1],
        items: [...nextGroups[nextGroups.length - 1].items, ...extras],
      };
    } else {
      nextGroups.push({ category: '', items: extras });
    }
  }
  return nextGroups;
}

/**
 * Deterministically compose a reviewed `OptimizedResumeData` from the full generated `baseOptimized`
 * by reverting ONLY the unaccepted changes inside their own `section` (never cross-section).
 */
export function composeReviewedResume(
  baseOptimized: ResumeBody,
  changes: ReadonlyArray<Pick<OptimizationChange, 'id' | 'section' | 'before' | 'after'>>,
  acceptedIds: ReadonlySet<string>,
  originalData?: ResumeBody | null,
): ResumeBody {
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
      const fields: Array<'email' | 'phone' | 'location' | 'linkedin'> = ['email', 'phone', 'location', 'linkedin'];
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
      const beforeKeys = new Set(beforeItems.map(normalizeKey));
      const origSkillKeys = new Set((originalData?.skills || []).map(normalizeKey));
      const nextSkills: string[] = [];
      let replaced = false;
      (out.skills || []).forEach((skill) => {
        const key = normalizeKey(skill);
        if (afterSet.has(key) || normalizeKey(after) === key) {
          // Never delete a skill that already existed in the original resume when skipping an edit.
          if (beforeKeys.has(key) || origSkillKeys.has(key)) {
            if (!nextSkills.some((x) => normalizeKey(x) === key)) nextSkills.push(skill);
            return;
          }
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
      out.skill_groups = syncSkillGroupsWithSkills(out.skill_groups, nextSkills);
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

function applySingleForward(
  out: ResumeBody,
  change: Pick<OptimizationChange, 'section' | 'before' | 'after' | 'target_node'>,
): boolean {
  const sec = String(change.section || '').trim().toLowerCase();
  const before = String(change.before || '').trim();
  const after = String(change.after || '').trim();
  if (!after) return false;

  // Support explicit coordinate patching when `target_node` is provided (e.g. `experience[0].highlights[1]`).
  const nodeMatch = String(change.target_node || '').match(/^(experience|projects)\[(\d+)\]\.(highlights|description|title)(?:\[(\d+)\])?$/);
  if (nodeMatch) {
    const [, kind, entryIdxStr, field, bulletIdxStr] = nodeMatch;
    const entryIdx = Number(entryIdxStr);
    if (kind === 'experience' && out.experience[entryIdx]) {
      if (field === 'highlights' && bulletIdxStr !== undefined) {
        const bIdx = Number(bulletIdxStr);
        if (out.experience[entryIdx].highlights[bIdx] !== undefined) {
          out.experience[entryIdx].highlights[bIdx] = after;
          return true;
        }
      } else if (field === 'title') {
        out.experience[entryIdx].title = after;
        return true;
      }
    }
    if (kind === 'projects' && out.projects[entryIdx]) {
      if (field === 'highlights' && bulletIdxStr !== undefined) {
        const bIdx = Number(bulletIdxStr);
        if (out.projects[entryIdx].highlights[bIdx] !== undefined) {
          out.projects[entryIdx].highlights[bIdx] = after;
          return true;
        }
      } else if (field === 'description') {
        out.projects[entryIdx].description = after;
        return true;
      }
    }
  }

  if (sec === 'summary') {
    if (out.has_original_summary === false && !before) return false;
    if (before && out.summary) {
      const res = replaceSingleText(out.summary, before, after);
      out.summary = res.hit ? res.next : after;
    } else {
      out.summary = after;
    }
    return true;
  }

  if (sec === 'skills') {
    const afterSkills = splitSkillList(after);
    const existing = new Set((out.skills || []).map(normalizeKey));
    let added = false;
    afterSkills.forEach((sk) => {
      const key = normalizeKey(sk);
      if (key && !existing.has(key)) {
        out.skills.push(sk);
        existing.add(key);
        added = true;
      }
    });
    if (added) out.skill_groups = syncSkillGroupsWithSkills(out.skill_groups, out.skills);
    return added;
  }

  if (sec === 'experience') {
    if (before) {
      for (const entry of out.experience || []) {
        for (let i = 0; i < (entry.highlights || []).length; i += 1) {
          const res = replaceSingleText(entry.highlights[i], before, after);
          if (res.hit) { entry.highlights[i] = res.next; return true; }
        }
        const tRes = replaceSingleText(entry.title || '', before, after);
        if (tRes.hit) { entry.title = tRes.next; return true; }
      }
    } else if (out.experience?.length) {
      const afterLines = after.split(/\r?\n/).map((l) => l.replace(/^[-•*·]\s*/, '').trim()).filter(Boolean);
      afterLines.forEach((line) => {
        if (!out.experience[0].highlights.some((h) => normLine(h) === normLine(line))) {
          out.experience[0].highlights.push(line);
        }
      });
      return afterLines.length > 0;
    }
    return false;
  }

  if (sec === 'projects') {
    if (before) {
      for (const entry of out.projects || []) {
        for (let i = 0; i < (entry.highlights || []).length; i += 1) {
          const res = replaceSingleText(entry.highlights[i], before, after);
          if (res.hit) { entry.highlights[i] = res.next; return true; }
        }
        const dRes = replaceSingleText(entry.description || '', before, after);
        if (dRes.hit) { entry.description = dRes.next; return true; }
      }
    } else if (out.projects?.length) {
      const afterLines = after.split(/\r?\n/).map((l) => l.replace(/^[-•*·]\s*/, '').trim()).filter(Boolean);
      afterLines.forEach((line) => {
        if (!out.projects[0].highlights.some((h) => normLine(h) === normLine(line))) {
          out.projects[0].highlights.push(line);
        }
      });
      return afterLines.length > 0;
    }
    return false;
  }

  if (sec === 'education' && before) {
    for (const entry of out.education || []) {
      const fields: Array<'degree' | 'school' | 'major' | 'period' | 'gpa'> = ['degree', 'school', 'major', 'period', 'gpa'];
      for (const f of fields) {
        const res = replaceSingleText(entry[f] || '', before, after);
        if (res.hit) { entry[f] = res.next; return true; }
      }
    }
    return false;
  }

  if (sec === 'certifications') {
    if (!out.certifications.some((c) => normLine(c) === normLine(after))) {
      out.certifications.push(after);
      return true;
    }
  }
  return false;
}

/**
 * Forward-applies ONLY accepted change items onto the lossless `originalData` base so untouched
 * original bullets, headings, and entries stay 100% verbatim.
 */
export function applyChangesForward(
  originalData: ResumeBody,
  changes: ReadonlyArray<Pick<OptimizationChange, 'id' | 'section' | 'before' | 'after' | 'target_node'>>,
  acceptedIds: ReadonlySet<string>,
): ResumeBody {
  const out = cloneData(originalData);
  for (const change of changes) {
    if (!acceptedIds.has(change.id)) continue;
    applySingleForward(out, change);
  }
  return out;
}

/**
 * Restore any ground-truth contact fields, layout metadata, sections, entries, or already-matched
 * JD skills from the original resume that the LLM accidentally omitted during generation, while
 * enforcing strict language purity and no unsolicited Summary injection.
 */
export function preserveOriginalGroundTruth(
  originalData: ResumeBody,
  resumeData: ResumeBody,
  beforeDiagnosis: DiagnoseResult,
  options?: { resumeLanguage?: ResumeLang; sourceText?: string },
): ResumeBody {
  const lang: ResumeLang = options?.resumeLanguage
    || originalData.language
    || detectResumeDataLanguage(originalData, options?.sourceText || '');
  const sourceText = options?.sourceText || '';
  const cleanOrig = sanitizeResumeForLanguage(originalData, lang, sourceText);
  const out = sanitizeResumeForLanguage(cloneData(resumeData), lang, sourceText);

  out.language = lang;
  if (cleanOrig.has_original_summary !== undefined) {
    out.has_original_summary = cleanOrig.has_original_summary;
  }
  if (cleanOrig.section_order?.length) out.section_order = [...cleanOrig.section_order];
  if (cleanOrig.section_titles && Object.keys(cleanOrig.section_titles).length) {
    out.section_titles = { ...cleanOrig.section_titles };
  }
  if (cleanOrig.custom_sections?.length && !out.custom_sections?.length) {
    out.custom_sections = cloneData(cleanOrig.custom_sections);
  }

  // Respect original resume's layout: do not inject an unrequested Summary onto a resume that had none.
  if (cleanOrig.has_original_summary === false) {
    out.summary = '';
  }

  if (!out.name && cleanOrig.name) out.name = cleanOrig.name;
  out.contact = {
    email: out.contact?.email || cleanOrig.contact?.email || '',
    phone: out.contact?.phone || cleanOrig.contact?.phone || '',
    location: out.contact?.location || cleanOrig.contact?.location || '',
    linkedin: out.contact?.linkedin || cleanOrig.contact?.linkedin || '',
    ...(out.contact?.github || cleanOrig.contact?.github ? { github: out.contact?.github || cleanOrig.contact?.github } : {}),
    ...(out.contact?.website || cleanOrig.contact?.website ? { website: out.contact?.website || cleanOrig.contact?.website } : {}),
  };

  if (!out.education?.length && cleanOrig.education?.length) {
    out.education = cloneData(cleanOrig.education);
  } else if (out.education?.length && cleanOrig.education?.length) {
    // Preserve original education location & details (coursework/honors) that the LLM schema omits.
    out.education = out.education.map((edu, idx) => {
      const matchedOrig = cleanOrig.education.find((origEdu) => (
        entriesRepresentSameEntity(edu.school || '', edu.major || '', origEdu.school || '', origEdu.major || '')
      )) || cleanOrig.education[idx];
      if (!matchedOrig) return edu;
      return {
        ...edu,
        location: edu.location || matchedOrig.location,
        details: edu.details?.length ? edu.details : matchedOrig.details,
      };
    });
  }
  if (!out.certifications?.length && cleanOrig.certifications?.length) {
    out.certifications = cloneData(cleanOrig.certifications);
  }

  // Never let the LLM drop entire internship/work or project entries that existed in originalData,
  // while using token-overlap entity matching so slightly renamed companies/projects are NOT duplicated.
  if (cleanOrig.experience?.length) {
    cleanOrig.experience.forEach((origEntry) => {
      const exists = (out.experience || []).some((e) => (
        entriesRepresentSameEntity(e.company || '', e.title || '', origEntry.company || '', origEntry.title || '')
      ));
      if (!exists && (origEntry.highlights?.length || origEntry.title || origEntry.company)) {
        out.experience = [...(out.experience || []), cloneData(origEntry)];
      }
    });
  }
  if (cleanOrig.projects?.length) {
    cleanOrig.projects.forEach((origProj) => {
      const exists = (out.projects || []).some((p) => (
        entriesRepresentSameEntity(p.name || '', p.role || '', origProj.name || '', origProj.role || '')
      ));
      if (!exists && (origProj.highlights?.length || origProj.description || origProj.name)) {
        out.projects = [...(out.projects || []), cloneData(origProj)];
      }
    });
  }

  // Preserve original skills and any JD hard skills that already matched the original resume text
  // so keyword coverage never regresses, while rejecting CJK leaks on English resumes.
  const fullText = JSON.stringify(out);
  const nextSkills = [...(out.skills || [])];
  const hasSkill = (term: string) => matchTerm(fullText, term).matched
    || nextSkills.some((s) => normalizeKey(s) === normalizeKey(term) || matchTerm(s, term).matched);

  (cleanOrig.skills || []).forEach((origSkill) => {
    const trimmed = String(origSkill || '').trim();
    if (!trimmed) return;
    if (lang === 'en' && containsUnexpectedCjk(trimmed, sourceText)) return;
    if (!hasSkill(trimmed)) nextSkills.push(trimmed);
  });
  beforeDiagnosis.keywords.hard.matched.forEach((matchedKw) => {
    const label = matchedKw.matchedText || matchedKw.name;
    if (!label) return;
    if (lang === 'en' && containsUnexpectedCjk(label, sourceText)) return;
    if (!hasSkill(matchedKw.name)) nextSkills.push(label);
  });
  out.skills = nextSkills;
  if (cleanOrig.skill_groups?.length) {
    out.skill_groups = syncSkillGroupsWithSkills(cloneData(cleanOrig.skill_groups), nextSkills);
  }

  return out;
}

export interface GuardOptimizeInput {
  originalData: ResumeBody;
  resumeData: ResumeBody;
  changeItems: OptimizationChange[];
  verification: VerificationResult;
  beforeDiagnosis: DiagnoseResult;
  target: DiagnoseTarget;
  segmentation?: StageContext;
  locale?: AppLocale;
  originalContent?: string;
  resumeLanguage?: ResumeLang;
}

function evidenceHardKeywordCount(diag: { keywords: DiagnoseResult['keywords'] }): number {
  return diag.keywords.hard.matched.filter((item) => (
    item.sections.some((sec) => EVIDENCE_SECTIONS.has(sec))
  )).length;
}

function hasStructuredEntries(data: ResumeBody | null | undefined): boolean {
  if (!data) return false;
  return Boolean(
    (data.experience && data.experience.length > 0)
    || (data.projects && data.projects.length > 0)
    || (data.skills && data.skills.length > 0),
  );
}

/**
 * Ensures lossless ground-truth retention, language purity, and strict non-regression:
 *   - Unsolicited summary additions (when original resume had no summary) are skipped by default;
 *   - Any change item whose inclusion lowers the aligned overall score (or drops an experience-level
 *     JD hard skill into skills-only without raising overall score) is flagged and skipped by default;
 *   - If silent LLM edits outside `change_items` still cause a score drop below `before`, rebuilds
 *     cleanly from `originalData` + non-regressing accepted patches so default score is guaranteed
 *     >= original score.
 */
export function guardOptimizedResume(input: GuardOptimizeInput) {
  const locale: AppLocale = input.locale ?? 'en';
  const careerStage = input.segmentation?.careerStage || null;
  const baselineBullets = input.beforeDiagnosis.impact.bulletCount;
  const sourceText = input.originalContent || '';
  const resumeLanguage: ResumeLang = input.resumeLanguage
    || input.originalData.language
    || detectResumeDataLanguage(input.originalData, sourceText);

  const cleanOriginal = sanitizeResumeForLanguage(input.originalData, resumeLanguage, sourceText);
  const preservedFull = preserveOriginalGroundTruth(
    cleanOriginal,
    input.resumeData,
    input.beforeDiagnosis,
    { resumeLanguage, sourceText },
  );

  const flaggedIds = flaggedChangeIds(input.verification);
  const extraFlags = [...input.verification.flagged];
  const acceptedIds = new Set<string>();

  input.changeItems.forEach((item) => {
    if (flaggedIds.has(item.id)) return;
    if (
      cleanOriginal.has_original_summary === false
      && String(item.section || '').trim().toLowerCase() === 'summary'
      && !String(item.before || '').trim()
    ) {
      extraFlags.push({
        changeId: item.id,
        kind: 'empty_evidence',
        detail: pickLocale(locale, {
          en: 'Original resume has no Summary section; skipped by default to preserve original one-page layout',
          'zh-TW': '原履歷無個人簡介板塊，預設跳過以保留原版式與篇幅',
          'zh-CN': '原简历无个人简介板块，默认跳过以保留原版式与篇幅',
        }),
      });
      return;
    }
    acceptedIds.add(item.id);
  });

  const scoreResumeBody = (composed: ResumeBody) => {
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

  const scoreCandidate = (ids: ReadonlySet<string>) => scoreResumeBody(
    composeReviewedResume(preservedFull, input.changeItems, ids, cleanOriginal),
  );

  let current = scoreCandidate(acceptedIds);
  const beforeEvidenceHits = evidenceHardKeywordCount(input.beforeDiagnosis);

  // Greedy single-item regression filter: drop any accepted item that lowers the aligned score
  // or strips an experience/project-level JD hard skill down to skills-only without net gain.
  for (const item of input.changeItems) {
    if (!acceptedIds.has(item.id)) continue;
    const trialIds = new Set(acceptedIds);
    trialIds.delete(item.id);
    const withoutItem = scoreCandidate(trialIds);
    const lowersScore = withoutItem.cmp.optimized.match_score > current.cmp.optimized.match_score;
    const dropsEvidenceSkill = withoutItem.cmp.optimized.match_score === current.cmp.optimized.match_score
      && evidenceHardKeywordCount(withoutItem.diag) > evidenceHardKeywordCount(current.diag)
      && evidenceHardKeywordCount(current.diag) < beforeEvidenceHits;
    if (lowersScore || dropsEvidenceSkill) {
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

  let finalBaseResume = preservedFull;

  // Hard non-regression floor: if silent LLM edits outside `change_items` dragged the score
  // below `before`, rebuild from lossless `cleanOriginal` + forward-applied non-regressing items
  // so untouched original bullets remain verbatim and the score cannot drop below original.
  if (
    hasStructuredEntries(cleanOriginal)
    && current.cmp.optimized.match_score < current.cmp.original.match_score
  ) {
    const forwardAccepted = new Set<string>();
    let bestForward = scoreResumeBody(cloneData(cleanOriginal));
    for (const item of input.changeItems) {
      if (!acceptedIds.has(item.id)) continue;
      const trialIds = new Set(forwardAccepted);
      trialIds.add(item.id);
      const candidate = scoreResumeBody(applyChangesForward(cleanOriginal, input.changeItems, trialIds));
      if (candidate.cmp.optimized.match_score >= bestForward.cmp.optimized.match_score) {
        forwardAccepted.add(item.id);
        bestForward = candidate;
      } else {
        acceptedIds.delete(item.id);
        extraFlags.push({
          changeId: item.id,
          kind: 'empty_evidence',
          detail: pickLocale(locale, {
            en: 'This rewrite lowered the aligned ATS score against the original resume; left unchecked by default',
            'zh-TW': '此改寫導致同口徑 ATS 分數低於原履歷，預設跳過',
            'zh-CN': '该条改写导致同口径 ATS 分数低于原简历，默认跳过',
          }),
        });
      }
    }
    if (bestForward.cmp.optimized.match_score >= current.cmp.optimized.match_score) {
      current = bestForward;
      // Keep baseResumeData aligned with cleanOriginal + all changeItems (preserving restored JD skills).
      const allIds = new Set(input.changeItems.map((c) => c.id));
      finalBaseResume = preserveOriginalGroundTruth(
        cleanOriginal,
        applyChangesForward(cleanOriginal, input.changeItems, allIds),
        input.beforeDiagnosis,
        { resumeLanguage, sourceText },
      );
    }
  }

  const fullAfterDiagnosis = diagnoseGenerated({
    resumeData: finalBaseResume,
    target: input.target,
    keywords: input.beforeDiagnosis.jdKeywords,
    segmentation: input.segmentation,
    format: input.beforeDiagnosis.format,
    baselineBulletCount: baselineBullets,
    locale,
  });

  return {
    resumeData: finalBaseResume,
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
