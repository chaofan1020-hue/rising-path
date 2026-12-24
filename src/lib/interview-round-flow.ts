import type { InterviewVoiceStyle } from './interview-company-context';
import { deterministicIndex } from './interview-voice-catalog';

export type InterviewTurnAction = 'continue' | 'round_end' | 'session_complete';

export const SKIP_TURN_MARKERS = new Set(['（跳过本题）', '(Skipped this question)']);
export const MAX_SKIPS_PER_ROUND = 4;

export function isSkippedCandidateMessage(content: string | null | undefined): boolean {
  if (!content) return false;
  return SKIP_TURN_MARKERS.has(content.trim());
}

export function countRoundProgress(
  messages: ReadonlyArray<{ role: string; content?: string | null; round?: number | null }>,
  currentRound: number,
): { substantiveAnswers: number; skippedTurns: number } {
  let substantiveAnswers = 0;
  let skippedTurns = 0;
  for (const m of messages) {
    if (m.role !== 'candidate' || (m.round ?? 1) !== currentRound) continue;
    if (isSkippedCandidateMessage(m.content)) {
      skippedTurns += 1;
    } else if ((m.content || '').trim()) {
      substantiveAnswers += 1;
    }
  }
  return { substantiveAnswers, skippedTurns };
}

export function decideInterviewTurnAction({
  isTimeout,
  isLastRound,
  answersThisRound,
  questionQuota,
  skippedTurnsThisRound = 0,
  maxSkipsPerRound = MAX_SKIPS_PER_ROUND,
}: {
  isTimeout: boolean;
  isLastRound: boolean;
  answersThisRound: number;
  questionQuota: number;
  skippedTurnsThisRound?: number;
  maxSkipsPerRound?: number;
}): InterviewTurnAction {
  if (isTimeout || answersThisRound >= questionQuota || skippedTurnsThisRound >= maxSkipsPerRound) {
    return isLastRound ? 'session_complete' : 'round_end';
  }
  return 'continue';
}

function pick(list: string[], seed?: string | null): string {
  if (!seed) return list[0];
  return list[deterministicIndex(seed, list.length)] || list[0];
}

/**
 * Round boundaries are deterministic. Letting a streamed model response
 * contain a last question while the state already advances orphaned that
 * question under the next interviewer.
 */
export function buildInterviewRoundClosing({
  language,
  action,
  timedOut,
  earlyExit = false,
  voiceStyle = 'balanced',
  sessionSeed,
}: {
  language: 'zh' | 'en';
  action: Exclude<InterviewTurnAction, 'continue'>;
  timedOut: boolean;
  earlyExit?: boolean;
  voiceStyle?: InterviewVoiceStyle;
  sessionSeed?: string | null;
}): string {
  const seed = sessionSeed ? `${sessionSeed}:close:${action}:${voiceStyle}` : null;

  if (language === 'en') {
    if (action === 'session_complete') {
      if (earlyExit) {
        return pick([
          'Alright, thank you for your time today. We have enough signal from our conversation, so we’ll wrap up here and follow up with the outcome.',
          'Thanks for walking me through that. We’ll stop here for today and share next steps through the platform.',
        ], seed);
      }
      if (timedOut) {
        return pick([
          'We are right at time, so let us wrap up today’s interview here. Thanks for coming in.',
          'Looks like we hit the clock, so we will end today’s session here. Appreciate your time.',
        ], seed);
      }
      return pick([
        'Alright, that concludes our interview today. Thanks for walking me through your work.',
        'Got everything I needed. Thanks for your time today, and that concludes the interview.',
        'That covers what I wanted to explore today. Appreciate the conversation, and we will wrap up here.',
      ], seed);
    }
    if (timedOut) {
      return pick([
        'We are at time for this round, so I will hand you over to the next interviewer shortly.',
        'That brings this round to time. Hang tight, the next interviewer will jump in right after.',
      ], seed);
    }
    return pick([
      'Great, that is everything for my round. I will pass you along to the next interviewer in a moment.',
      'Alright, I have what I need for this round. The next interviewer will join you shortly.',
      'Thanks for walking me through that. We will pause here and bring in the next interviewer.',
    ], seed);
  }

  if (action === 'session_complete') {
    if (earlyExit) {
      return pick([
        '好，今天聊得差不多了，信息已经够用，我们先在这里结束面试，后续结果会通过平台同步给你。',
        '感谢你的时间。基于今天的交流，我们先在这里结束面试，结果会尽快在平台通知。',
      ], seed);
    }
    if (timedOut) {
      return pick([
        '时间刚好到了，今天的面试咱们就先聊到这儿，辛苦了。',
        '本场时间已到，今天的面试先在这里收尾，感谢你的时间。',
      ], seed);
    }
    return pick([
      '行，我这边想问的都聊得差不多了，今天的面试就先到这儿，感谢你的时间。',
      '好，今天的信息量挺充分的，那我们就先在这里结束，辛苦了。',
      '了解，我这边没有更多问题了，今天的面试到这里就告一段落。',
    ], seed);
  }
  if (timedOut) {
    return pick([
      '本轮时间差不多到了，我这边先收尾，下一位面试官马上进来接着聊。',
      '时间到了，这轮先到这儿，稍等一下下一位面试官会直接接入。',
    ], seed);
  }
  return pick([
    '行，我这轮想看的点都聊到了，先到这儿，下一位面试官很快进来。',
    '好，这一轮先聊到这里，稍等片刻，下一位面试官会接着跟你聊。',
    '明白，那我这轮就先收尾了，下一位面试官马上接入。',
  ], seed);
}
