import assert from 'node:assert/strict';
import {
  advanceInterviewFactLedger,
  buildInterviewContextDigest,
  buildInterviewMemoryPrompt,
  emptyInterviewFactLedger,
  parseInterviewContextDigest,
  parseInterviewFactLedger,
} from '../src/lib/interview-context-memory';

const digest = buildInterviewContextDigest({
  language: 'en',
  company: 'Example Corp',
  title: 'Data Analyst Intern',
  direction: 'Analytics',
  jobDescription: 'Own experiment analysis, dashboards, and stakeholder decisions.',
  jobRequirements: 'SQL, Python, causal analysis, and clear communication.',
  profile: {
    internships: [{
      company: 'Northwind',
      role: 'Analytics Intern',
      highlights: ['Built a retention dashboard for 120,000 users', 'Ran an A/B experiment that improved activation by 8%'],
    }],
    projects: [{
      name: 'Pricing model',
      outcomes: ['Designed a Python model and reduced manual work by 30%'],
    }],
    skills: ['SQL', 'Python', 'Experimentation'],
  },
  resumeText: 'Northwind Analytics Intern\nBuilt retention dashboards and analyzed A/B experiment results.',
  segmentation: null,
});

assert.equal(digest.version, 1);
assert.equal(digest.role.company, 'Example Corp');
assert.ok(digest.candidate.evidence.some((item) => item.content.includes('120,000')));
assert.ok(digest.candidate.evidence.length <= 16);
assert.deepEqual(parseInterviewContextDigest(digest)?.role, digest.role);

const afterAnswer = advanceInterviewFactLedger(emptyInterviewFactLedger(), {
  answer: 'I owned the experiment design, used SQL to compare the baseline, and improved activation by 8%.',
  answerTurnIndex: 4,
  currentIntent: 'metric_attribution',
});
const ledger = advanceInterviewFactLedger(afterAnswer, {}, {
  question: 'How did you establish causality for the activation improvement?',
  intentKey: 'metric_attribution',
  dimension: 'Data and analysis',
});

assert.ok(ledger.candidateClaims.length > 0);
assert.deepEqual(ledger.coveredIntents, ['metric_attribution']);
assert.deepEqual(parseInterviewFactLedger(ledger).coveredDimensions, ['Data and analysis']);

const prompt = buildInterviewMemoryPrompt({
  digest,
  ledger,
  currentIntent: 'metric_attribution',
  currentAnswer: 'The experiment used a control group and SQL analysis.',
});
assert.ok(prompt.includes('Relevant resume evidence'));
assert.ok(prompt.includes('120,000'));
assert.ok(prompt.length <= 6_000);

const atsDigest = buildInterviewContextDigest({
  language: 'en',
  company: 'Northrop Grumman',
  title: 'Principal Engineer Industrial',
  direction: 'Industrial Engineering',
  jobDescription: 'Lead lean manufacturing optimization and throughput modeling across sites.',
  jobRequirements: 'Six Sigma, Lean Manufacturing, Discrete Event Simulation.',
  profile: {
    workExperience: [{
      company: 'Legacy Plant',
      role: 'Engineer',
      highlights: ['Worked on factory floor'],
    }],
    skills: ['Excel'],
  },
  optimizedResume: {
    summary: 'Industrial engineer specializing in lean manufacturing and throughput modeling.',
    experience: [{
      company: 'Legacy Plant',
      title: 'Senior Industrial Engineer',
      period: '2023 - 2025',
      highlights: ['Cut cycle time by 24% via discrete event simulation across 3 assembly lines'],
    }],
    skills: ['Six Sigma', 'Discrete Event Simulation', 'Lean Manufacturing'],
  },
  resumeSource: {
    kind: 'ats_optimized',
    optimizationId: 88,
    targetCompany: 'Northrop Grumman',
    targetPosition: 'Principal Engineer Industrial',
  },
  segmentation: null,
});

assert.equal(atsDigest.candidate.resumeSource?.kind, 'ats_optimized');
assert.equal(atsDigest.candidate.resumeSource?.optimizationId, 88);
assert.equal(parseInterviewContextDigest(atsDigest)?.candidate.resumeSource?.optimizationId, 88);
assert.ok(atsDigest.candidate.skills.includes('Six Sigma'));
assert.ok(atsDigest.candidate.evidence.some((item) => item.content.includes('Cut cycle time by 24%')));

const atsPrompt = buildInterviewMemoryPrompt({
  digest: atsDigest,
  ledger: emptyInterviewFactLedger(),
  currentIntent: 'metric_attribution',
});
assert.ok(atsPrompt.includes('Resume version: ATS-optimized resume'));
assert.ok(atsPrompt.includes('Cut cycle time by 24%'));

console.log('interview context memory checks passed');
