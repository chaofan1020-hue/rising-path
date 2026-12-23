import { z } from 'zod';
import { randomUUID } from 'node:crypto';

export const clientRequestIdSchema = z.string().trim().min(8).max(80).regex(/^[A-Za-z0-9._:-]+$/);

// 候选人回答可来自实时 ASR、HTTP ASR 回退或无音频设备时的文字输入。
// `system` 仅用于开场、轮次切换和超时收尾等服务端控制动作。
export const interviewInputSourceSchema = z.enum(['asr', 'asr_fallback', 'typed', 'system']).default('system');

export const interviewSummaryRequestSchema = z.object({
  sessionId: z.number().int().positive(),
  language: z.enum(['zh', 'en']).optional(),
  locale: z.string().trim().max(20).optional(),
}).strict();

export const interviewFeedbackRequestSchema = z.object({
  sessionId: z.number().int().positive(),
  realismScore: z.number().int().min(1).max(10),
  feedbackText: z.string().trim().max(2000).optional(),
  locale: z.string().trim().max(20).optional(),
}).strict();

export const realtimeTicketRequestSchema = z.object({
  sessionId: z.number().int().positive(),
  capability: z.enum(['asr', 'tts']),
}).strict();

export type InterviewInputSource = z.infer<typeof interviewInputSourceSchema>;
export type CandidateTurnInputSource = 'asr' | 'asr_fallback' | 'typed';

// PostgreSQL `commit_interview_turn` requires every `role = 'candidate'` turn to carry
// a non-system input_source (`asr` | `asr_fallback` | `typed`). Candidate-initiated
// UI control turns such as `skipQuestion` may arrive with `inputSource: 'system'` and
// must normalize to `'typed'` before DB commit.
export function resolveCandidateTurnInputSource(inputSource: InterviewInputSource): CandidateTurnInputSource {
  return inputSource === 'asr' || inputSource === 'asr_fallback' || inputSource === 'typed'
    ? inputSource
    : 'typed';
}

export function createSseEvent<T extends Record<string, unknown>>(
  type: string,
  payload: T,
  context: { requestId?: string; revision?: number } = {},
) {
  return {
    type,
    eventId: randomUUID(),
    requestId: context.requestId ?? null,
    revision: context.revision ?? null,
    ...payload,
  };
}

export interface SseStreamState {
  closed: boolean;
}

export function isSseControllerClosedError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as Error & { code?: unknown }).code;
  if (code === 'ERR_INVALID_STATE') return true;
  return /controller is already closed|cannot close|stream is not writable/i.test(error.message);
}

export function enqueueSseEvent(
  controller: ReadableStreamDefaultController<Uint8Array>,
  encoder: TextEncoder,
  type: string,
  payload: Record<string, unknown>,
  context: { requestId?: string; revision?: number } = {},
  state?: SseStreamState,
): boolean {
  if (state?.closed) return false;
  try {
    controller.enqueue(encoder.encode(`data: ${JSON.stringify(createSseEvent(type, payload, context))}\n\n`));
    return true;
  } catch (error) {
    if (isSseControllerClosedError(error)) {
      if (state) state.closed = true;
      return false;
    }
    throw error;
  }
}

export function closeSseController(
  controller: ReadableStreamDefaultController<Uint8Array>,
  state?: SseStreamState,
): void {
  if (state?.closed) return;
  if (state) state.closed = true;
  try {
    controller.close();
  } catch (error) {
    if (!isSseControllerClosedError(error)) throw error;
  }
}
