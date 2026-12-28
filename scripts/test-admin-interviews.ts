import assert from 'node:assert/strict';
import {
  analyzeSessionMessages,
  buildDiagnosticTags,
  canonicalRadarDimension,
  computeAdminInterviewsSummary,
  computeSessionDurationSec,
  extractHireLevel,
  extractRadarItems,
  matchesOutcomeFilter,
  type AdminInterviewDetail,
  type AdminInterviewSessionListItem,
} from '@/lib/admin-interviews-core';
import {
  formatInterviewReplayMarkdown,
  mergeInterviewTranscript,
} from '@/lib/admin-interviews-transcript';
import { buildOpsUrl, parseOpsLocation } from '@/lib/admin-nav';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

test('analyzeSessionMessages separates substantive vs skipped candidate answers', () => {
  const res = analyzeSessionMessages([
    { role: 'interviewer', content: 'Tell me about yourself.', ts: 1_700_000_000_000 },
    { role: 'candidate', content: '（跳过本题）', ts: 1_700_000_010_000 },
    { role: 'interviewer', content: 'Walk me through your main project.', ts: 1_700_000_020_000 },
    { role: 'candidate', content: 'I built an ETL pipeline processing 75k rows daily.', ts: 1_700_000_065_000 },
  ]);
  assert.equal(res.totalMessages, 4);
  assert.equal(res.interviewerTurns, 2);
  assert.equal(res.candidateTurns, 1);
  assert.equal(res.skippedTurns, 1);
  assert.equal(res.candidateChars, 'I built an ETL pipeline processing 75k rows daily.'.length);
  assert.equal(res.msgSpanSec, 65);
});

test('computeSessionDurationSec prefers activeSeconds and clamps stale in_progress span', () => {
  assert.equal(
    computeSessionDurationSec({ activeSeconds: 245, turnSpanSec: 120, status: 'completed' }),
    245,
  );
  assert.equal(
    computeSessionDurationSec({
      activeSeconds: 0,
      turnSpanSec: 0,
      msgSpanSec: 0,
      createdAt: '2026-12-28T01:00:00.000Z',
      updatedAt: '2026-12-28T10:00:00.000Z',
      status: 'in_progress',
    }),
    3600,
  );
});

test('canonicalRadarDimension unifies EN/ZH-TW/ZH-CN dimensions for aggregation', () => {
  assert.equal(canonicalRadarDimension('Technical/Professional Skills'), '技术/专业硬实力');
  assert.equal(canonicalRadarDimension('邏輯與結構化表達'), '逻辑与结构化表达');
  assert.equal(canonicalRadarDimension('Role Readiness'), '岗位准备度');
  assert.equal(canonicalRadarDimension('Custom Metric'), 'Custom Metric');
});

test('buildDiagnosticTags detects drop-offs, tech errors, missing reports, and scores', () => {
  assert.deepEqual(
    buildDiagnosticTags({
      candidateTurns: 0,
      errorCount: 2,
      status: 'in_progress',
      endedReason: null,
      hasReport: false,
      overallScore: null,
      feedbackRealismScore: null,
    }),
    ['zero_answer', 'tech_error'],
  );

  assert.deepEqual(
    buildDiagnosticTags({
      candidateTurns: 2,
      errorCount: 0,
      status: 'completed',
      endedReason: 'manual',
      hasReport: false,
      overallScore: null,
      feedbackRealismScore: 4,
    }),
    ['low_realism', 'early_quit', 'report_missing'],
  );

  assert.deepEqual(
    buildDiagnosticTags({
      candidateTurns: 5,
      errorCount: 0,
      status: 'completed',
      endedReason: 'round_end',
      hasReport: true,
      overallScore: 89,
      feedbackRealismScore: 9,
    }),
    ['high_score'],
  );
});

test('computeAdminInterviewsSummary sorts weakest radar dimension first and aggregates companies', () => {
  const baseStudent = { userId: 'u1', publicCode: 'LV-11111111', displayName: 'Alice' };
  const items: AdminInterviewSessionListItem[] = [
    {
      id: 1,
      user_id: 'u1',
      student: baseStudent,
      target_company: 'Google',
      job_id: 10,
      job_title: 'SWE',
      interview_type: 'technical',
      mode: 'single',
      total_rounds: 1,
      current_round: 1,
      language: 'en',
      evaluation_mode: 'dual',
      practice_mode: 'fresh',
      voice_route: 'doubao',
      status: 'completed',
      ended_reason: 'round_end',
      report_generation_status: 'done',
      overall_score: 76,
      report_grade: 'C+',
      hire_level: 'Lean Hire',
      has_report: true,
      candidate_turns: 4,
      skipped_turns: 0,
      interviewer_turns: 5,
      total_messages: 9,
      candidate_chars: 600,
      duration_sec: 320,
      input_sources: ['asr'],
      voice_seconds: 120,
      error_count: 0,
      error_features: [],
      billed_minutes: 5,
      billed_credits: 10,
      dna_source: 'curated',
      dna_version: 2,
      feedback: null,
      diagnostic_tags: [],
      created_at: '2026-12-28T05:00:00Z',
      updated_at: '2026-12-28T05:06:00Z',
      completed_at: '2026-12-28T05:06:00Z',
    },
    {
      id: 2,
      user_id: 'u2',
      student: { userId: 'u2', publicCode: 'LV-22222222', displayName: 'Bob' },
      target_company: 'Google',
      job_id: 11,
      job_title: 'PM',
      interview_type: 'behavioral',
      mode: 'gauntlet',
      total_rounds: 3,
      current_round: 1,
      language: 'en',
      evaluation_mode: 'dual',
      practice_mode: 'fresh',
      voice_route: 'doubao',
      status: 'in_progress',
      ended_reason: null,
      report_generation_status: null,
      overall_score: null,
      report_grade: null,
      hire_level: null,
      has_report: false,
      candidate_turns: 0,
      skipped_turns: 0,
      interviewer_turns: 1,
      total_messages: 1,
      candidate_chars: 0,
      duration_sec: 25,
      input_sources: [],
      voice_seconds: 10,
      error_count: 1,
      error_features: ['interview_asr_realtime'],
      billed_minutes: null,
      billed_credits: null,
      dna_source: 'curated',
      dna_version: 2,
      feedback: { id: 9, realism_score: 4, feedback_text: 'ASR failed', status: 'pending_review', created_at: '2026-12-28T06:00:00Z' },
      diagnostic_tags: ['zero_answer', 'tech_error', 'low_realism'],
      created_at: '2026-12-28T06:00:00Z',
      updated_at: '2026-12-28T06:00:25Z',
      completed_at: null,
    },
  ];

  const reportMock = {
    verdict: { hireLevel: 'Lean Hire' },
    radar: [
      { dimension: 'Technical/Professional Skills', score: 82 },
      { dimension: 'Role Readiness', score: 62 },
    ],
  };
  assert.equal(extractHireLevel(reportMock), 'Lean Hire');
  const radarMap = new Map([[1, extractRadarItems(reportMock)]]);

  const summary = computeAdminInterviewsSummary(items, radarMap, {
    asrErrors: 1,
    ttsErrors: 0,
    chatErrors: 0,
    summaryErrors: 0,
  });

  assert.equal(summary.totalSessions, 2);
  assert.equal(summary.uniqueStudents, 2);
  assert.equal(summary.zeroAnswerSessions, 1);
  assert.equal(summary.substantiveSessions, 1);
  assert.equal(summary.reportedSessions, 1);
  assert.equal(summary.sessionsWithTechErrors, 1);
  assert.equal(summary.lowRealismCount, 1);
  assert.equal(summary.avgOverallScore, 76);
  assert.equal(summary.radarAverages[0]?.dimension, '岗位准备度');
  assert.equal(summary.radarAverages[0]?.avgScore, 62);
  assert.equal(summary.topCompanies[0]?.company, 'Google');
  assert.equal(summary.topCompanies[0]?.zeroAnswer, 1);
  assert.equal(matchesOutcomeFilter(items[0], 'with_report'), true);
  assert.equal(matchesOutcomeFilter(items[1], 'zero_answer'), true);
  assert.equal(matchesOutcomeFilter(items[1], 'has_errors'), true);
  assert.equal(matchesOutcomeFilter(items[1], 'has_feedback'), true);
});

test('mergeInterviewTranscript aligns turn metadata, latency, and inline report annotations', () => {
  const { transcript, avgResponseSec } = mergeInterviewTranscript({
    messages: [
      { role: 'interviewer', content: 'Why Stripe?', round: 1, interviewerId: 16 },
      { role: 'candidate', content: 'Because of developer-first infrastructure.', round: 1 },
    ],
    turns: [
      {
        turn_index: 0,
        round: 1,
        role: 'interviewer',
        content: 'Why Stripe?',
        input_source: 'system',
        interviewer_id: 16,
        dimension: '文化/价值观匹配',
        intent_key: 'motivation',
        scenario_key: null,
        created_at: '2026-12-28T08:00:00.000Z',
      },
      {
        turn_index: 1,
        round: 1,
        role: 'candidate',
        content: 'Because of developer-first infrastructure.',
        input_source: 'asr',
        interviewer_id: null,
        dimension: null,
        intent_key: null,
        scenario_key: null,
        created_at: '2026-12-28T08:00:08.500Z',
      },
    ],
    report: {
      annotations: [{ msgIndex: 1, label: '亮点回答', note: '准确切中产品定位，可再补具体经历。' }],
    },
    interviewerNameMap: new Map([[16, 'Max Turner']]),
  });

  assert.equal(transcript.length, 2);
  assert.equal(transcript[0]?.interviewerName, 'Max Turner');
  assert.equal(transcript[0]?.dimension, '文化/价值观匹配');
  assert.equal(transcript[1]?.inputSource, 'asr');
  assert.equal(transcript[1]?.responseLatencySec, 8.5);
  assert.equal(transcript[1]?.annotations.length, 1);
  assert.equal(avgResponseSec, 8.5);
});

test('formatInterviewReplayMarkdown exports readable coaching digest', () => {
  const detail: AdminInterviewDetail = {
    session: {
      id: 42,
      user_id: 'u1',
      target_company: 'Stripe',
      job_id: 100,
      job_title: 'Backend Engineer',
      job_description: 'Build payment APIs',
      interview_type: 'technical',
      mode: 'single',
      total_rounds: 1,
      current_round: 1,
      language: 'en',
      evaluation_mode: 'dual',
      practice_mode: 'fresh',
      voice_route: 'doubao',
      status: 'completed',
      ended_reason: 'round_end',
      report_generation_status: 'done',
      overall_score: 84,
      report_grade: 'B',
      summary: null,
      dna_source: 'curated',
      dna_version: 2,
      active_seconds: 180,
      billed_minutes: 3,
      billed_credits: 6,
      created_at: '2026-12-28T08:00:00Z',
      updated_at: '2026-12-28T08:03:00Z',
      completed_at: '2026-12-28T08:03:00Z',
    },
    student: { userId: 'u1', publicCode: 'LV-12345678', displayName: 'Alice', emailHandle: 'alice@uni.edu' },
    resume: null,
    interviewers: [],
    stats: {
      durationSec: 180,
      candidateTurns: 1,
      skippedTurns: 0,
      interviewerTurns: 1,
      candidateChars: 40,
      avgResponseSec: 8.5,
      voiceSeconds: 45,
      totalTokens: 1200,
      errorCount: 0,
      inputSources: ['asr'],
    },
    diagnosticTags: [],
    transcript: [
      {
        index: 0,
        role: 'interviewer',
        content: 'Why Stripe?',
        round: 1,
        interviewerId: 16,
        interviewerName: 'Max Turner',
        inputSource: 'system',
        dimension: null,
        intentKey: null,
        scenarioKey: null,
        createdAt: null,
        responseLatencySec: null,
        skipped: false,
        charCount: 11,
        annotations: [],
      },
      {
        index: 1,
        role: 'candidate',
        content: 'Because of developer-first infrastructure.',
        round: 1,
        interviewerId: null,
        interviewerName: null,
        inputSource: 'asr',
        dimension: null,
        intentKey: null,
        scenarioKey: null,
        createdAt: null,
        responseLatencySec: 8.5,
        skipped: false,
        charCount: 42,
        annotations: [{ label: '亮点回答', note: '切中定位' }],
      },
    ],
    questions: [],
    report: {
      verdict: { hireLevel: 'Hire', grade: 'B', headline: 'Solid engineering depth' },
      radar: [{ dimension: '技术/专业硬实力', score: 85, grade: 'B+', diagnosis: 'Strong systems fundamentals' }],
    },
    feedback: null,
    usageEvents: [],
    dnaSnapshot: null,
    contextDigest: null,
  };
  const md = formatInterviewReplayMarkdown(detail);
  assert.ok(md.includes('# 模拟面试复盘记录 #42'));
  assert.ok(md.includes('Stripe — Backend Engineer'));
  assert.ok(md.includes('AI 批注（亮点回答）'));
});

test('admin-nav parses and builds /admin/interviews routes accurately', () => {
  assert.deepEqual(parseOpsLocation('/admin/interviews', ''), { view: 'interviews', sessionId: undefined });
  assert.deepEqual(parseOpsLocation('/admin/interviews', '?session=56'), { view: 'interviews', sessionId: 56 });
  assert.equal(buildOpsUrl({ view: 'interviews' }), '/admin/interviews');
  assert.equal(buildOpsUrl({ view: 'interviews', sessionId: 56 }), '/admin/interviews?session=56');
});

console.log(`ALL ${passed} ADMIN INTERVIEWS TESTS PASSED`);
