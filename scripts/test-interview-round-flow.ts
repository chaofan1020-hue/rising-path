import assert from 'node:assert/strict';
import {
  buildInterviewRoundClosing,
  countRoundProgress,
  decideInterviewTurnAction,
  isSkippedCandidateMessage,
  MAX_SKIPS_PER_ROUND,
} from '../src/lib/interview-round-flow';

assert.equal(decideInterviewTurnAction({ isTimeout: false, isLastRound: false, answersThisRound: 1, questionQuota: 2 }), 'continue');
assert.equal(decideInterviewTurnAction({ isTimeout: false, isLastRound: false, answersThisRound: 2, questionQuota: 2 }), 'round_end');
assert.equal(decideInterviewTurnAction({ isTimeout: false, isLastRound: true, answersThisRound: 2, questionQuota: 2 }), 'session_complete');
assert.equal(decideInterviewTurnAction({ isTimeout: true, isLastRound: false, answersThisRound: 0, questionQuota: 2 }), 'round_end');

// Regression [P0-1]: skipping multiple questions must NOT consume substantive questionQuota
assert.equal(isSkippedCandidateMessage('（跳过本题）'), true);
assert.equal(isSkippedCandidateMessage(' (Skipped this question) '), true);
assert.equal(isSkippedCandidateMessage('我设计了多级缓存架构'), false);

const mixedRoundMessages = [
  { role: 'interviewer', content: 'Q1', round: 1 },
  { role: 'candidate', content: '（跳过本题）', round: 1 },
  { role: 'interviewer', content: 'Q2', round: 1 },
  { role: 'candidate', content: '（跳过本题）', round: 1 },
  { role: 'interviewer', content: 'Q3', round: 1 },
  { role: 'candidate', content: '（跳过本题）', round: 1 },
  { role: 'interviewer', content: 'Q4', round: 1 },
  { role: 'candidate', content: '我负责过分布式限流网关', round: 1 },
];
const progress = countRoundProgress(mixedRoundMessages, 1);
assert.equal(progress.substantiveAnswers, 1);
assert.equal(progress.skippedTurns, 3);
assert.equal(
  decideInterviewTurnAction({
    isTimeout: false,
    isLastRound: false,
    answersThisRound: progress.substantiveAnswers,
    questionQuota: 2,
    skippedTurnsThisRound: progress.skippedTurns,
  }),
  'continue',
);
assert.equal(
  decideInterviewTurnAction({
    isTimeout: false,
    isLastRound: false,
    answersThisRound: 0,
    questionQuota: 2,
    skippedTurnsThisRound: MAX_SKIPS_PER_ROUND,
  }),
  'round_end',
);

const zhRoundClosing = buildInterviewRoundClosing({ language: 'zh', action: 'round_end', timedOut: false });
const enFinalClosing = buildInterviewRoundClosing({ language: 'en', action: 'session_complete', timedOut: false });
assert.equal(/[？?]/.test(zhRoundClosing), false);
assert.equal(/[？?]/.test(enFinalClosing), false);
assert.match(zhRoundClosing, /下一位面试官/);
assert.match(enFinalClosing, /concludes/);
const zhEarlyClosing = buildInterviewRoundClosing({ language: 'zh', action: 'session_complete', timedOut: false, earlyExit: true });
assert.match(zhEarlyClosing, /结束面试/);
assert.equal(/[\[\]]/.test(zhEarlyClosing), false);

console.log('interview round flow checks passed');
