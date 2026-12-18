import type { InterviewContextDigest } from './interview-context-memory';

const MAX_HOTWORDS = 60;
const MIN_LATIN_LEN = 2;
const MIN_CJK_LEN = 2;
const MAX_WORD_LEN = 32;

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'your', 'will', 'have', 'been',
  'into', 'over', 'about', 'more', 'most', 'some', 'such', 'role', 'team', 'work',
  'job', 'position', 'company', 'experience', 'project', 'internship', 'education',
  'skills', 'resume', 'years', 'year', 'using', 'used', 'including', 'based', 'high',
  'good', 'strong', 'ability', 'required', 'preferred', 'responsibilities', 'qualifications',
  '我们', '你们', '他们', '公司', '岗位', '职责', '要求', '熟悉', '掌握', '负责', '参与',
  '项目', '实习', '经历', '工作', '经验', '能力', '沟通', '协作', '团队', '相关', '以及',
  '进行', '能够', '具有', '良好', '优先', '学历', '本科', '硕士', '博士', '专业', '技能',
]);

const BASE_INTERVIEW_HOTWORDS = [
  'Liorvix',
  'STAR',
  'KPI',
  'OKR',
  'ROI',
  'SQL',
  'API',
  'QPS',
  'TPS',
  'SLA',
  'P99',
  'Latency',
  'Redis',
  'Kafka',
  'Kubernetes',
  'Docker',
  'PostgreSQL',
  'MySQL',
  'PyTorch',
  'TypeScript',
  'Python',
  'MECE',
  'EBITDA',
  'DCF',
  'LTV',
  'CAC',
];

function extractCandidateTerms(raw: string): string[] {
  if (!raw) return [];
  const results: string[] = [];
  // Keep proper-noun phrases / tech tokens with dots, pluses, hashes, hyphens (e.g. C++, Node.js, Next.js, CI/CD, J.P. Morgan)
  const latinMatches = raw.match(/[A-Za-z][A-Za-z0-9+#.&'-]{1,30}/g) || [];
  for (const token of latinMatches) {
    const cleaned = token.replace(/^[.'-]+|[.'-]+$/g, '');
    if (cleaned.length < MIN_LATIN_LEN || cleaned.length > MAX_WORD_LEN) continue;
    if (STOPWORDS.has(cleaned.toLowerCase())) continue;
    results.push(cleaned);
  }
  // Keep concise Chinese domain phrases (2-8 chars)
  const cjkMatches = raw.match(/[\u4e00-\u9fff]{2,8}/g) || [];
  for (const token of cjkMatches) {
    if (token.length < MIN_CJK_LEN || token.length > 8) continue;
    if (STOPWORDS.has(token)) continue;
    results.push(token);
  }
  return results;
}

/**
 * Extracts high-signal domain hotwords from the interview session's company,
 * role, DNA vocabulary, and candidate resume so Doubao Seed-ASR 2.0 recognizes
 * company names, tech stacks, financial acronyms, and mixed ZH/EN jargon cleanly.
 */
export function extractSessionAsrHotwords(input: {
  targetCompany?: string | null;
  digest?: InterviewContextDigest | null;
  language?: 'zh' | 'en';
}): string[] {
  const ordered: string[] = [];
  const seen = new Set<string>();

  const pushWord = (raw: string | null | undefined) => {
    const word = String(raw || '').trim().replace(/\s+/g, ' ');
    if (!word || word.length < 2 || word.length > MAX_WORD_LEN) return;
    const key = word.toLowerCase();
    if (STOPWORDS.has(key) || seen.has(key)) return;
    seen.add(key);
    ordered.push(word);
  };

  // Priority 1: Target company (exact + tokens)
  if (input.targetCompany) {
    pushWord(input.targetCompany);
    extractCandidateTerms(input.targetCompany).forEach(pushWord);
  }

  const digest = input.digest;
  if (digest) {
    // Priority 2: Company DNA vocabulary & role company/title
    pushWord(digest.role.company);
    extractCandidateTerms(digest.role.title).forEach(pushWord);
    extractCandidateTerms(digest.role.direction).forEach(pushWord);
    for (const term of digest.company.vocabulary) {
      pushWord(term);
      extractCandidateTerms(term).forEach(pushWord);
    }
    for (const term of digest.company.cultureKeywords) {
      pushWord(term);
    }

    // Priority 3: Candidate's exact resume skills & project/internship entities
    for (const skill of digest.candidate.skills) {
      pushWord(skill);
      extractCandidateTerms(skill).forEach(pushWord);
    }
    for (const item of digest.candidate.evidence.slice(0, 8)) {
      const labelBody = item.label.replace(/^(Internship|Work experience|Project|Education|Skills|Resume evidence):\s*/i, '');
      extractCandidateTerms(labelBody).forEach(pushWord);
      for (const kw of item.keywords.slice(0, 6)) {
        if (/^[a-z]/i.test(kw) && kw.length >= 3) pushWord(kw);
      }
    }

    // Priority 4: Role keywords
    for (const kw of digest.role.keywords.slice(0, 14)) {
      pushWord(kw);
    }
  }

  // Priority 5: Core cross-domain interview acronyms/terms
  for (const base of BASE_INTERVIEW_HOTWORDS) {
    if (ordered.length >= MAX_HOTWORDS) break;
    pushWord(base);
  }

  return ordered.slice(0, MAX_HOTWORDS);
}
