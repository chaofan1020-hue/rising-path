// Unit tests for the ATS optimize SSE contract (`src/lib/ats-optimize-stream.ts`).
//
// The route's non-stream JSON contract is unchanged; these assertions pin the
// stream trigger, the wire encoding, stage order and progress throttling.

import assert from 'node:assert/strict';
import {
  encodeAtsOptimizeSseEvent,
  createAtsOptimizeStreamChannel,
  wantsAtsOptimizeStream,
  type AtsOptimizeStreamEvent,
} from '@/lib/ats-optimize-stream';

// --- Stream trigger ---------------------------------------------------------
assert.equal(wantsAtsOptimizeStream({ body: { stream: true } }), true);
assert.equal(wantsAtsOptimizeStream({ body: { stream: false }, acceptHeader: 'application/json' }), false);
assert.equal(wantsAtsOptimizeStream({ body: { stream: 'true' } }), false);
assert.equal(wantsAtsOptimizeStream({ body: null, acceptHeader: 'text/event-stream' }), true);
assert.equal(wantsAtsOptimizeStream({ body: {}, acceptHeader: 'TEXT/EVENT-STREAM; q=0.9' }), true);
assert.equal(wantsAtsOptimizeStream({ body: undefined, acceptHeader: undefined }), false);

// --- Wire encoding ----------------------------------------------------------
assert.equal(
  encodeAtsOptimizeSseEvent({ type: 'stage', stage: 'precheck' }),
  'data: {"type":"stage","stage":"precheck"}\n\n',
);
assert.equal(
  encodeAtsOptimizeSseEvent({ type: 'stage', stage: 'generate', expectedChars: 2400 }),
  'data: {"type":"stage","stage":"generate","expectedChars":2400}\n\n',
);
assert.equal(
  encodeAtsOptimizeSseEvent({ type: 'progress', stage: 'generate', chars: 42 }),
  'data: {"type":"progress","stage":"generate","chars":42}\n\n',
);
assert.equal(
  encodeAtsOptimizeSseEvent({
    type: 'error',
    error: 'AI返回的简历优化结果格式无效，请重试',
    status: 502,
  }),
  'data: {"type":"error","error":"AI返回的简历优化结果格式无效，请重试","status":502}\n\n',
);
assert.equal(
  encodeAtsOptimizeSseEvent({ type: 'error', error: '当前内测额度已用完，请等待额度恢复', status: 429, code: 'BETA_QUOTA_EXCEEDED' }),
  'data: {"type":"error","error":"当前内测额度已用完，请等待额度恢复","status":429,"code":"BETA_QUOTA_EXCEEDED"}\n\n',
);

// --- Stage order + progress throttling --------------------------------------
let clock = 0;
const events: AtsOptimizeStreamEvent[] = [];
const channel = createAtsOptimizeStreamChannel({
  emit: (event) => events.push(event),
  intervalMs: 200,
  now: () => clock,
});

channel.precheck();
channel.diagnose();
channel.generate(2400.7);
channel.addGeneratedChars(100); // first chunk emits immediately
clock += 100;
channel.addGeneratedChars(50); // inside throttle window: no event
clock += 150;
channel.addGeneratedChars(20); // emits cumulative 170
clock += 10;
channel.addGeneratedChars(30); // inside throttle window: no event
channel.flushGeneratedChars(); // final flush must still emit the true final count
channel.verify();
channel.score();
channel.save();
channel.result({ ok: true });

assert.deepEqual(events, [
  { type: 'stage', stage: 'precheck' },
  { type: 'stage', stage: 'diagnose' },
  { type: 'stage', stage: 'generate', expectedChars: 2400 },
  { type: 'progress', stage: 'generate', chars: 100 },
  { type: 'progress', stage: 'generate', chars: 170 },
  { type: 'progress', stage: 'generate', chars: 200 },
  { type: 'stage', stage: 'verify' },
  { type: 'stage', stage: 'score' },
  { type: 'stage', stage: 'save' },
  { type: 'result', data: { ok: true } },
]);
assert.deepEqual(
  events.filter((event) => event.type === 'stage').map((event) => event.stage),
  ['precheck', 'diagnose', 'generate', 'verify', 'score', 'save'],
);

// Flush with no generated characters still closes out the generate stage.
const emptyEvents: AtsOptimizeStreamEvent[] = [];
const emptyChannel = createAtsOptimizeStreamChannel({ emit: (event) => emptyEvents.push(event) });
emptyChannel.generate(800);
emptyChannel.flushGeneratedChars();
assert.deepEqual(emptyEvents, [
  { type: 'stage', stage: 'generate', expectedChars: 800 },
  { type: 'progress', stage: 'generate', chars: 0 },
]);

console.log('ATS optimize SSE tests passed (trigger, encoding, stage order, progress throttle).');
