import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { gunzipSync, gzipSync } from 'node:zlib';
import type WebSocket from 'ws';
import { ASRProviderConfigError, recognizeWithDoubao } from '../src/lib/asr-provider';
import {
  buildDoubaoAsrAudioFrame,
  buildDoubaoAsrFullClientRequest,
  parseDoubaoAsrServerFrame,
  splitDoubaoUtterances,
} from '../src/lib/asr-realtime-provider';
import { extractSessionAsrHotwords } from '../src/lib/interview-asr-hotwords';
import { buildInterviewContextDigest } from '../src/lib/interview-context-memory';

function buildMockServerResponseFrame(payload: Record<string, unknown>, isFinal: boolean): Buffer {
  const flags = isFinal ? 0x03 : 0x01;
  const header = Buffer.from([0x11, (0x09 << 4) | flags, (0x01 << 4) | 0x01, 0x00]);
  const seq = Buffer.alloc(4);
  seq.writeInt32BE(isFinal ? -2 : 1, 0);
  const body = gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'));
  const size = Buffer.alloc(4);
  size.writeUInt32BE(body.byteLength, 0);
  return Buffer.concat([header, seq, size, body]);
}

function makeFakeWavBase64(): string {
  const pcm = Buffer.alloc(320, 0x01);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.byteLength, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24);
  header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.byteLength, 40);
  return Buffer.concat([header, pcm]).toString('base64');
}

async function main() {
  const savedKey = process.env.DOUBAO_SPEECH_API_KEY;
  const savedModel = process.env.DOUBAO_ASR_MODEL;

  try {
    // Missing API key throws ASRProviderConfigError
    delete process.env.DOUBAO_SPEECH_API_KEY;
    await assert.rejects(
      () => recognizeWithDoubao({ audioBase64: makeFakeWavBase64(), audioMimeType: 'audio/wav' }),
      ASRProviderConfigError,
    );

    process.env.DOUBAO_SPEECH_API_KEY = 'test-doubao-asr-key';
    process.env.DOUBAO_ASR_MODEL = 'seed-asr-2.0';

    // Verify session hotwords extraction & SAUC corpus.context injection
    const digest = buildInterviewContextDigest({
      language: 'zh',
      company: 'Stripe',
      title: 'Staff Backend Engineer',
      jobDescription: 'Distributed payment ledger with Kafka and PostgreSQL',
      profile: {
        skills: ['Kubernetes', 'PyTorch', 'ClickHouse'],
        projects: [{ name: 'Liorvix Gateway', description: 'Low latency proxy' }],
      },
    });
    const hotwords = extractSessionAsrHotwords({ targetCompany: 'Stripe', digest, language: 'zh' });
    assert.ok(hotwords.includes('Stripe'));
    assert.ok(hotwords.includes('Kubernetes'));
    assert.ok(hotwords.includes('ClickHouse'));

    // Verify SAUC binary frame builders and utterance splitter
    const initFrame = buildDoubaoAsrFullClientRequest({ uid: 'u1', mode: 'async', language: 'zh', hotwords });
    assert.equal(initFrame[0], 0x11);
    assert.equal(initFrame[1], 0x10);
    const initJson = JSON.parse(gunzipSync(initFrame.subarray(8)).toString('utf8')) as {
      audio?: { language?: string };
      request?: { corpus?: { context?: string } };
    };
    assert.equal(initJson.audio?.language, undefined);
    const corpusContext = JSON.parse(initJson.request?.corpus?.context || '{}') as { hotwords?: Array<{ word: string }> };
    assert.ok(corpusContext.hotwords?.some((item) => item.word === 'Stripe'));

    const enInitFrame = buildDoubaoAsrFullClientRequest({ uid: 'u1', mode: 'async', language: 'en', hotwords });
    const enInitJson = JSON.parse(gunzipSync(enInitFrame.subarray(8)).toString('utf8')) as {
      audio?: { language?: string };
    };
    assert.equal(enInitJson.audio?.language, 'en-US');

    const enSplit = splitDoubaoUtterances({
      text: "Yes, I'm sure. So I led the project.",
      utterances: [
        { text: "Yes, I'm sure.", definite: true },
        { text: 'So I led the project.', definite: true },
      ],
    }, 'en');
    assert.equal(enSplit.confirmedText, "Yes, I'm sure. So I led the project.");

    const audioFrame = buildDoubaoAsrAudioFrame(Buffer.from([1, 2, 3, 4]), true);
    assert.equal(audioFrame[1], 0x22);

    const parsedPartial = parseDoubaoAsrServerFrame(buildMockServerResponseFrame({
      audio_info: { duration: 1500 },
      result: {
        text: '你好，我在做后端。',
        utterances: [
          { text: '你好，', definite: true },
          { text: '我在做后端。', definite: false },
        ],
      },
    }, false));
    assert.equal(parsedPartial.kind, 'response');
    if (parsedPartial.kind === 'response') {
      assert.equal(parsedPartial.isFinal, false);
      const split = splitDoubaoUtterances(parsedPartial.payload.result);
      assert.equal(split.confirmedText, '你好，');
      assert.equal(split.draftText, '我在做后端。');
    }

    // Verify one-shot recognizeWithDoubao via mock SAUC socket
    const sentFrames: Buffer[] = [];
    const result = await recognizeWithDoubao(
      {
        audioBase64: makeFakeWavBase64(),
        audioMimeType: 'audio/wav',
        language: 'zh',
      },
      {
        createSocket: () => {
          const mock = new EventEmitter() as EventEmitter & {
            readyState: number;
            send: (data: Buffer) => void;
            close: () => void;
            terminate: () => void;
          };
          mock.readyState = 1;
          mock.send = (data: Buffer) => {
            sentFrames.push(Buffer.from(data));
            const flags = data[1] & 0x0f;
            if ((data[1] >> 4) === 0x02 && flags === 0x02) {
              setImmediate(() => {
                mock.emit('message', buildMockServerResponseFrame({
                  audio_info: { duration: 3120 },
                  result: { text: '你好，Liorvix 面试官。' },
                }, true));
              });
            }
          };
          mock.close = () => {
            mock.readyState = 3;
          };
          mock.terminate = () => {
            mock.readyState = 3;
          };
          setImmediate(() => mock.emit('open'));
          return mock as unknown as WebSocket;
        },
      },
    );

    assert.equal(sentFrames.length, 2); // 1 full client request + 1 final audio frame
    assert.equal(result.text, '你好，Liorvix 面试官。');
    assert.equal(result.audioBytes, 364);
    assert.equal(result.usage.inputAudioSeconds, 3.12);
    assert.equal(result.usage.model, 'seed-asr-2.0');
    assert.equal(result.usage.usageSource, 'actual');

    // Verify English one-shot ASR strips stray CJK hesitation fillers and sends en-US
    const enSentFrames: Buffer[] = [];
    const enResult = await recognizeWithDoubao(
      {
        audioBase64: makeFakeWavBase64(),
        audioMimeType: 'audio/wav',
        language: 'en',
      },
      {
        createSocket: () => {
          const mock = new EventEmitter() as EventEmitter & {
            readyState: number;
            send: (data: Buffer) => void;
            close: () => void;
            terminate: () => void;
          };
          mock.readyState = 1;
          mock.send = (data: Buffer) => {
            enSentFrames.push(Buffer.from(data));
            const flags = data[1] & 0x0f;
            if ((data[1] >> 4) === 0x02 && flags === 0x02) {
              setImmediate(() => {
                mock.emit('message', buildMockServerResponseFrame({
                  audio_info: { duration: 2400 },
                  result: { text: "Yes, I'm sure. 嗯 So I led the forecast review." },
                }, true));
              });
            }
          };
          mock.close = () => { mock.readyState = 3; };
          mock.terminate = () => { mock.readyState = 3; };
          setImmediate(() => mock.emit('open'));
          return mock as unknown as WebSocket;
        },
      },
    );
    const enReqPayload = JSON.parse(gunzipSync(enSentFrames[0].subarray(8)).toString('utf8')) as {
      audio?: { language?: string };
    };
    assert.equal(enReqPayload.audio?.language, 'en-US');
    assert.equal(enResult.text, "Yes, I'm sure. So I led the forecast review.");
  } finally {
    if (savedKey === undefined) delete process.env.DOUBAO_SPEECH_API_KEY;
    else process.env.DOUBAO_SPEECH_API_KEY = savedKey;
    if (savedModel === undefined) delete process.env.DOUBAO_ASR_MODEL;
    else process.env.DOUBAO_ASR_MODEL = savedModel;
  }
}

void main().then(() => {
  console.log('Doubao ASR provider tests passed');
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
