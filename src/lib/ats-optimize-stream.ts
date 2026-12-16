// SSE contract for POST /api/ai/optimize (`stream: true` or
// `Accept: text/event-stream`). Kept free of Next.js / route dependencies so the
// event encoding, stage order and progress throttling are unit-testable.

export type AtsOptimizeStage = 'precheck' | 'diagnose' | 'generate' | 'verify' | 'score' | 'save';

export type AtsOptimizeStreamEvent =
  | { type: 'stage'; stage: Exclude<AtsOptimizeStage, 'generate'> }
  | { type: 'stage'; stage: 'generate'; expectedChars: number }
  | { type: 'progress'; stage: 'generate'; chars: number }
  | { type: 'result'; data: unknown }
  | { type: 'error'; error: string; status: number; code?: string };

export type AtsOptimizeStreamEmit = (event: AtsOptimizeStreamEvent) => void;

export function encodeAtsOptimizeSseEvent(event: AtsOptimizeStreamEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

export function wantsAtsOptimizeStream(input: {
  acceptHeader?: string | null;
  body?: unknown;
}): boolean {
  const body = input.body;
  const bodyRequestsStream = Boolean(
    body && typeof body === 'object' && (body as { stream?: unknown }).stream === true,
  );
  const acceptRequestsStream = (input.acceptHeader || '').toLowerCase().includes('text/event-stream');
  return bodyRequestsStream || acceptRequestsStream;
}

export interface AtsOptimizeProgressReporter {
  /** Add newly generated characters; emits at most once per interval. */
  add(deltaChars: number): void;
  /** Emit the final accumulated count before the generate stage ends. */
  flush(): void;
}

export function createAtsOptimizeProgressReporter(input: {
  emit: AtsOptimizeStreamEmit;
  intervalMs?: number;
  now?: () => number;
}): AtsOptimizeProgressReporter {
  const intervalMs = input.intervalMs ?? 200;
  const now = input.now ?? Date.now;
  let chars = 0;
  let lastEmittedChars = -1;
  let lastEmittedAt = Number.NEGATIVE_INFINITY;

  const emitCurrent = () => {
    if (chars === lastEmittedChars) return;
    lastEmittedChars = chars;
    lastEmittedAt = now();
    input.emit({ type: 'progress', stage: 'generate', chars });
  };

  return {
    add(deltaChars) {
      if (!Number.isFinite(deltaChars) || deltaChars <= 0) return;
      chars += Math.floor(deltaChars);
      if (now() - lastEmittedAt >= intervalMs) emitCurrent();
    },
    flush() {
      // Always leave the client with the true final count, even when the last
      // chunk arrived inside the throttle window or nothing was generated.
      emitCurrent();
    },
  };
}

export interface AtsOptimizeStreamChannel {
  precheck(): void;
  diagnose(): void;
  generate(expectedChars: number): void;
  addGeneratedChars(deltaChars: number): void;
  flushGeneratedChars(): void;
  verify(): void;
  score(): void;
  save(): void;
  result(data: unknown): void;
  error(input: { error: string; status: number; code?: string }): void;
}

export function createAtsOptimizeStreamChannel(input: {
  emit: AtsOptimizeStreamEmit;
  intervalMs?: number;
  now?: () => number;
}): AtsOptimizeStreamChannel {
  const progress = createAtsOptimizeProgressReporter({
    emit: input.emit,
    intervalMs: input.intervalMs,
    now: input.now,
  });
  return {
    precheck: () => input.emit({ type: 'stage', stage: 'precheck' }),
    diagnose: () => input.emit({ type: 'stage', stage: 'diagnose' }),
    generate: (expectedChars) => input.emit({
      type: 'stage',
      stage: 'generate',
      expectedChars: Math.max(1, Math.floor(expectedChars)),
    }),
    addGeneratedChars: (deltaChars) => progress.add(deltaChars),
    flushGeneratedChars: () => progress.flush(),
    verify: () => input.emit({ type: 'stage', stage: 'verify' }),
    score: () => input.emit({ type: 'stage', stage: 'score' }),
    save: () => input.emit({ type: 'stage', stage: 'save' }),
    result: (data) => input.emit({ type: 'result', data }),
    error: ({ error, status, code }) => input.emit({
      type: 'error',
      error,
      status,
      ...(code ? { code } : {}),
    }),
  };
}
