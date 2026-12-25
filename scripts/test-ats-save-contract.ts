import assert from 'node:assert/strict';
import {
  optimizationChangeStateSchema,
  optimizedResumeSchema,
  parseOptimizedResume,
} from '../src/lib/optimized-resume-contract';

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

check('optimizedResumeSchema accepts structured object without change_items', () => {
  const res = optimizedResumeSchema.omit({ change_items: true }).safeParse({
    name: 'Test Candidate',
    contact: { email: 'test@example.com', phone: '', location: 'US', linkedin: '' },
    summary: 'Data analyst with Excel and Python.',
    skills: ['Python', 'Excel', 'MS Office'],
    experience: [
      {
        title: 'Intern',
        company: 'Acme',
        location: 'Shanghai',
        period: '2025 - 2026',
        highlights: ['Analyzed portfolio reports using Excel and Python.'],
      },
    ],
    education: [
      { degree: 'B.S.', school: 'Test Univ', major: 'Finance', period: '2022 - 2026', gpa: '3.8' },
    ],
    projects: [],
    certifications: [],
  });
  assert.equal(res.success, true);
});

check('optimizedResumeSchema rejects raw JSON string payload', () => {
  const res = optimizedResumeSchema.omit({ change_items: true }).safeParse('{"name":"Test"}');
  assert.equal(res.success, false);
});

check('optimizationChangeStateSchema accepts accepted/skipped with empty rationale fallback', () => {
  const res = optimizationChangeStateSchema.array().max(24).safeParse([
    {
      id: 'change-1',
      section: 'skills',
      title: '技能列表对齐 JD 关键词',
      before: '',
      after: 'MS Office (Word, Excel, Outlook), Python',
      rationale: '',
      evidence: 'Excel, Python',
      jd_keywords: ['Excel', 'Word', 'Outlook'],
      status: 'accepted',
    },
    {
      id: 'change-2',
      section: 'experience',
      title: '',
      before: '协助整理客户资料',
      after: '协助整理客户资料并落实合规审核',
      rationale: '',
      evidence: '',
      jd_keywords: [],
      status: 'skipped',
    },
  ]);
  assert.equal(res.success, true);
  if (res.success) {
    assert.equal(res.data[0].status, 'accepted');
    assert.equal(res.data[1].status, 'skipped');
  }
});

check('parseOptimizedResume returns structured object for optimized_content consistency', () => {
  const raw = JSON.stringify({
    name: 'Alice',
    contact: { email: 'a@b.com', phone: '', location: '', linkedin: '' },
    summary: 'Summary text',
    skills: ['Python', 'SQL'],
    experience: [],
    education: [],
    projects: [],
    certifications: [],
    change_items: [
      {
        id: 'c1',
        section: 'skills',
        title: 'Add SQL',
        before: 'Python',
        after: 'Python, SQL',
        rationale: 'Matches JD',
        evidence: 'SQL',
        jd_keywords: ['SQL'],
      },
    ],
  });
  const parsed = parseOptimizedResume(raw);
  const { change_items: items, ...resumeData } = parsed;
  assert.equal(typeof resumeData, 'object');
  assert.deepEqual(resumeData.skills, ['Python', 'SQL']);
  assert.equal(items.length, 1);
  assert.equal(optimizedResumeSchema.omit({ change_items: true }).safeParse(resumeData).success, true);
});

console.log(`\nAll ${passed} ATS save contract checks passed.`);
