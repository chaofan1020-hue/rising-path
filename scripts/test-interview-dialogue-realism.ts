import assert from 'node:assert/strict';
import {
  advanceInterviewFactLedger,
  buildInterviewContextDigest,
  emptyInterviewFactLedger,
  filterUnresolvedGaps,
  parseInterviewFactLedger,
} from '../src/lib/interview-context-memory';
import {
  buildInterviewTurnPlanPrompt,
  createInterviewTurnPlan,
  signInterviewTurnPlan,
  verifyInterviewTurnPlan,
} from '../src/lib/interview-turn-plan';
import {
  INTERVIEWERS,
  assignToCompany,
  buildGroundedInterviewerPersona,
  resolveEffectiveInterviewerVoiceStyle,
} from '../src/lib/interviewers';
import {
  VOICE_STYLE_FILLER_GUIDES,
  buildPersonalizedOpening,
  selectOpeningStrategy,
} from '../src/lib/interview-voice-catalog';
import {
  buildInterviewSystemPrompt,
  buildOpeningConversationMessages,
} from '../src/lib/interview-dialogue-prompt';

// 1. Persona grounding & style consistency (repro from Knauf Group + 秦力 screenshot)
const rawQinLi = INTERVIEWERS.find((i) => i.name === '秦力');
assert.ok(rawQinLi, 'expected Qin Li in interviewer catalog');
const knaufQinLi = assignToCompany(rawQinLi, 'Knauf Group');
const effectiveStyle = resolveEffectiveInterviewerVoiceStyle(
  knaufQinLi,
  { style: 'direct', source: 'job_fallback' },
  null,
);
assert.equal(effectiveStyle, 'warm', 'warm_mentor must not be flipped into abrasive direct style');

// Check all 100 interviewers produce grounded personas free of cross-company memes or theatrical caricatures
const bannedPersonaMemes = /(蔚来|4S店|六脉神剑|阿里味|电子烟|内裤|清北复交|土狼|五环外|配得上这里|抽着)/u;
for (const raw of INTERVIEWERS) {
  const assigned = assignToCompany(raw, 'Knauf Group');
  const grounded = buildGroundedInterviewerPersona(assigned);
  const sysZh = buildInterviewSystemPrompt({
    interviewType: 'mixed',
    jobDescription: 'Knauf Group - Head of Program Management',
    language: 'zh',
    interviewer: assigned,
    isNewInterviewer: false,
    roundRole: null,
    isLastRound: true,
    voiceStyle: resolveEffectiveInterviewerVoiceStyle(assigned, null, null),
  });
  assert.equal(bannedPersonaMemes.test(grounded.styleTagZh + grounded.focusZh + grounded.avoidZh), false, `meme leaked for ${raw.name}`);
  assert.equal(bannedPersonaMemes.test(sysZh), false, `system prompt leaked meme for ${raw.name}`);
}

// 2. Fallback openings must be free of legacy AI-ese punctuation & broken "那件事" phrasing
const bannedOpeningPatterns = /(——|「|」|……|拿数据说话|那件事到底值不值|刚扫了眼|直接给数字|Skip the rehearsed bio|skip the elevator pitch)/i;
for (const [style, guide] of Object.entries(VOICE_STYLE_FILLER_GUIDES)) {
  for (const line of [
    ...guide.zh.resumeOpenings,
    ...guide.zh.focusOpenings,
    ...guide.zh.generalOpenings,
    ...guide.en.resumeOpenings,
    ...guide.en.focusOpenings,
    ...guide.en.generalOpenings,
  ]) {
    assert.equal(bannedOpeningPatterns.test(line), false, `AI-ese found in ${style} fallback: ${line}`);
  }
}

const knaufDigest = buildInterviewContextDigest({
  language: 'zh',
  company: 'Knauf Group',
  title: 'Head of Program Management & Global Excellence (m/f/d)',
  direction: 'Operations & Program Management',
  jobDescription: 'Lead global operational excellence initiatives across regional manufacturing plants and align stakeholders.',
  jobRequirements: 'Program management, cross-functional alignment, structured communication, stakeholder management.',
  profile: {
    internships: [
      {
        company: '中泰证券',
        role: '销售部门实习生',
        highlights: ['协助维护机构客户并跟进产品路演安排', '整理季度客户反馈并协调内部研究团队输出定制材料'],
      },
    ],
    projects: [
      {
        name: '校园商业案例分析大赛',
        role: '组长',
        outcomes: ['带领 4 人团队完成制造业供应链降本方案并获得赛区二等奖'],
      },
    ],
    skills: ['数据分析', '项目管理', '跨团队沟通'],
  },
});

const fallbackZh = buildPersonalizedOpening({
  language: 'zh',
  interviewer: knaufQinLi,
  jobTitle: 'Head of Program Management',
  voiceStyle: effectiveStyle,
  interviewType: 'mixed',
  digest: knaufDigest,
  sessionSeed: 'seed-knauf-1',
});
assert.equal(bannedOpeningPatterns.test(fallbackZh), false);
assert.ok(fallbackZh.includes('Knauf Group'));
assert.ok(fallbackZh.includes('秦力'));

// 3. Opening strategy diversity across sessions
const strategyIds = new Set<string>();
const greetingSpecs = new Set<string>();
for (let i = 0; i < 24; i += 1) {
  const spec = selectOpeningStrategy({
    interviewType: 'mixed',
    roundRole: null,
    hasResumeEvidence: true,
    sessionSeed: `unique-session-seed-${i}`,
    interviewerId: knaufQinLi.id,
  });
  strategyIds.add(spec.id);
  greetingSpecs.add(spec.greetingZh);
}
assert.ok(strategyIds.size >= 5, `expected >= 5 distinct opening strategies, got ${strategyIds.size}`);
assert.ok(greetingSpecs.size >= 4, `expected >= 4 distinct greeting tones, got ${greetingSpecs.size}`);

// Opening prompt includes recent openings anti-repeat block when provided
const openingPkg = buildOpeningConversationMessages({
  interviewType: 'mixed',
  jobDescription: 'Knauf Group - Program Manager',
  jobTitle: 'Program Manager',
  language: 'zh',
  interviewer: knaufQinLi,
  roundRole: null,
  isLastRound: true,
  memoryBlock: 'Role: Knauf Group | Program Manager',
  voiceStyle: 'warm',
  sessionSeed: 'seed-repeat-check',
  hasResumeEvidence: true,
  recentOpenings: ['你好，我是Knauf Group的秦力，我们先聊聊你在中泰证券的实习。'],
});
assert.ok(openingPkg.messages[1].content.includes('最近几次刚听过的开场白'));

// 4. openGaps resolution bug fix + thread clearing on advance
let ledger = emptyInterviewFactLedger();
ledger = advanceInterviewFactLedger(ledger, {}, {
  question: '你在中泰证券实习主要负责哪一块？',
  intentKey: 'ownership',
  dimension: '核心经历',
  threadAction: 'opening',
  depth: 1,
});
assert.equal(ledger.activeThread?.depth, 1);
assert.equal(ledger.activeThread?.turnsOnThread, 1);

// Short vague answer opens a gap
ledger = advanceInterviewFactLedger(ledger, {
  answer: '主要做一些客户支持。',
  answerTurnIndex: 1,
  currentIntent: 'ownership',
}, {
  question: '当时具体哪一步是你自己跟下来的？',
  intentKey: 'ownership',
  dimension: '核心经历',
  threadAction: 'probe',
  depth: 2,
});
assert.ok(ledger.openGaps.length > 0, 'short answer should register open gap');
assert.equal(ledger.activeThread?.depth, 2);
assert.equal(ledger.activeThread?.turnsOnThread, 2);

// Concrete answer with explicit personal ownership resolves the open gaps!
const concreteAnswer = '我当时主要负责对接六家机构客户的路演安排，先整理了客户关注的三个风险点，再自己协调研究团队提前两天把定制材料改完发出，最后有两家客户推进到了立项阶段。';
assert.equal(filterUnresolvedGaps(ledger.openGaps, concreteAnswer).length, 0, 'concrete answer must resolve open gaps');
ledger = advanceInterviewFactLedger(ledger, {
  answer: concreteAnswer,
  answerTurnIndex: 3,
  currentIntent: 'ownership',
}, {
  question: '那回看当时，你怎么判断是你的定制材料推动了立项？',
  intentKey: 'ownership',
  dimension: '核心经历',
  threadAction: 'probe',
  depth: 3,
});
assert.equal(ledger.openGaps.length, 0, 'resolved gaps must be removed from openGaps');
assert.equal(ledger.activeThread?.depth, 3);
assert.equal(ledger.activeThread?.turnsOnThread, 3);
assert.equal(parseInterviewFactLedger(ledger).activeThread?.depth, 3);

// 5. Progressive 5-turn arc: Turn 1 probes L2, Turn 2 probes L3, Turn 3 advances to Scenario, Turn 4 wraps up
let simLedger = advanceInterviewFactLedger(emptyInterviewFactLedger(), {}, {
  question: '你在中泰证券实习主要负责什么？',
  intentKey: 'ownership',
  dimension: '核心经历与实操判断',
  threadAction: 'opening',
  depth: 1,
});

// Turn 1 answer (overview) -> must PROBE same thread to L2 (never jump to unrelated topic!)
const p1 = createInterviewTurnPlan({
  digest: knaufDigest,
  ledger: simLedger,
  previousQuestion: simLedger.lastQuestion,
  answer: '我在中泰证券销售部实习了三个月，主要协助客户经理对接机构客户，负责前期需求整理、路演安排以及会后资料跟进。',
  roundProgress: { answersThisRound: 1, questionQuota: 5, interviewType: 'mixed' },
});
assert.equal(p1.action, 'probe');
assert.equal(p1.stage, 'deep_dive');
assert.equal(p1.depth, 2);
assert.ok(buildInterviewTurnPlanPrompt(p1, 'zh').includes('服务端已规划'));
const signedP1 = signInterviewTurnPlan(p1, 'secret-seed', 99, 1, 'test-answer');
assert.deepEqual(verifyInterviewTurnPlan(signedP1.plan, signedP1.token, 'secret-seed', 99, 1, 'test-answer'), p1);

simLedger = advanceInterviewFactLedger(simLedger, {
  answer: '我在中泰证券销售部实习了三个月，主要协助客户经理对接机构客户。',
  answerTurnIndex: 1,
  currentIntent: p1.intentKey,
}, {
  question: '你具体主导解决过哪一次客户推进卡点？',
  intentKey: p1.intentKey,
  dimension: p1.dimension,
  threadAction: p1.action,
  depth: p1.depth,
});

// Turn 2 answer -> probes L3
const p2 = createInterviewTurnPlan({
  digest: knaufDigest,
  ledger: simLedger,
  previousQuestion: simLedger.lastQuestion,
  answer: '有一次客户临时要求补充行业竞品对比，但研究组排期满了，我先把客户最关心的两个核心问题拆出来自己拉底稿，再找研究员复核关键数据，当天晚上就发给了客户。',
  roundProgress: { answersThisRound: 2, questionQuota: 5, interviewType: 'mixed' },
});
assert.equal(p2.action, 'probe');
assert.equal(p2.depth, 3);

simLedger = advanceInterviewFactLedger(simLedger, {
  answer: '我先把核心问题拆出来自己拉底稿，再找研究员复核关键数据，当天发给客户。',
  answerTurnIndex: 3,
  currentIntent: p2.intentKey,
}, {
  question: '事后怎么确认那份定制对比真的起到了作用？',
  intentKey: p2.intentKey,
  dimension: p2.dimension,
  threadAction: p2.action,
  depth: p2.depth,
});

// Turn 3 answer (thread already at depth 3 / turnsOnThread 3, second half of round) -> advances to Role Transfer Scenario!
const p3 = createInterviewTurnPlan({
  digest: knaufDigest,
  ledger: simLedger,
  previousQuestion: simLedger.lastQuestion,
  answer: '客户在复盘会上直接引用了我们对比表里的两页结论，并且原本观望的风控负责人同意推进下一轮尽调，从沟通到立项比同类客户缩短了一周左右。',
  roundProgress: { answersThisRound: 3, questionQuota: 5, interviewType: 'mixed' },
});
assert.equal(p3.action, 'advance');
assert.equal(p3.stage, 'scenario');
assert.equal(p3.intentKey, 'role_transfer');

simLedger = advanceInterviewFactLedger(simLedger, {
  answer: '客户直接引用了对比表并推进了下一轮尽调。',
  answerTurnIndex: 5,
  currentIntent: p3.intentKey,
}, {
  question: '如果来到 Knauf 这边，区域团队和总部节奏不一致时你第一步怎么推进？',
  intentKey: p3.intentKey,
  dimension: p3.dimension,
  threadAction: p3.action,
  depth: p3.depth,
});
assert.equal(simLedger.openGaps.length, 0, 'advancing thread must clear old gaps');

// Turn 4 answer (answersDone === quota - 1) -> Wrap-up stage!
const p4 = createInterviewTurnPlan({
  digest: knaufDigest,
  ledger: simLedger,
  previousQuestion: simLedger.lastQuestion,
  answer: '我会先分别跟两边对齐各自最在意的核心目标和真实卡点，把共识部分先列成最小落地清单跑起来，同时把分歧点量化后拉一次短会拍板。',
  roundProgress: { answersThisRound: 4, questionQuota: 5, interviewType: 'mixed' },
});
assert.equal(p4.action, 'advance');
assert.equal(p4.stage, 'wrap_up');

// 6. Stalled topic guard: 2 consecutive evasive answers force an advance!
let stalledLedger = advanceInterviewFactLedger(emptyInterviewFactLedger(), {}, {
  question: '讲讲当时那个架构决策？',
  intentKey: 'technical_depth',
  dimension: '技术深度',
  threadAction: 'opening',
  depth: 1,
});
stalledLedger = advanceInterviewFactLedger(stalledLedger, {
  answer: '不太记得了。',
  answerTurnIndex: 1,
  currentIntent: 'technical_depth',
}, {
  question: '那还记得大致背景吗？',
  intentKey: 'technical_depth',
  dimension: '技术深度',
  threadAction: 'probe',
  depth: 2,
});
assert.equal(stalledLedger.activeThread?.stalledTurns, 1);
const stalledPlan = createInterviewTurnPlan({
  digest: knaufDigest,
  ledger: stalledLedger,
  previousQuestion: stalledLedger.lastQuestion,
  answer: '真记不清细节了，当时我没怎么参与。',
  roundProgress: { answersThisRound: 2, questionQuota: 5, interviewType: 'mixed' },
});
assert.equal(stalledPlan.action, 'advance', 'two consecutive evasive answers must decisively pivot away');

console.log('interview dialogue realism & progressive arc checks passed');
