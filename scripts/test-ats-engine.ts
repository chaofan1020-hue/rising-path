// Unit tests for the deterministic ATS engine (`src/lib/ats-engine`).
//
// Everything asserted here is a promise the engine makes to the product:
//   * the same resume + JD always scores the same;
//   * keyword matching respects symbol boundaries ("C" never hits "C++", "Go" never hits "good");
//   * format checks run on the real file bytes, not on prose;
//   * a rewrite that invents numbers or claims unsupported skills is flagged, not silently accepted;
//   * the exported DOCX survives a mammoth round-trip line by line.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { matchTerm, maskNonHeldClauses } from '@/lib/ats-engine/lexicon';
import { buildResumeCorpus } from '@/lib/ats-engine/corpus';
import { extractJdKeywords, keywordsFromNames } from '@/lib/ats-engine/jd-keywords';
import { matchKeywords, keywordScore, listedOnlyKeywords } from '@/lib/ats-engine/keywords';
import { analyzeImpact } from '@/lib/ats-engine/impact';
import { analyzeFormat, detectFileType } from '@/lib/ats-engine/format';
import { scoreResume } from '@/lib/ats-engine/score';
import { comparisonFromScores } from '@/lib/ats-engine/snapshot';
import { verifyChanges, findNewNumbers } from '@/lib/ats-engine/verify';
import { diagnoseResume, diagnoseGenerated } from '@/lib/ats-engine/diagnose';
import { composeReviewedResume, guardOptimizedResume } from '@/lib/ats-engine/guard';
import { resumeToDocx, resumeToMarkdown, resumeToPlainText, safeExportName } from '@/lib/ats-engine/render';
import { readDocxContent } from '@/lib/ats-engine/docx-reader';
import { patchDocxInPlace } from '@/lib/ats-engine/docx-patcher';
import { resumeToPdf } from '@/lib/ats-engine/pdf-render';
import { chooseDocxDensityTier, estimateResumePages } from '@/lib/ats-engine/layout-fit';
import { extractPdfVisualText } from '@/lib/ats-engine/pdf-text';
import { buildLosslessOriginalResumeData } from '@/lib/ats-engine/resume-structure';
import { containsUnexpectedCjk, sanitizeResumeForLanguage } from '@/lib/ats-engine/language-guard';
import { extractTextFromResumeFile } from '@/lib/resume-parser';
import { normalizeChangeItemText, parseOptimizedResume } from '@/lib/optimized-resume-contract';
import type { AtsDiagnosis, AtsScore } from '@/lib/ats-engine/types';

const FIXTURES = join(process.cwd(), 'scripts', 'fixtures', 'ats-engine');
const PDF_PATH = join(FIXTURES, 'sample-sde-resume.pdf');

const SAMPLE_RESUME_TEXT = [
  'ZHANG WEI',
  'Seattle, WA | +1 206 555 0100 | zhang.wei@example.com',
  'EDUCATION',
  'New York University, New York, NY',
  'Master of Science in Computer Science, Sep 2023 - Jun 2025, GPA 3.8/4.0',
  'EXPERIENCE',
  'Software Engineering Intern, Contoso Cloud, Jun 2024 - Sep 2024, Seattle',
  '- Built an internal resume parsing service in TypeScript and Node.js, 12k documents/day.',
  '- Reduced p95 latency from 1.8s to 420ms by batching PostgreSQL queries and adding Redis.',
  'Research Assistant, NYU Database Lab, Jan 2024 - Jun 2024',
  '- Implemented a query planner benchmark on PostgreSQL 16.',
  'PROJECTS',
  'Liorvix Job Matcher - TypeScript, Next.js, Supabase, PostgreSQL',
  '- Built a job matching web app with resume upload, ATS rewriting and mock interviews.',
  'SKILLS',
  'TypeScript, JavaScript, Python, SQL, Node.js, React, PostgreSQL, Redis, AWS, Docker',
].join('\n');

const JD_TEXT = `Research Intern, NLP — Meridian
About the role
You will work with our applied NLP team on large language models for enterprise search.

Responsibilities
- Train and fine-tune LLM and transformer models on internal corpora
- Run distributed training experiments and profile GPU memory
- Ship evaluation pipelines with unit testing and CI/CD

Requirements
- Proficiency with Python and PyTorch
- Experience with LLM, prompt engineering and quantization
- Familiarity with PyTorch Distributed and FlashAttention
- Hands-on experience with BERT or RoBERTa
- Strong communication and collaboration skills

Nice to have
- Experience with CUDA and Triton kernels
- Publication record in NLP venues
`;

const MARKETING_JD = `Brand Marketing Manager — Meridian
About the role
We are hiring a Brand Marketing Manager to own our brand positioning and integrated campaigns.

Responsibilities
- Own brand positioning and messaging across paid social, influencer partnerships, and content strategy
- Plan integrated campaigns end to end: audience research, creative briefs, and campaign measurement
- Partner with product marketing on launch campaigns and sales enablement content
- Track campaign performance; report conversion rate and funnel health each month
- Manage relationships with agencies and influencer partners

Requirements
- 4+ years of brand marketing or integrated campaigns experience
- Hands-on ownership of paid social campaigns and influencer partnerships
- Experience with marketing analytics tools and A/B testing
- Strong copywriting and stakeholder management skills

Nice to have
- Familiarity with SEO and email automation
`;

interface Counter { passed: number; failed: number }
const counter: Counter = { passed: 0, failed: 0 };

function check(name: string, fn: () => void | Promise<void>) {
  return Promise.resolve()
    .then(fn)
    .then(() => { counter.passed += 1; })
    .catch((error) => {
      counter.failed += 1;
      console.error(`FAIL ${name}`);
      console.error(error instanceof Error ? error.message : error);
    });
}

function test(name: string, fn: () => void) {
  return check(name, fn);
}

function near(actual: number, expected: number, tolerance: number, message: string) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: expected ~${expected}, got ${actual}`);
}

function dims(diagnosis: AtsDiagnosis): Record<string, number> {
  const result: Record<string, number> = {};
  diagnosis.score.dimensions.forEach((dimension) => { result[dimension.key] = dimension.score; });
  return result;
}

async function lexiconSuite() {
  await test('lexicon: symbol-aware boundaries', () => {
    assert.equal(matchTerm('I write C++ daily', 'C').matched, false, 'C must not match C++');
    assert.equal(matchTerm('I write C code', 'C').matched, true, 'plain C should match');
    assert.equal(matchTerm('I write Go services', 'Go').matched, true);
    assert.equal(matchTerm('Go to market strategy', 'Go').matched, false, 'Go the verb is not Golang');
    assert.equal(matchTerm('a good engineer', 'Go').matched, false, 'Go must not match good');
    assert.equal(matchTerm('Node.js services', 'Node.js').matched, true);
    assert.equal(matchTerm('NodeJS services', 'Node.js').matched, true);
    assert.equal(matchTerm('example.net hosting', '.NET').matched, false, '.NET must not match a domain');
    assert.equal(matchTerm('built with .NET 8', '.NET').matched, true);
    assert.equal(matchTerm('Python 3.11', 'Python').kind, 'version');
    assert.equal(matchTerm('K8s operator', 'Kubernetes').kind, 'alias');
    assert.equal(matchTerm('PyTorch', 'Triton').matched, false);
  });

  await test('lexicon: unheld skills are masked out', () => {
    const masked = maskNonHeldClauses('Eager to learn Kubernetes and interested in Spark. Built services in Python.');
    assert.equal(matchTerm(masked, 'Kubernetes').matched, false, '"eager to learn" is not a claim');
    assert.equal(matchTerm(masked, 'Python').matched, true, 'real claims survive');
  });
}

async function jdKeywordSuite() {
  await test('jd: extracts hard skills with must/nice split', () => {
    const keywords = extractJdKeywords(JD_TEXT);
    const names = keywords.map((item) => item.name);
    ['Python', 'PyTorch', 'LLM', 'BERT', 'RoBERTa', 'Prompt Engineering'].forEach((expected) => {
      assert.ok(names.includes(expected), `expected ${expected} in ${names.join(', ')}`);
    });
    const cuda = keywords.find((item) => item.name === 'CUDA');
    assert.ok(cuda, 'CUDA should be captured from "Experience with CUDA"');
    assert.equal(cuda?.importance, 'nice_to_have', 'CUDA sits under "Nice to have"');
    assert.equal(keywords.find((item) => item.name === 'Python')?.importance, 'must_have');
    assert.ok(keywords.length >= 10 && keywords.length <= 40, `keyword count out of range: ${keywords.length}`);
    assert.ok(!names.includes('Experience'), 'generic words are rejected');
  });

  await test('jd: deterministic order and no duplicates', () => {
    const first = extractJdKeywords(JD_TEXT);
    const second = extractJdKeywords(JD_TEXT);
    assert.deepEqual(first, second, 'same JD must produce the same list');
    const keys = first.map((item) => item.name.toLowerCase());
    assert.equal(new Set(keys).size, keys.length, 'no duplicate keywords');
  });

  await test('jd: empty / tiny text yields nothing', () => {
    assert.deepEqual(extractJdKeywords(''), []);
    assert.deepEqual(extractJdKeywords('Hiring.'), []);
  });

  await test('jd: non-technical roles get frequency fallback keywords', () => {
    const keywords = extractJdKeywords(MARKETING_JD);
    const names = keywords.map((item) => item.name);
    ['paid social', 'integrated campaigns', 'brand positioning'].forEach((expected) => {
      assert.ok(names.includes(expected), `expected ${expected} in ${names.join(', ')}`);
    });
    const paidSocial = keywords.find((item) => item.name === 'paid social');
    assert.equal(paidSocial?.category, 'domain');
    assert.equal(paidSocial?.importance, 'must_have');
    assert.ok(
      !names.some((name) => ['experience', 'skills', 'team', 'manager'].includes(name.toLowerCase())),
      `stopword noise leaked into keywords: ${names.join(', ')}`,
    );
    // "A/B Testing" already covers the concept — no "B testing" fragment.
    assert.ok(!names.some((name) => name.toLowerCase() === 'b testing'), 'fragment of A/B Testing must not be added');
    assert.deepEqual(extractJdKeywords(MARKETING_JD), keywords, 'fallback must stay deterministic');
  });

  await test('jd: frequency fallback stays off when curated passes already cover the JD', () => {
    const withNoise = extractJdKeywords(`${JD_TEXT}\n- Own camera angles review\n- Run camera angles checks\n`);
    const names = withNoise.map((item) => item.name);
    assert.ok(!names.includes('camera angles'), 'technical JD keeps the curated keyword scale');
  });
}

async function corpusSuite() {
  await test('corpus: sections and entries', () => {
    const corpus = buildResumeCorpus({ parsedContent: SAMPLE_RESUME_TEXT });
    const keys = corpus.sections.map((section) => section.key);
    ['education', 'experience', 'projects', 'skills'].forEach((key) => {
      assert.ok(keys.includes(key as never), `missing section ${key}`);
    });
    const experience = corpus.entries.filter((entry) => entry.section === 'experience');
    assert.ok(experience.length >= 2, `expected 2 experience entries, got ${experience.length}`);
    const bullets = experience.flatMap((entry) => entry.bullets);
    assert.ok(bullets.some((bullet) => bullet.includes('p95 latency')), 'bullets parsed');
    assert.equal(corpus.headingCount >= 3, true, 'headings detected');
  });

  await test('corpus: structured profile entries win over text parsing', () => {
    const corpus = buildResumeCorpus({
      parsedContent: 'EXPERIENCE\n- something vague',
      profile: {
        workExperience: [{ role: 'ML Intern', company: 'Meridian', startDate: '2024-06', endDate: '2024-09', highlights: ['Trained a 7B LLM with LoRA'] }],
      },
    });
    const entries = corpus.entries.filter((entry) => entry.section === 'experience');
    assert.equal(entries.length, 1);
    assert.equal(entries[0].heading.includes('Meridian'), true);
    assert.equal(entries[0].bullets[0].includes('LoRA'), true);
  });

  await test('corpus: structuredData recovers experience when parsedContent is single-line', () => {
    const singleLine = 'ALEX CHEN EDUCATION NYU EXPERIENCE Software Intern Northstar Reduced latency by 50%';
    const corpus = buildResumeCorpus({
      parsedContent: singleLine,
      structuredData: {
        name: 'Alex Chen',
        experience: [{
          title: 'Software Engineering Intern',
          company: 'Northstar Commerce',
          period: 'May 2024 - Aug 2024',
          highlights: ['Reduced p95 latency from 420 ms to 185 ms by adding Redis caching.'],
        }],
        projects: [{
          name: 'Campus Marketplace',
          role: 'Developer',
          description: 'TypeScript, Node.js, PostgreSQL',
          highlights: ['Kept search responses below 250 ms across a 50K-listing dataset.'],
        }],
      },
    });
    assert.equal(corpus.entries.filter((entry) => entry.section === 'experience').length, 1);
    assert.equal(corpus.entries.filter((entry) => entry.section === 'projects').length, 1);
    const impact = analyzeImpact(corpus.entries);
    assert.equal(impact.bulletCount, 2);
    assert.equal(impact.quantifiedCount, 2);
  });
}

async function keywordMatchSuite() {
  await test('keywords: coverage + missing', () => {
    const corpus = buildResumeCorpus({ parsedContent: SAMPLE_RESUME_TEXT });
    const keywords = extractJdKeywords(JD_TEXT);
    const report = matchKeywords(corpus, keywords);
    const hitNames = report.hard.matched.map((item) => item.name);
    const missNames = report.hard.missing.map((item) => item.name);
    assert.ok(hitNames.includes('Python'), `Python should match: ${hitNames.join(', ')}`);
    assert.ok(hitNames.includes('PyTorch') === false, 'PyTorch is not in this resume');
    assert.ok(missNames.includes('PyTorch'), 'PyTorch should be missing');
    assert.ok(report.coverage > 0 && report.coverage < 100, `coverage out of range: ${report.coverage}`);
    assert.equal(report.hard.matchedCount + report.hard.missingCount, report.hard.total);
  });

  await test('keywords: skills-only hits are reported', () => {
    const corpus = buildResumeCorpus({ parsedContent: SAMPLE_RESUME_TEXT });
    const report = matchKeywords(corpus, [
      { name: 'Docker', category: 'tool', importance: 'must_have' },
      { name: 'PostgreSQL', category: 'tool', importance: 'must_have' },
    ]);
    const listed = listedOnlyKeywords(report).map((item) => item.name);
    assert.ok(listed.includes('Docker'), 'Docker only appears in the skills line');
    assert.ok(!listed.includes('PostgreSQL'), 'PostgreSQL appears in experience bullets');
  });

  await test('keywords: curated names keep the same scale', () => {
    const curated = keywordsFromNames(['Python', 'LLM', 'python']);
    assert.equal(curated.length, 2, 'duplicates collapse');
    assert.equal(curated.every((item) => item.importance === 'must_have'), true);
  });
}

async function impactSuite() {
  await test('impact: weak openers and missing metrics', () => {
    const report = analyzeImpact([{
      section: 'experience',
      heading: 'Meridian — Research Intern',
      bullets: [
        'Responsible for training NLP models on research datasets.',
        'Reduced VRAM footprint by 34% with LoRA and DeepSpeed.',
      ],
    }]);
    assert.equal(report.bulletCount, 2);
    assert.equal(report.quantifiedCount, 1);
    const kinds = report.issues.map((issue) => issue.kind);
    assert.ok(kinds.includes('no_metric'), 'first bullet has no number');
    assert.ok(kinds.includes('weak_opener'), 'first bullet starts with "Responsible for"');
    assert.equal(report.issues.every((issue) => issue.id.startsWith('impact-')), true);
    assert.ok(report.score > 0 && report.score < 100, `impact score out of range: ${report.score}`);
  });

  await test('impact: vague wording is flagged', () => {
    const report = analyzeImpact([{
      section: 'projects', heading: 'Campus app', bullets: ['Helped various teams improve processes.'],
    }]);
    const kinds = report.issues.map((issue) => issue.kind);
    assert.ok(kinds.includes('vague'), `expected vague, got ${kinds.join(', ')}`);
  });

  await test('impact: recognises modified engineering metrics without counting versions', () => {
    const report = analyzeImpact([{
      section: 'experience',
      heading: 'Northstar — SWE Intern',
      bullets: [
        'Implemented 8 REST endpoints used by 3 internal services.',
        'Added 35+ unit and integration tests with JUnit and Testcontainers.',
        'Sustained 1,000 simulated task submissions per minute with retry handling.',
        'Developed search APIs for a 4-person course team.',
        'Implemented a query planner benchmark on PostgreSQL 16 in Sep 2024.',
      ],
    }]);
    assert.equal(report.bulletCount, 5);
    assert.equal(report.quantifiedCount, 4, `expected 4 quantified bullets, got ${report.quantifiedCount}`);
    const unquantified = report.issues.filter((issue) => issue.kind === 'no_metric').map((issue) => issue.text);
    assert.equal(unquantified.length, 1);
    assert.ok(unquantified[0].includes('PostgreSQL 16'), `only PostgreSQL 16 bullet should lack metric: ${unquantified[0]}`);
  });
}

async function formatSuite() {
  await test('format: detects file type from name and magic bytes', () => {
    assert.equal(detectFileType('cv.pdf'), 'pdf');
    assert.equal(detectFileType('cv.docx'), 'docx');
    assert.equal(detectFileType('cv.txt'), 'txt');
    assert.equal(detectFileType('cv', new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])), 'pdf');
    assert.equal(detectFileType('cv', new Uint8Array([0x50, 0x4b, 0x03, 0x04])), 'docx');
  });

  await test('format: real PDF geometry (page count, extractable text, single column)', async () => {
    const warnings: string[] = [];
    const buffer = readFileSync(PDF_PATH);
    const report = await analyzeFormat({
      buffer: new Uint8Array(buffer),
      fileName: 'sample-sde-resume.pdf',
      parsedText: SAMPLE_RESUME_TEXT,
      headingCount: 4,
      careerStage: 'senior',
      warnings,
    });
    assert.equal(report.file?.pages, 1, 'sample PDF is one page');
    const extractable = report.checks.find((item) => item.key === 'text_extractable');
    assert.equal(extractable?.status, 'pass', `expected pass, got ${extractable?.status}: ${extractable?.detail}`);
    const layout = report.checks.find((item) => item.key === 'layout_columns');
    assert.equal(layout?.status, 'pass', `sample is single column: ${layout?.detail}`);
    assert.equal(report.checks.length, 5);
    assert.ok(report.score > 60, `format score should reflect a clean file, got ${report.score}`);
    assert.deepEqual(warnings, [], `no degradation warnings expected: ${warnings.join('; ')}`);
    assert.equal(report.file?.sizeBytes, buffer.byteLength, 'PDF buffer must not be detached during parsing');
  });

  await test('format: PDF parsing succeeds on Node 20 runtimes without global Iterator', async () => {
    const g = globalThis as Record<string, unknown>;
    const savedIterator = g.Iterator;
    const savedGetBuiltin = (process as unknown as Record<string, unknown>).getBuiltinModule;
    delete g.Iterator;
    delete (process as unknown as Record<string, unknown>).getBuiltinModule;
    try {
      const warnings: string[] = [];
      const buffer = readFileSync(PDF_PATH);
      const report = await analyzeFormat({
        buffer: new Uint8Array(buffer),
        fileName: 'sample-sde-resume.pdf',
        parsedText: SAMPLE_RESUME_TEXT,
        headingCount: 4,
        careerStage: 'senior',
        warnings,
      });
      assert.equal(report.file?.pages, 1, 'PDF must parse without global Iterator');
      assert.equal(warnings.length, 0, `unexpected Node 20 degradation warnings: ${warnings.join('; ')}`);
    } finally {
      if (savedIterator !== undefined) g.Iterator = savedIterator;
      if (savedGetBuiltin !== undefined) (process as unknown as Record<string, unknown>).getBuiltinModule = savedGetBuiltin;
    }
  });

  await test('format: unreadable file degrades honestly instead of passing', async () => {
    const warnings: string[] = [];
    const report = await analyzeFormat({
      buffer: null,
      fileName: 'photo-resume.pdf',
      parsedText: SAMPLE_RESUME_TEXT,
      headingCount: 4,
      careerStage: 'junior',
      warnings,
    });
    const extractable = report.checks.find((item) => item.key === 'text_extractable');
    assert.equal(extractable?.status, 'warn', 'must not claim a pass without the bytes');
    assert.equal(warnings.length, 1, 'degradation must be reported to the user');
  });
}

async function scoreSuite() {
  await test('score: applied weights renormalise to 1', async () => {
    const diagnosis = await diagnoseResume({
      resume: { id: 1, fileName: 'sample-sde-resume.pdf', parsedContent: SAMPLE_RESUME_TEXT, profile: {}, userInfo: {} },
      target: { jobId: null, position: 'Research Intern, NLP', company: 'Meridian', region: 'us', jdContent: JD_TEXT },
      buffer: new Uint8Array(readFileSync(PDF_PATH)),
    });
    const total = diagnosis.score.dimensions
      .filter((dimension) => dimension.applied)
      .reduce((sum, dimension) => sum + dimension.weight, 0);
    near(total, 1, 0.02, 'weights of applied dimensions');
    assert.equal(diagnosis.score.dimensions.length, 6, 'six dimensions, always');
    assert.equal(diagnosis.score.dimensions.every((dimension) => dimension.applied === (dimension.weight > 0)), true);
    assert.ok(diagnosis.score.overall >= 0 && diagnosis.score.overall <= 100);
    assert.ok(['pass', 'risk', 'fail'].includes(diagnosis.score.grade));
  });

  await test('score: same input twice gives the identical score', async () => {
    const run = () => diagnoseResume({
      resume: { id: 1, fileName: 'sample-sde-resume.pdf', parsedContent: SAMPLE_RESUME_TEXT, profile: {}, userInfo: {} },
      target: { jobId: null, position: 'Research Intern, NLP', company: 'Meridian', region: 'us', jdContent: JD_TEXT },
      buffer: null,
    });
    const first = await run();
    const second = await run();
    assert.equal(first.score.overall, second.score.overall);
    assert.deepEqual(dims(first), dims(second));
  });

  await test('score: no JD drops the keyword dimension instead of scoring 0', async () => {
    const diagnosis = await diagnoseResume({
      resume: { id: 1, fileName: 'sample-sde-resume.pdf', parsedContent: SAMPLE_RESUME_TEXT, profile: {}, userInfo: {} },
      target: { jobId: null, position: 'Software Engineer', company: '', region: 'us', jdContent: '' },
      buffer: null,
    });
    const keywords = diagnosis.score.dimensions.find((dimension) => dimension.key === 'keywords');
    assert.equal(keywords?.applied, false, 'keyword dimension must be dropped without a JD');
    assert.equal(keywords?.weight, 0);
  });
}

async function verificationSuite() {
  await test('verify: invented numbers are caught', () => {
    const fresh = findNewNumbers('Reduced latency by 30% and cut cost by half.', 'Reduced latency by 42% and cut cost by 30%.');
    assert.deepEqual(fresh, ['42']);
  });

  await test('verify: numbers that exist in the original pass', () => {
    const result = verifyChanges(
      'Reduced p95 latency from 1.8s to 420ms.',
      [{ id: 'change-1', after: 'Reduced p95 latency from 1.8s to 420ms by batching queries.', evidence: 'Reduced p95 latency from 1.8s to 420ms.' }],
      [],
    );
    assert.equal(result.flaggedCount, 0, JSON.stringify(result.flagged));
  });

  await test('verify: unsupported skill claims are flagged', () => {
    const result = verifyChanges(
      'Built services in Python.',
      [{ id: 'change-2', after: 'Built Kubernetes operators in Python.', evidence: 'Built services in Python.', jdKeywords: ['Kubernetes'] }],
      [{ name: 'Kubernetes', category: 'tool', importance: 'must_have' }],
    );
    const kinds = result.flagged.map((item) => item.kind);
    assert.ok(kinds.includes('unsupported_skill'), JSON.stringify(result.flagged));
  });

  await test('verify: fabricated evidence is flagged', () => {
    const result = verifyChanges(
      'Trained NLP models.',
      [{ id: 'change-3', after: 'Trained NLP models at scale.', evidence: 'this sentence is not in the resume' }],
      [],
    );
    assert.ok(result.flagged.some((item) => item.kind === 'empty_evidence'));
  });

  await test('verify: invented work-authorization facts are flagged', () => {
    const result = verifyChanges(
      'Seattle, WA | +1 206 555 0100 | zhang.wei@example.com',
      [{
        id: 'change-4',
        after: 'Seattle, WA | +1 206 555 0100 | zhang.wei@example.com | Visa: F-1 OPT/CPT',
        evidence: 'Seattle, WA | +1 206 555 0100 | zhang.wei@example.com',
      }],
      [],
    );
    const kinds = result.flagged.map((item) => item.kind);
    assert.ok(kinds.includes('unsupported_fact'), JSON.stringify(result.flagged));
  });

  await test('verify: work authorization already stated is not flagged', () => {
    const original = 'Status: F-1 OPT, will need H-1B sponsorship in 2026.';
    const result = verifyChanges(original, [{
      id: 'change-5',
      after: 'Status: F-1 OPT, will need H-1B sponsorship in 2026.',
      evidence: 'Status: F-1 OPT',
    }], []);
    assert.equal(result.flagged.some((item) => item.kind === 'unsupported_fact'), false, JSON.stringify(result.flagged));
  });
}

async function comparisonSuite() {
  await test('comparison: after-score uses the same keyword scale', async () => {
    const before = await diagnoseResume({
      resume: { id: 1, fileName: 'sample-sde-resume.pdf', parsedContent: SAMPLE_RESUME_TEXT, profile: {}, userInfo: {} },
      target: { jobId: null, position: 'Research Intern, NLP', company: 'Meridian', region: 'us', jdContent: JD_TEXT },
      buffer: new Uint8Array(readFileSync(PDF_PATH)),
    });
    const after = diagnoseGenerated({
      resumeData: {
        name: 'ZHANG WEI',
        contact: { email: 'zhang.wei@example.com', phone: '+1 206 555 0100' },
        summary: 'NLP engineer with LLM fine-tuning experience.',
        skills: ['Python', 'PyTorch', 'LLM', 'LoRA', 'PostgreSQL', 'Redis'],
        experience: [{
          title: 'Software Engineering Intern',
          company: 'Contoso Cloud',
          period: 'Jun 2024 - Sep 2024',
          highlights: [
            'Fine-tuned a 7B LLM with LoRA and DeepSpeed, cutting VRAM footprint by 34%.',
            'Reduced p95 latency from 1.8s to 420ms by batching PostgreSQL queries and adding Redis.',
          ],
        }],
        education: [{ degree: 'Master of Science in Computer Science', school: 'New York University', period: '2023 - 2025' }],
      },
      target: { jobId: null, position: 'Research Intern, NLP', company: 'Meridian', region: 'us', jdContent: JD_TEXT },
      keywords: before.jdKeywords,
      format: before.format,
    });
    assert.deepEqual(after.jdKeywords, before.jdKeywords, 'the scale must not change between runs');
    assert.ok(after.keywords.hard.matchedCount > before.keywords.hard.matchedCount, 'the rewrite adds PyTorch/LLM');
    assert.equal(after.impact.quantifiedCount, after.impact.bulletCount, 'every rewritten bullet keeps a number');
    assert.ok(after.impact.score >= 70, `rewrite impact score too low: ${after.impact.score}`);
    assert.ok(after.score.dimensions.filter((dimension) => dimension.applied).length >= 4);
  });

  await test('comparison: same-scale alignment prevents Simpson paradox when before drops dimensions', () => {
    const makeScore = (overall: number, dimsList: AtsScore['dimensions']): AtsScore => ({
      overall, grade: 'pass', label: '可投递', verdict: '', primaryReason: null, dimensions: dimsList,
    });
    const before = makeScore(94, [
      { key: 'ats', label: '格式解析', labelEn: 'ATS Formatting', score: 84, weight: 0.31, applied: true, note: '' },
      { key: 'keywords', label: '关键词匹配', labelEn: 'Keyword Match', score: 100, weight: 0.48, applied: true, note: '' },
      { key: 'experience', label: '经历相关度', labelEn: 'Experience Relevance', score: 0, weight: 0, applied: false, note: '' },
      { key: 'evidence', label: '成果量化', labelEn: 'Impact Quantification', score: 0, weight: 0, applied: false, note: '' },
      { key: 'region', label: '地区适配', labelEn: 'Region Fit', score: 100, weight: 0.14, applied: true, note: '' },
      { key: 'profile_fit', label: '画像契合', labelEn: 'Profile Fit', score: 90, weight: 0.07, applied: true, note: '' },
    ]);
    const after = makeScore(89, [
      { key: 'ats', label: '格式解析', labelEn: 'ATS Formatting', score: 84, weight: 0.18, applied: true, note: '' },
      { key: 'keywords', label: '关键词匹配', labelEn: 'Keyword Match', score: 100, weight: 0.28, applied: true, note: '' },
      { key: 'experience', label: '经历相关度', labelEn: 'Experience Relevance', score: 100, weight: 0.24, applied: true, note: '' },
      { key: 'evidence', label: '成果量化', labelEn: 'Impact Quantification', score: 57, weight: 0.18, applied: true, note: '' },
      { key: 'region', label: '地区适配', labelEn: 'Region Fit', score: 100, weight: 0.08, applied: true, note: '' },
      { key: 'profile_fit', label: '画像契合', labelEn: 'Profile Fit', score: 90, weight: 0.04, applied: true, note: '' },
    ]);
    const cmp = comparisonFromScores(before, after, 'senior');
    assert.equal(cmp.original.match_score, 55, 'before must be weighted over the same 6 active dimensions');
    assert.equal(cmp.optimized.match_score, 89);
    assert.ok(cmp.optimized.match_score >= cmp.original.match_score, 'overall must never drop when every sub-score improves or holds');
    assert.ok(cmp.summary.includes('55 → 89 (+34)'), `unexpected EN summary: ${cmp.summary}`);
    const cmpZh = comparisonFromScores(before, after, 'senior', 'zh-CN');
    assert.ok(cmpZh.summary.includes('55 → 89（+34）'), `unexpected zh-CN summary: ${cmpZh.summary}`);
    const cmpTw = comparisonFromScores(before, after, 'senior', 'zh-TW');
    assert.ok(cmpTw.summary.includes('ATS 總分 55 → 89（+34）'), `unexpected zh-TW summary: ${cmpTw.summary}`);
  });

  await test('comparison: declined dimensions are reported honestly in summary and key_changes', () => {
    const makeScore = (overall: number, evidenceScore: number): AtsScore => ({
      overall,
      grade: 'pass',
      label: '可投递',
      verdict: '',
      primaryReason: null,
      dimensions: [
        { key: 'ats', label: '格式解析', labelEn: 'ATS Formatting', score: 84, weight: 0.18, applied: true, note: '' },
        { key: 'keywords', label: '关键词匹配', labelEn: 'Keyword Match', score: 100, weight: 0.28, applied: true, note: '' },
        { key: 'experience', label: '经历相关度', labelEn: 'Experience Relevance', score: 100, weight: 0.24, applied: true, note: '' },
        { key: 'evidence', label: '成果量化', labelEn: 'Impact Quantification', score: evidenceScore, weight: 0.18, applied: true, note: '' },
        { key: 'region', label: '地区适配', labelEn: 'Region Fit', score: 100, weight: 0.08, applied: true, note: '' },
        { key: 'profile_fit', label: '画像契合', labelEn: 'Profile Fit', score: 90, weight: 0.04, applied: true, note: '' },
      ],
    });
    const cmp = comparisonFromScores(makeScore(92, 74), makeScore(89, 57), 'senior');
    assert.equal(cmp.original.match_score, 92);
    assert.equal(cmp.optimized.match_score, 89);
    assert.ok(cmp.summary.includes('Impact Quantification -17'), `declined dimension must appear in EN summary: ${cmp.summary}`);
    assert.ok(cmp.key_changes.includes('Impact Quantification -17'), `declined dimension must appear in EN key_changes: ${cmp.key_changes.join(', ')}`);
    const cmpZh = comparisonFromScores(makeScore(92, 74), makeScore(89, 57), 'senior', 'zh-CN');
    assert.ok(cmpZh.summary.includes('主要下滑在成果量化 -17'), `declined dimension must appear in zh-CN summary: ${cmpZh.summary}`);
    assert.ok(cmpZh.key_changes.includes('成果量化 -17'), `declined dimension must appear in zh-CN key_changes: ${cmpZh.key_changes.join(', ')}`);
  });
}

async function renderSuite() {
  await test('render: markdown keeps every section', () => {
    const markdown = resumeToMarkdown({
      name: 'ZHANG WEI',
      contact: { email: 'a@b.com' },
      skills: ['Python', 'PyTorch'],
      experience: [{ title: 'Intern', company: 'Contoso', highlights: ['Built a service, 12k docs/day.'] }],
    });
    assert.ok(markdown.startsWith('# ZHANG WEI'));
    assert.ok(markdown.includes('## Skills'));
    assert.ok(markdown.includes('- Built a service, 12k docs/day.'));
  });

  await test('render: DOCX survives a round-trip through the reader', async () => {
    const data = {
      name: 'ZHANG WEI',
      contact: { email: 'zhang.wei@example.com', phone: '+1 206 555 0100', location: 'Seattle, WA' },
      summary: 'NLP engineer focused on LLM fine-tuning.',
      skills: ['Python', 'PyTorch', 'LLM'],
      experience: [{
        title: 'Software Engineering Intern',
        company: 'Contoso Cloud',
        period: 'Jun 2024 - Sep 2024',
        highlights: ['Reduced p95 latency from 1.8s to 420ms.', 'Raised test coverage from 55% to 82%.'],
      }],
      education: [{ degree: 'MSc Computer Science', school: 'New York University', period: '2023 - 2025' }],
      certifications: ['AWS Certified Solutions Architect'],
    };
    const buffer = await resumeToDocx(data);
    const parsed = readDocxContent(new Uint8Array(buffer));
    assert.ok(parsed, 'exported DOCX must be a readable zip container');
    const text = parsed.text;
    [
      'ZHANG WEI', 'zhang.wei@example.com', 'Python, PyTorch, LLM',
      'Reduced p95 latency from 1.8s to 420ms.', 'Raised test coverage from 55% to 82%.',
      'EXPERIENCE', 'EDUCATION', 'CERTIFICATIONS', 'AWS Certified Solutions Architect',
    ].forEach((needle) => {
      assert.ok(text.includes(needle), `mammoth round-trip lost: ${needle}`);
    });
    assert.equal(parsed.tables, 0, 'the export must not use tables');
    assert.equal(parsed.hasImages, false, 'the export must not embed images');
    assert.equal(parsed.paragraphs.length >= 6, true, 'paragraph structure is preserved');
  });

  await test('render: export file name is safe', () => {
    assert.equal(safeExportName('Meridian — Research Intern, NLP'), 'Meridian-Research-Intern-NLP');
    assert.equal(safeExportName(''), 'resume-ats');
  });

  await test('upload: exported DOCX is readable by the resume import path', async () => {
    const buffer = await resumeToDocx({
      name: 'ZHANG WEI',
      contact: { email: 'zhang.wei@example.com' },
      summary: 'NLP engineer focused on LLM fine-tuning.',
      skills: ['Python', 'PyTorch'],
      experience: [{
        title: 'Software Engineering Intern',
        company: 'Contoso Cloud',
        highlights: ['Reduced p95 latency from 1.8s to 420ms.'],
      }],
    });
    const extracted = await extractTextFromResumeFile(buffer, { fileName: 'ats-export.docx' });
    assert.ok(extracted.text.includes('ZHANG WEI'), 'DOCX upload lost the candidate name');
    assert.ok(
      extracted.text.includes('Reduced p95 latency from 1.8s to 420ms.'),
      'DOCX upload lost an experience bullet',
    );
  });

  await test('contract: parseOptimizedResume converts JSON-serialized change_items into plain text', () => {
    const rawProjectsJson = JSON.stringify([
      {
        name: 'Campus Marketplace',
        role: 'Full Stack Developer',
        period: 'Sep 2024 – Dec 2024',
        description: 'Built marketplace with TypeScript, Node.js, PostgreSQL.',
        highlights: ['Kept search responses below 250 ms across 50K listings.'],
      },
    ]);
    assert.equal(normalizeChangeItemText('["TypeScript","Node.js","PostgreSQL"]'), 'TypeScript, Node.js, PostgreSQL');
    const parsed = parseOptimizedResume(JSON.stringify({
      name: 'David Chen',
      change_items: [{
        id: 'c-1',
        section: 'projects',
        title: 'Reorder projects',
        before: '',
        after: rawProjectsJson,
        rationale: 'Highlight relevant stack',
        evidence: 'Campus Marketplace',
        jd_keywords: ['TypeScript'],
      }],
    }));
    const after = parsed.change_items[0]?.after || '';
    assert.ok(after.includes('Campus Marketplace · Full Stack Developer'), `expected formatted heading, got: ${after}`);
    assert.ok(after.includes('- Kept search responses below 250 ms'), `expected formatted bullet, got: ${after}`);
    assert.ok(!after.includes('[{"name":'), 'raw JSON syntax must not survive normalization');
  });
}

async function a6RegressionSuite() {
  await test('a6: weaving skills-list keywords into experience bullets and aligning aliases raises keywordScore', () => {
    const jds = [
      { name: 'Kubernetes', category: 'tool' as const, importance: 'must_have' as const },
      { name: 'Docker', category: 'tool' as const, importance: 'must_have' as const },
    ];
    const listedOnly = buildResumeCorpus({
      parsedContent: 'SUMMARY\nWorked with K8s.\nSKILLS\nK8s, Docker\nEXPERIENCE\nSWE Intern, CloudCo\n- Built internal services.',
    });
    const wovenAndAligned = buildResumeCorpus({
      parsedContent: 'SUMMARY\nWorked with K8s.\nSKILLS\nKubernetes, Docker\nEXPERIENCE\nSWE Intern, CloudCo\n- Built internal services deployed on Kubernetes with Docker containers.',
    });
    const beforeRep = matchKeywords(listedOnly, jds);
    const afterRep = matchKeywords(wovenAndAligned, jds);
    const k8sAfter = afterRep.hard.matched.find((item) => item.name === 'Kubernetes');
    assert.equal(k8sAfter?.matchKind, 'exact', 'later exact match in experience must not be masked by summary alias');
    assert.ok(k8sAfter?.sections.includes('experience'), 'experience section must be recorded');
    assert.ok(keywordScore(afterRep) > keywordScore(beforeRep), `expected woven score > listed-only: ${keywordScore(beforeRep)} -> ${keywordScore(afterRep)}`);
  });

  await test('a6: Chinese strong openers raise impact score and baselineBulletCount prevents denominator penalty', () => {
    const weakZh = analyzeImpact([{
      section: 'experience',
      heading: '字节跳动 · 后端实习生',
      bullets: [
        '负责订单微服务接口开发与日常维护工作。',
        '参与缓存改造，接口延迟降低 35%。',
      ],
    }], 'zh-CN');
    const strongZh = analyzeImpact([{
      section: 'experience',
      heading: '字节跳动 · 后端实习生',
      bullets: [
        '主导订单高并发微服务接口设计与研发落地。',
        '构建多级架构支撑核心交易链路稳定运行。',
        '优化 Redis 缓存策略，接口延迟降低 35%。',
      ],
    }], 'zh-CN', { baselineBulletCount: weakZh.bulletCount });
    assert.ok(strongZh.strongOpenerCount >= 2, `expected Chinese strong openers, got ${strongZh.strongOpenerCount}`);
    assert.ok(strongZh.score > weakZh.score, `Chinese rewrite with extra truthful bullet must raise impact score: ${weakZh.score} -> ${strongZh.score}`);
  });

  await test('a6: HTML / escaped-HTML JDs are cleaned and credentials (CFA/CPA/PMP) are extracted', () => {
    const htmlJd = '&lt;div class="job-body" style="color:#333"&gt;&lt;h3&gt;Requirements&lt;/h3&gt;&lt;ul&gt;'
      + '&lt;li&gt;CFA or CPA required; strong Financial Modeling and Valuation.&lt;/li&gt;'
      + '&lt;li&gt;span class style href nbsp span class style href nbsp.&lt;/li&gt;&lt;/ul&gt;&lt;/div&gt;';
    const kws = extractJdKeywords(htmlJd);
    const names = kws.map((k) => k.name.toLowerCase());
    assert.ok(names.includes('cfa') && names.includes('cpa'), `credentials should be extracted: ${names.join(', ')}`);
    ['span', 'class', 'style', 'href', 'nbsp', 'div'].forEach((junk) => {
      assert.ok(!names.includes(junk), `HTML token "${junk}" leaked into keywords: ${names.join(', ')}`);
    });
  });

  await test('a6: export-ready single-column format upgrades multi-column/table warnings without downgrading passes', () => {
    const degradedFormat = {
      score: 64,
      checks: [
        { key: 'text_extractable', label: 'Text extractability', status: 'warn' as const, detail: 'degraded' },
        { key: 'layout_columns', label: 'Columns & tables', status: 'warn' as const, detail: 'multi-column detected' },
        { key: 'heading_hierarchy', label: 'Section headings', status: 'fail' as const, detail: 'none' },
        { key: 'contact_block', label: 'Contact details', status: 'pass' as const, detail: 'ok' },
        { key: 'file_pages', label: 'Page length', status: 'pass' as const, detail: '1 page' },
      ],
      file: { name: 'two-col.pdf', type: 'pdf' as const, sizeBytes: 4096, pages: 1 },
    };
    const after = diagnoseGenerated({
      resumeData: {
        name: 'ZHANG WEI',
        contact: { email: 'zhang@example.com', phone: '+1 206 555 0100' },
        summary: 'Backend software engineer experienced in distributed Go and PostgreSQL services across cloud workloads.',
        skills: ['Go', 'PostgreSQL', 'Docker', 'Kubernetes'],
        experience: [{ title: 'SWE Intern', company: 'CloudCo', highlights: ['Built Go microservices handling 12k requests/sec.'] }],
        education: [{ degree: 'M.S. CS', school: 'NYU', period: '2025' }],
      },
      target: { position: 'Backend Engineer', company: 'Stripe', region: 'us', jdContent: 'Requirements: Go, PostgreSQL, Docker.' },
      keywords: [{ name: 'Go', category: 'tool', importance: 'must_have' }],
      format: degradedFormat,
    });
    assert.ok(after.format.score > degradedFormat.score, `expected format upgrade: ${degradedFormat.score} -> ${after.format.score}`);
    assert.equal(after.format.checks.find((c) => c.key === 'layout_columns')?.status, 'pass');
    assert.equal(after.format.checks.find((c) => c.key === 'heading_hierarchy')?.status, 'pass');
  });

  await test('a6: verifyChanges accepts ellipsis/line-wrapped evidence, word numbers, and grounded phrase roots', () => {
    const original = 'Built three distributed services and trained transformer models on internal datasets, reducing latency by 25%.';
    const res = verifyChanges(
      original,
      [{
        id: 'c-ok',
        after: 'Built 3 services for distributed training of transformer models, reducing latency by 25%.',
        evidence: 'Built three distributed services ... reducing latency by 25%',
        jdKeywords: ['Distributed Training'],
      }],
      [{ name: 'Distributed Training', category: 'method', importance: 'must_have' }],
    );
    assert.equal(res.flaggedCount, 0, `expected grounded rewrite to pass verification: ${JSON.stringify(res.flagged)}`);
  });

  await test('a6: composeReviewedResume is section-isolated and guardOptimizedResume prevents score regression', async () => {
    const base = {
      name: 'Alex',
      contact: { email: 'alex@example.com', phone: '+1 206 555 0199', location: 'US', linkedin: '' },
      summary: 'Software engineer at Google working on search.',
      skills: ['Python', 'Go'],
      experience: [{ title: 'SWE Intern', company: 'Google', location: 'CA', period: '2025', highlights: ['Improved Goal conversion by 20% in Python.'] }],
      education: [{ degree: 'B.S. CS', school: 'UW', major: 'CS', period: '2025', gpa: '3.9' }],
      projects: [],
      certifications: [],
    };
    // Skipping a skills addition "Go" must NOT corrupt "Google" or "Goal" in summary/experience.
    const composed = composeReviewedResume(
      base,
      [{ id: 'sk-1', section: 'skills', before: '', after: 'Go' }],
      new Set(),
      { ...base, skills: ['Python'] },
    );
    assert.deepEqual(composed.skills, ['Python']);
    assert.ok(composed.summary.includes('Google'), `summary corrupted: ${composed.summary}`);
    assert.equal(composed.experience[0].company, 'Google');
    assert.ok(composed.experience[0].highlights[0].includes('Goal'), `highlight corrupted: ${composed.experience[0].highlights[0]}`);

    // Non-regression guard: if LLM dropped an original matched JD skill ("PostgreSQL") and wrote a
    // bad change item that deleted the only metric ("20%"), guard restores PostgreSQL and flags the regressing item.
    const origText = 'Alex\nalex@example.com | +1 206 555 0199\nEXPERIENCE\nSWE Intern, Google\n- Improved query latency by 20% using Python and PostgreSQL.\nSKILLS\nPython, PostgreSQL';
    const target = { jobId: null, position: 'Backend Engineer', company: 'Stripe', region: 'us', jdContent: 'Requirements: Python, PostgreSQL, Redis. Strong backend engineering.' };
    const beforeDiag = await diagnoseResume({
      resume: { id: 1, fileName: 'cv.txt', parsedContent: origText, profile: {}, userInfo: {} },
      target,
      buffer: new TextEncoder().encode(origText),
    });
    const guarded = guardOptimizedResume({
      originalData: {
        ...base,
        skills: ['Python', 'PostgreSQL'],
        experience: [{ title: 'SWE Intern', company: 'Google', location: 'CA', period: '2025', highlights: ['Improved query latency by 20% using Python and PostgreSQL.'] }],
      },
      resumeData: {
        ...base,
        skills: ['Python'], // LLM accidentally omitted PostgreSQL!
        experience: [{ title: 'SWE Intern', company: 'Google', location: 'CA', period: '2025', highlights: ['Worked on backend queries.'] }], // Bad rewrite lost metric & keywords!
      },
      changeItems: [{
        id: 'bad-1',
        section: 'experience',
        title: 'Simplify bullet',
        before: 'Improved query latency by 20% using Python and PostgreSQL.',
        after: 'Worked on backend queries.',
        rationale: 'Shorten',
        evidence: 'Improved query latency by 20%',
        jd_keywords: [],
        status: 'pending',
      }],
      verification: { flaggedCount: 0, flagged: [], engineVersion: '1.0' },
      beforeDiagnosis: beforeDiag,
      target,
    });
    assert.ok(guarded.resumeData.skills.includes('PostgreSQL'), 'dropped JD skill must be restored');
    assert.ok(guarded.verification.flagged.some((f) => f.changeId === 'bad-1'), 'score-lowering rewrite must be flagged');
    assert.ok(
      guarded.defaultComparison.optimized.match_score >= guarded.defaultComparison.original.match_score,
      `default score must not regress: ${guarded.defaultComparison.original.match_score} -> ${guarded.defaultComparison.optimized.match_score}`,
    );
  });

  await test('a6-1: language purity strips Chinese parser leaks and flags CJK in English rewrites', () => {
    const polluted = {
      name: 'Maggie Wang',
      contact: { email: 'maggie@nyu.edu', phone: '+1 917-555-0100', location: '美国', linkedin: '' },
      summary: '',
      skills: ['Python', 'SQL', '机器学习'],
      experience: [{
        title: 'Data Science Intern',
        company: 'BlackRock',
        location: '纽约',
        period: 'Jun 2025 - 至今',
        highlights: ['Built Python ETL pipeline processing 1.2M records/day.'],
      }],
      education: [{ degree: '硕士', school: 'New York University', major: 'Data Science', period: '2024 - 2026', gpa: '3.9' }],
      projects: [],
      certifications: [],
    };
    const cleaned = sanitizeResumeForLanguage(polluted, 'en', 'Maggie Wang New York University B.S. Data Science Python SQL BlackRock');
    assert.equal(containsUnexpectedCjk(JSON.stringify(cleaned)), false, `Chinese leaked after sanitize: ${JSON.stringify(cleaned)}`);
    assert.equal(cleaned.contact.location, '', 'Chinese region "美国" must be scrubbed');
    assert.equal(cleaned.experience[0].period, 'Jun 2025 - Present', '"至今" should normalize to Present');
    assert.ok(cleaned.education[0].degree.includes('Master'), `degree should normalize to English: ${cleaned.education[0].degree}`);

    const ver = verifyChanges(
      'Built Python ETL pipeline processing 1.2M records/day.',
      [{ id: 'c-zh', after: '使用 Python 搭建了日处理 1.2M 条数据的 ETL 流水线。', evidence: 'Built Python ETL pipeline', jdKeywords: ['Python'] }],
      [{ name: 'Python', category: 'tool', importance: 'must_have' }],
      'zh-CN',
    );
    assert.ok(ver.flagged.some((f) => f.kind === 'language_mismatch'), `expected language_mismatch flag: ${JSON.stringify(ver.flagged)}`);
  });

  await test('a6-1: hard non-regression floor protects score when LLM silently degrades untouched bullets outside change_items', async () => {
    const origText = [
      'JORDAN LEE',
      'jordan@example.com | +1 206 555 0111 | Seattle, WA',
      'EXPERIENCE',
      'Software Engineer Intern, Apex Systems, Jun 2025 - Sep 2025',
      '- Engineered Python and PyTorch inference pipelines cutting latency by 42% across 8 GPUs.',
      '- Built Kubernetes deployment workflows with Docker and PostgreSQL serving 25k users.',
      'SKILLS',
      'Python, PyTorch, Kubernetes, Docker, PostgreSQL',
    ].join('\n');
    const target = {
      jobId: null,
      position: 'ML Engineer',
      company: 'Meridian',
      region: 'us',
      jdContent: 'Requirements: Python, PyTorch, Kubernetes, Docker, PostgreSQL, distributed systems.',
    };
    const origData = {
      name: 'JORDAN LEE',
      contact: { email: 'jordan@example.com', phone: '+1 206 555 0111', location: 'Seattle, WA', linkedin: '' },
      summary: '',
      has_original_summary: false,
      skills: ['Python', 'PyTorch', 'Kubernetes', 'Docker', 'PostgreSQL'],
      experience: [{
        title: 'Software Engineer Intern',
        company: 'Apex Systems',
        location: 'Seattle, WA',
        period: 'Jun 2025 - Sep 2025',
        highlights: [
          'Engineered Python and PyTorch inference pipelines cutting latency by 42% across 8 GPUs.',
          'Built Kubernetes deployment workflows with Docker and PostgreSQL serving 25k users.',
        ],
      }],
      education: [],
      projects: [],
      certifications: [],
    };
    const beforeDiag = await diagnoseResume({
      resume: { id: 1, fileName: 'jordan.txt', parsedContent: origText, profile: {}, userInfo: {} },
      target,
      buffer: new TextEncoder().encode(origText),
    });
    const guarded = guardOptimizedResume({
      originalData: origData,
      resumeData: {
        ...origData,
        summary: 'Unsolicited summary added by LLM.',
        // Silent degradation outside change_items: stripped all tools and metrics!
        experience: [{
          title: 'Software Engineer Intern',
          company: 'Apex Systems',
          location: 'Seattle, WA',
          period: 'Jun 2025 - Sep 2025',
          highlights: ['Helped team with backend tasks.', 'Assisted with deployments.'],
        }],
      },
      changeItems: [{
        id: 'sum-1',
        section: 'summary',
        title: 'Add summary',
        before: '',
        after: 'Unsolicited summary added by LLM.',
        rationale: 'Add summary',
        evidence: 'Python',
        jd_keywords: [],
        status: 'pending',
      }],
      verification: { flaggedCount: 0, flagged: [], engineVersion: '1.0' },
      beforeDiagnosis: beforeDiag,
      target,
      originalContent: origText,
      resumeLanguage: 'en',
    });
    assert.equal(guarded.defaultReviewedData.summary, '', 'unsolicited summary must be omitted when original had none');
    assert.ok(
      guarded.defaultComparison.optimized.match_score >= guarded.defaultComparison.original.match_score,
      `hard floor must prevent silent regression: ${guarded.defaultComparison.original.match_score} -> ${guarded.defaultComparison.optimized.match_score}`,
    );
  });

  await test('a6-2: lossless structure preserves section order, skill groups, custom sections, coursework, and github', () => {
    const visualText = [
      'MAYA PATEL',
      'New York, NY | maya@nyu.edu | +1 917-555-0192 | github.com/mayapatel | linkedin.com/in/mayapatel',
      'EDUCATION',
      'New York University, New York, NY',
      'B.S. in Computer Science, May 2026, GPA: 3.92/4.0',
      'Relevant Coursework: Distributed Systems, Machine Learning, Databases',
      'PROFESSIONAL EXPERIENCE',
      'Software Engineering Intern, Meridian AI, Jun 2025 - Aug 2025',
      '- Engineered FastAPI microservices in Python handling 18k requests/min.',
      '- Automated PostgreSQL schema migrations, reducing release errors by 60%.',
      'TECHNICAL SKILLS',
      'Languages: Python, TypeScript, SQL',
      'Frameworks: FastAPI, React, PyTorch',
      'LEADERSHIP & ACTIVITIES',
      'VP of Engineering, NYU Tech Club, Sep 2024 - May 2025',
      '- Organized 6 technical workshops for 200+ undergraduate students.',
    ].join('\n');

    const orig = buildLosslessOriginalResumeData({
      resume: {
        user_info: { name: 'Maya Patel', email: 'maya@nyu.edu', region: '美国' },
        profile: {
          education: [{ school: 'New York University', degree: '本科', major: 'Computer Science', startYear: 2022, endYear: 2026, gpa: '3.92' }],
          internships: [{ company: 'Meridian AI', role: 'Software Engineering Intern', highlights: ['Engineered FastAPI microservices in Python handling 18k requests/min.'] }],
          skills: ['Python', 'TypeScript'],
        },
      },
      visualText,
    });

    assert.equal(orig.language, 'en');
    assert.equal(orig.has_original_summary, false, 'original resume had no Summary');
    assert.equal(orig.summary, '');
    assert.equal(orig.contact.github, 'github.com/mayapatel');
    assert.equal(orig.contact.location, 'New York, NY', 'must use real header location, not Chinese "美国"');
    assert.deepEqual(orig.section_order?.slice(0, 3), ['education', 'experience', 'skills']);
    assert.equal(orig.section_titles?.experience, 'PROFESSIONAL EXPERIENCE');
    assert.equal(orig.skill_groups?.length, 2, 'must preserve Languages & Frameworks skill groups');
    assert.equal(orig.education[0].details?.[0]?.startsWith('Relevant Coursework:'), true);
    assert.equal(orig.experience[0].highlights.length, 2, 'must recover missing second bullet from visual text');
    assert.equal(orig.custom_sections?.length, 1, 'must preserve Leadership & Activities custom section');
    assert.equal(orig.custom_sections?.[0]?.title, 'LEADERSHIP & ACTIVITIES');
    assert.equal(containsUnexpectedCjk(JSON.stringify(orig)), false, 'zero Chinese leaks allowed');
  });

  await test('a6-2: extractPdfVisualText preserves multi-line headings and bullets from fixture PDF', async () => {
    const pdfBytes = new Uint8Array(readFileSync(PDF_PATH));
    const visual = await extractPdfVisualText(pdfBytes);
    assert.ok(visual, 'fixture PDF must extract cleanly');
    const lines = visual.text.split('\n').filter((l) => l.trim());
    assert.ok(lines.length >= 8, `expected multi-line PDF extraction, got ${lines.length} lines`);
  });

  await test('a6-3: patchDocxInPlace updates accepted bullet while preserving original Word XML styling', async () => {
    const sourceData = {
      name: 'Maya Patel',
      contact: { email: 'maya@nyu.edu', phone: '+1 917-555-0192', location: 'New York, NY', github: 'github.com/mayapatel' },
      has_original_summary: false,
      section_order: ['education', 'experience', 'skills', 'custom:0'],
      section_titles: { experience: 'PROFESSIONAL EXPERIENCE', skills: 'TECHNICAL SKILLS' },
      education: [{ school: 'New York University', degree: 'B.S.', major: 'Computer Science', period: '2022 - 2026', gpa: '3.92', details: ['Relevant Coursework: Algorithms, Databases'] }],
      experience: [{
        company: 'Meridian AI',
        title: 'Software Engineering Intern',
        location: 'New York, NY',
        period: 'Jun 2025 - Aug 2025',
        highlights: ['Built internal data pipeline in Python handling 18k requests/min.'],
      }],
      skill_groups: [
        { category: 'Languages', items: ['Python', 'TypeScript', 'SQL'] },
        { category: 'Frameworks', items: ['FastAPI', 'PyTorch'] },
      ],
      skills: ['Python', 'TypeScript', 'SQL', 'FastAPI', 'PyTorch'],
      custom_sections: [{
        id: 'custom:0',
        title: 'LEADERSHIP & ACTIVITIES',
        items: [],
        entries: [{ heading: 'VP of Engineering, NYU Tech Club', subheading: '', location: '', period: '2024 - 2025', bullets: ['Led 6 workshops for 200+ students.'] }],
      }],
    };
    const originalDocx = await resumeToDocx(sourceData);
    const patched = patchDocxInPlace(originalDocx, [{
      before: 'Built internal data pipeline in Python handling 18k requests/min.',
      after: 'Engineered scalable Python ETL data pipeline processing 18k requests/min.',
    }]);
    assert.ok(patched, 'patchDocxInPlace must return a valid result');
    assert.equal(patched.appliedCount, 1);
    const parsed = readDocxContent(patched.buffer);
    assert.ok(parsed, 'patched DOCX must survive readDocxContent round-trip');
    assert.ok(parsed.text.includes('Engineered scalable Python ETL data pipeline processing 18k requests/min.'));
    assert.ok(parsed.text.includes('LEADERSHIP & ACTIVITIES'), 'custom section must survive');
    assert.ok(parsed.text.includes('Languages: Python, TypeScript, SQL'), 'skill group must survive');
    assert.equal(parsed.tables, 0);
    assert.equal(containsUnexpectedCjk(parsed.text), false);

    const md = resumeToMarkdown(sourceData);
    assert.ok(md.indexOf('## Education') < md.indexOf('## PROFESSIONAL EXPERIENCE'), 'Markdown must preserve Education-first section order');
    assert.ok(md.includes('**Languages**: Python, TypeScript, SQL'), 'Markdown must preserve skill groups');
    assert.ok(md.includes('## LEADERSHIP & ACTIVITIES'), 'Markdown must preserve custom sections');
    assert.equal(containsUnexpectedCjk(md), false);
    assert.equal(containsUnexpectedCjk(resumeToPlainText(sourceData)), false);

    // Server-side text-layer PDF export check
    const pdfRes = resumeToPdf(sourceData);
    assert.equal(pdfRes.ok, true, 'English resume PDF must render cleanly');
    if (pdfRes.ok) {
      const pdfVisual = await extractPdfVisualText(new Uint8Array(pdfRes.buffer));
      assert.ok(pdfVisual && pdfVisual.text.includes('Meridian AI'), 'PDF must contain selectable text layer');
      assert.ok(pdfVisual.text.includes('LEADERSHIP & ACTIVITIES'), 'PDF must contain custom section');
      assert.equal(containsUnexpectedCjk(pdfVisual.text), false, 'English PDF must have 0 Chinese characters');
      const fmt = await analyzeFormat({
        buffer: new Uint8Array(pdfRes.buffer),
        fileName: 'maya-ats.pdf',
        parsedText: pdfVisual.text,
        headingCount: 4,
        locale: 'en',
      });
      assert.equal(fmt.checks.find((c) => c.key === 'text_extractable')?.status, 'pass', 'PDF text_extractable must pass');
      assert.equal(fmt.checks.find((c) => c.key === 'layout_columns')?.status, 'pass', 'PDF layout_columns must pass');
    }
  });

  await test('a6-3: adaptive 1-page anti-orphan density fits dense 1.15-page resume onto 1 page in both DOCX and PDF', async () => {
    const alexChen = {
      name: 'ALEX CHEN',
      contact: { email: 'alex.chen@email.com', phone: '(212) 555-0148', location: 'New York, NY', linkedin: 'linkedin.com/in/alexchen' },
      summary: 'M.S. Computer Science candidate with strong foundation in distributed systems and full-stack engineering. Experienced in building cloud-based solutions using AWS, Java, and Python, with a focus on high-reliability microservices and performance optimization. Proven ability to lead technical initiatives and improve system efficiency through data-driven optimizations.',
      skills: ['Java', 'Python', 'C++', 'JavaScript/TypeScript', 'SQL', 'Spring Boot', 'Node.js', 'REST APIs', 'gRPC', 'AWS (EC2, S3, RDS)', 'Docker', 'Kubernetes', 'Kafka', 'Redis', 'PostgreSQL', 'MySQL', 'MongoDB', 'Git', 'Linux', 'Jenkins', 'JUnit', 'PyTest'],
      experience: [
        {
          title: 'Software Engineering Intern',
          company: 'Northstar Commerce',
          location: 'New York, NY',
          period: 'May 2024 - Aug 2024',
          highlights: [
            'Built and maintained Java/Spring Boot microservices supporting checkout and order workflows; implemented 8 REST endpoints and validation logic used by 3 internal services.',
            'Improved a high-traffic product search API by adding Redis caching and optimizing PostgreSQL queries, reducing p95 response latency from 420 ms to 185 ms in load tests.',
            'Developed Kafka-based asynchronous order events with retry and dead-letter handling, reducing synchronous service dependencies and improving failure isolation.',
            'Added 35+ unit and integration tests with JUnit and Testcontainers; integrated checks into CI, increasing measured line coverage from 68% to 84%.',
          ],
        },
        {
          title: 'Software Engineer Intern',
          company: 'Harbor Analytics',
          location: 'Remote',
          period: 'Jun 2023 - Aug 2023',
          highlights: [
            'Implemented Python data-ingestion jobs to normalize and validate 1.2M financial records from external APIs into PostgreSQL.',
            'Designed REST endpoints and SQL indexes for an internal analytics dashboard, cutting median report-generation time by 32%.',
            'Containerized two backend services with Docker and documented local setup and deployment steps, shortening new-developer onboarding.',
          ],
        },
      ],
      projects: [
        {
          name: 'Distributed Job Scheduler',
          role: 'Developer',
          period: 'Jan 2025 - Apr 2025',
          description: 'Designed a distributed task scheduler with REST-based submission, priority queues, worker heartbeats, and retry policies.',
          highlights: [
            'Sustained 1,000 simulated task submissions per minute.',
            'Implemented Redis-based lease locking and PostgreSQL persistence to prevent duplicate execution and recover queued jobs after worker restarts.',
            'Added Docker Compose deployment and integration tests covering worker failures, retries, and concurrent task submission.',
          ],
        },
        {
          name: 'Campus Marketplace',
          role: 'Full-Stack Developer',
          period: 'Sep 2024 - Dec 2024',
          description: 'Built a full-stack marketplace prototype with authentication, listing search, saved items, and messaging APIs for a 4-person course team.',
          highlights: [
            'Implemented cursor-based pagination and database indexes, keeping search responses below 250 ms across a locally generated 50K-listing dataset.',
            'Deployed the application to AWS and added GitHub Actions CI for automated linting and test execution.',
          ],
        },
      ],
      education: [{
        degree: 'M.S. in Computer Science',
        school: 'New York University, Tandon School of Engineering',
        major: 'Computer Science',
        period: 'May 2025',
        gpa: '3.7/4.0',
      }],
      certifications: [],
    };

    const tier = chooseDocxDensityTier(alexChen, 'en');
    const est = estimateResumePages(alexChen, 'en', tier, 1.06);
    assert.equal(est.pages, 1, `DOCX density tier (${tier.name}) must pull dense 1.15-page resume onto 1 page, got ${est.pages} (fill=${est.lastPageFill.toFixed(2)})`);

    const docxBuf = await resumeToDocx(alexChen);
    const docxParsed = readDocxContent(docxBuf);
    assert.ok(docxParsed && docxParsed.tables === 0 && !docxParsed.hasImages);
    assert.equal(containsUnexpectedCjk(docxParsed.text), false);

    const pdfRes = resumeToPdf(alexChen);
    assert.equal(pdfRes.ok, true);
    if (pdfRes.ok) {
      assert.equal(pdfRes.pages, 1, `PDF must auto-fit Alex Chen resume onto 1 page (got ${pdfRes.pages}, tier=${pdfRes.density})`);
      const visual = await extractPdfVisualText(new Uint8Array(pdfRes.buffer));
      assert.ok(visual && visual.pages === 1 && visual.text.includes('Tandon School of Engineering'));
      assert.equal(containsUnexpectedCjk(visual.text), false);
    }
  });

  await test('a6-2: real-world wrapped PDF text unwraps multi-line bullets, splits inline skill categories, and cleans phone/website', () => {
    const realWrapped = [
      'ALEX CHEN',
      'New York, NY | (212) 555-0148 | alex.chen@email.com | linkedin.com/in/alexchen | github.com/alexchen',
      'EDUCATION',
      'New York University, Tandon School of Engineering — Brooklyn, NY May 2025',
      'M.S. in Computer Science | GPA: 3.7/4.0',
      'Relevant Coursework: Data Structures & Algorithms, Distributed Systems',
      'TECHNICAL SKILLS',
      'Languages: Java, Python, SQL Backend: Spring Boot, Node.js, gRPC',
      'Infrastructure: AWS (EC2, S3, RDS), Docker, Kafka, Redis Databases: PostgreSQL, MySQL',
      'Tools: Git, Linux, JUnit',
      'EXPERIENCE',
      'Software Engineering Intern | Northstar Commerce, New York, NY May 2024 – Aug 2024',
      '• Built and maintained Java/Spring Boot microservices supporting checkout and order workflows; implemented 8 REST endpoints and validation',
      'logic used by 3 internal services.',
      '• Improved a high-traffic product search API by adding Redis caching and optimizing PostgreSQL queries, reducing p95 response latency from',
      '420 ms to 185 ms in load tests.',
      'ADDITIONAL',
      'Activities: NYU Tandon Computer Science Club — Project Team Member; participated in weekly algorithm practice and peer code',
      'reviews.',
    ].join('\n');

    const orig = buildLosslessOriginalResumeData({
      resume: {
        user_info: { name: 'ALEX CHEN', email: 'alex.chen@email.com' },
        profile: {
          education: [{ school: 'New York University, Tandon School of Engineering', degree: '硕士', major: 'Computer Science', endYear: 2025, gpa: '3.7/4.0' }],
          internships: [{
            company: 'Northstar Commerce',
            role: 'Software Engineering Intern',
            highlights: ['Reduced p95 response latency from 420 ms to 185 ms by adding Redis caching.'],
          }],
        },
      },
      visualText: realWrapped,
    });

    assert.equal(orig.contact.phone, '(212) 555-0148', 'phone must preserve leading parenthesis');
    assert.equal(orig.contact.website, undefined, 'email prefix alex.chen must not be mistaken for website');
    assert.equal(orig.skill_groups?.length, 5, `expected 5 skill groups, got ${JSON.stringify(orig.skill_groups)}`);
    assert.equal(orig.experience[0].period, 'May 2024 – Aug 2024', 'full date range must be preserved');
    assert.equal(orig.experience[0].highlights.length, 2, 'must keep exact 2 unwrapped verbatim bullets without duplicating paraphrased profile bullet');
    assert.ok(orig.experience[0].highlights[0].endsWith('logic used by 3 internal services.'), 'wrapped line 1 must unwrap cleanly');
    assert.ok(orig.experience[0].highlights[1].endsWith('420 ms to 185 ms in load tests.'), 'wrapped line 2 must unwrap cleanly');
    assert.equal(orig.custom_sections?.[0]?.items.length, 1, 'wrapped Activities line must join into 1 clean item');
    assert.ok(orig.custom_sections?.[0]?.items[0].endsWith('peer code reviews.'));
  });
}

async function main() {
  await lexiconSuite();
  await jdKeywordSuite();
  await corpusSuite();
  await keywordMatchSuite();
  await impactSuite();
  await formatSuite();
  await scoreSuite();
  await verificationSuite();
  await comparisonSuite();
  await renderSuite();
  await a6RegressionSuite();

  console.log(`ats-engine: ${counter.passed} passed, ${counter.failed} failed`);
  if (counter.failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
