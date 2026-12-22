import assert from 'node:assert/strict';
import { interviewChatRequestSchema } from '../src/lib/interview-chat-validation';
import { resolveCandidateTurnInputSource } from '../src/lib/interview-contracts';
import { GAUNTLET_SCRIPTS, selectScriptInterviewers } from '../src/lib/interviewers';
import { buildPersonalizedOpening } from '../src/lib/interview-voice-catalog';
import {
  extractJobTitleFromSessionDescription,
  hasSubstantiveCandidateAnswer,
} from '../src/lib/dashboard-interviews';

const valid = interviewChatRequestSchema.parse({
  jobDescription: 'Data analyst role',
  resumeId: 1,
  optimizationId: 42,
  mode: 'gauntlet',
  totalRounds: 4,
  targetCompany: 'IBM',
});
assert.equal(valid.optimizationId, 42);
assert.equal(interviewChatRequestSchema.parse({ optimizationId: null }).optimizationId, null);
assert.equal(interviewChatRequestSchema.safeParse({ optimizationId: 0 }).success, false);
assert.equal(interviewChatRequestSchema.safeParse({ optimizationId: -5 }).success, false);
assert.equal(valid.language, undefined);
assert.equal(interviewChatRequestSchema.parse({ language: 'zh' }).language, 'zh');
assert.equal(interviewChatRequestSchema.parse({ language: 'en' }).language, 'en');
assert.equal(valid.practiceMode, 'fresh');
assert.equal(valid.totalRounds, 4);
assert.equal(valid.inputSource, 'system');
assert.equal(valid.endInterview, false);
assert.equal(valid.skipQuestion, false);
assert.equal(interviewChatRequestSchema.parse({ endInterview: true }).endInterview, true);
assert.equal(interviewChatRequestSchema.parse({ skipQuestion: true }).skipQuestion, true);
assert.equal(interviewChatRequestSchema.parse({ inputSource: 'typed', answer: 'typed answer' }).inputSource, 'typed');
assert.equal(resolveCandidateTurnInputSource('system'), 'typed');
assert.equal(resolveCandidateTurnInputSource('asr'), 'asr');
assert.equal(resolveCandidateTurnInputSource('asr_fallback'), 'asr_fallback');
assert.equal(resolveCandidateTurnInputSource('typed'), 'typed');

// 2-round Gauntlet must resolve a 2-role script and pick exactly 2 interviewers
assert.equal(GAUNTLET_SCRIPTS[2]?.length, 2);
assert.equal(selectScriptInterviewers(2).length, 2);
assert.equal(selectScriptInterviewers(3).length, 3);
assert.equal(selectScriptInterviewers(4).length, 4);

// Explicit language + interviewType openings
const zhHrOpening = buildPersonalizedOpening({
  language: 'zh',
  interviewer: { id: 16, name: 'Max Turner', company: 'Crypto.com', region: 'north-america', industry: 'tech', gender: 'male', personality: '', likes: '', dislikes: '' },
  jobTitle: 'Product Manager',
  voiceStyle: 'balanced',
  interviewType: 'hr',
  sessionSeed: 'seed-1',
});
assert.match(zhHrOpening, /[\u4e00-\u9fff]/);
assert.match(zhHrOpening, /Crypto\.com/);

assert.equal(interviewChatRequestSchema.parse({ pausedMs: 120_000 }).pausedMs, 120_000);
assert.equal(interviewChatRequestSchema.safeParse({ pausedMs: -1 }).success, false);
assert.equal(interviewChatRequestSchema.safeParse({ pausedMs: 1_800_001 }).success, false);

assert.equal(
  extractJobTitleFromSessionDescription('Stripe - Backend Engineer, Payments\n\n岗位描述:\nBuild APIs', 'Stripe'),
  'Backend Engineer, Payments',
);
assert.equal(
  hasSubstantiveCandidateAnswer([
    { role: 'interviewer', content: 'Q1' },
    { role: 'candidate', content: '（跳过本题）' },
  ]),
  false,
);
assert.equal(
  hasSubstantiveCandidateAnswer([
    { role: 'interviewer', content: 'Q1' },
    { role: 'candidate', content: '（跳过本题）' },
    { role: 'candidate', content: '我们把 p99 降到了 80ms' },
  ]),
  true,
);

assert.equal(interviewChatRequestSchema.safeParse({ totalRounds: 5 }).success, false);
assert.equal(interviewChatRequestSchema.safeParse({ answer: 'x'.repeat(10_001) }).success, false);
assert.equal(interviewChatRequestSchema.safeParse({ mode: 'invalid' }).success, false);
assert.equal(interviewChatRequestSchema.safeParse({ inputSource: 'text' }).success, false);
assert.equal(interviewChatRequestSchema.safeParse({ unexpected: true }).success, false);

console.log('interview chat validation checks passed');
