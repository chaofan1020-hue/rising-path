import assert from 'node:assert/strict';
import {
  createTTSProviderClient,
  getTTSProvider,
  normalizePitch,
  normalizeSpeechRate,
  normalizeVolume,
  prepareTextForDoubaoTts,
  resolveDoubaoVoiceId,
  streamDoubaoTTS,
  TTSProviderConfigError,
} from '../src/lib/tts-provider';
import { assignSessionVoiceConfigs } from '../src/lib/voice-config';
import {
  buildPersonalizedOpening,
  buildVoiceStyleFillerBlock,
  extractRecentInterviewerOpeners,
  VERIFIED_DOUBAO_V3_VOICES,
} from '../src/lib/interview-voice-catalog';
import { buildInterviewContextDigest } from '../src/lib/interview-context-memory';
import { INTERVIEWERS } from '../src/lib/interviewers';

const ENV_KEYS = [
  'TTS_PROVIDER',
  'DOUBAO_SPEECH_API_KEY',
  'DOUBAO_SPEECH_BASE_URL',
  'DOUBAO_TTS_MODEL',
  'DOUBAO_TTS_SAMPLE_RATE',
  'DOUBAO_TTS_MP3_BIT_RATE',
  'DOUBAO_VOICE_ZH',
  'DOUBAO_VOICE_EN',
] as const;

const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

function restoreEnv() {
  for (const key of ENV_KEYS) {
    const value = savedEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

async function runTests() {
  const originalFetch = globalThis.fetch;
  try {
    process.env.TTS_PROVIDER = 'doubao';
    process.env.DOUBAO_SPEECH_API_KEY = 'test-doubao-key';
    process.env.DOUBAO_SPEECH_BASE_URL = 'https://openspeech.example.test';
    process.env.DOUBAO_TTS_MODEL = 'seed-tts-3.0';
    process.env.DOUBAO_TTS_SAMPLE_RATE = '24000';
    process.env.DOUBAO_TTS_MP3_BIT_RATE = '64000';
    delete process.env.DOUBAO_VOICE_ZH;
    delete process.env.DOUBAO_VOICE_EN;

    assert.equal(getTTSProvider(), 'doubao');

    process.env.TTS_PROVIDER = 'cartesia';
    assert.throws(() => getTTSProvider(), TTSProviderConfigError);

    delete process.env.TTS_PROVIDER;
    assert.equal(getTTSProvider(), 'doubao');

    // Voice resolution: direct v3 ID, semantic voice, default fallback
    assert.equal(
      resolveDoubaoVoiceId('zh', 'multi_female_xiaohe_v3_uranus_bigtts'),
      'multi_female_xiaohe_v3_uranus_bigtts',
    );
    assert.equal(
      resolveDoubaoVoiceId('en', 'doubao:multi_male_alex_v3_uranus_bigtts'),
      'multi_male_alex_v3_uranus_bigtts',
    );
    assert.ok(VERIFIED_DOUBAO_V3_VOICES.has(resolveDoubaoVoiceId('zh')));
    assert.ok(VERIFIED_DOUBAO_V3_VOICES.has(resolveDoubaoVoiceId('en')));
    assert.ok(VERIFIED_DOUBAO_V3_VOICES.has(resolveDoubaoVoiceId('en', 'interview_en_analytical_male')));

    assert.equal(normalizeSpeechRate(0), 1);
    assert.ok(normalizeSpeechRate(25) > 1);
    assert.ok(normalizeSpeechRate(-25) < 1);
    assert.equal(normalizeVolume(0), 1);
    assert.equal(normalizePitch(undefined, 'balanced'), 0);
    assert.equal(normalizePitch(undefined, 'executive'), -1);
    assert.equal(normalizePitch(undefined, 'creative'), 1);
    assert.equal(Number.isInteger(normalizePitch(2.7)), true);

    // Spoken text optimization for Seed TTS 3.0
    assert.equal(
      prepareTextForDoubaoTts('**A/B**测试和性能/成本怎么权衡？', { language: 'zh', voiceStyle: 'analytical' }),
      'AB测试和性能和成本怎么权衡？',
    );
    assert.equal(
      prepareTextForDoubaoTts('哈哈，这个角度挺巧的。', { language: 'zh', voiceStyle: 'creative' }),
      '[轻笑]这个角度挺巧的。',
    );
    assert.equal(
      prepareTextForDoubaoTts('Haha, fair enough — tell me more.', { language: 'en', voiceStyle: 'warm' }),
      '[chuckles] fair enough — tell me more.',
    );

    // HTTP MP3 synthesize (JSONL stream decoding)
    const fakeMp3Part1 = Buffer.from([0x49, 0x44, 0x33, 0x04]);
    const fakeMp3Part2 = Buffer.from([0x00, 0x01, 0x02, 0x03]);
    globalThis.fetch = async (input, init) => {
      assert.equal(
        String(input),
        'https://openspeech.example.test/api/v3/text-to-speech/multi_male_alex_v3_uranus_bigtts/streaming',
      );
      const headers = new Headers(init?.headers);
      assert.equal(headers.get('x-api-key'), 'test-doubao-key');
      assert.ok(headers.get('x-api-request-id'));
      assert.equal(headers.get('x-api-resource-id'), null);

      const body = JSON.parse(String(init?.body)) as {
        text: string;
        output_format: { format: string; sample_rate: number; bit_rate?: number };
        voice_settings: { speed: number; volume: number; pitch: number };
      };
      assert.equal(body.text, 'Right, let us dig into that trade-off.');
      assert.equal(body.output_format.format, 'mp3');
      assert.equal(body.output_format.sample_rate, 24000);
      assert.equal(body.output_format.bit_rate, 64000);
      assert.equal(body.voice_settings.speed, 1);

      const jsonl = [
        JSON.stringify({ session_id: 'sess-mp3-1', event: 'ready' }),
        JSON.stringify({ audio: fakeMp3Part1.toString('base64'), event: 'audio' }),
        JSON.stringify({ audio: fakeMp3Part2.toString('base64'), event: 'audio' }),
        JSON.stringify({ event: 'final', is_final: true, usage: { characters: 38 } }),
      ].join('\n');
      return new Response(jsonl, { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    };

    const mp3Result = await createTTSProviderClient().synthesize({
      text: 'Right, let us dig into that trade-off.',
      language: 'en',
      speaker: 'multi_male_alex_v3_uranus_bigtts',
    });
    assert.equal(mp3Result.provider, 'doubao');
    assert.equal(mp3Result.model, 'seed-tts-3.0');
    assert.equal(mp3Result.contentType, 'audio/mpeg');
    assert.equal(mp3Result.requestId, 'sess-mp3-1');
    assert.equal(mp3Result.usageCharacters, 38);
    assert.deepEqual(Buffer.from(mp3Result.audio), Buffer.concat([fakeMp3Part1, fakeMp3Part2]));

    // PCM streaming helper
    const pcmChunks: Buffer[] = [];
    const fakePcm = Buffer.from([0x01, 0x02, 0x03, 0x04, 0x05, 0x06]);
    globalThis.fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as {
        output_format: { format: string; sample_rate: number };
      };
      assert.equal(body.output_format.format, 'pcm');
      assert.equal(body.output_format.sample_rate, 24000);
      const jsonl = [
        JSON.stringify({ session_id: 'sess-pcm-1', event: 'ready' }),
        JSON.stringify({ audio: fakePcm.toString('base64'), event: 'audio' }),
        JSON.stringify({ event: 'final', is_final: true, usage: { characters: 12 } }),
      ].join('\n');
      return new Response(jsonl, { status: 200 });
    };
    const pcmSummary = await streamDoubaoTTS({
      text: '嗯，明白。展开说说？',
      language: 'zh',
      speaker: 'multi_female_vv_v3_uranus_bigtts',
      format: 'pcm',
      onAudioChunk: (chunk) => {
        pcmChunks.push(chunk);
      },
    });
    assert.equal(pcmSummary.sessionId, 'sess-pcm-1');
    assert.equal(pcmSummary.usageCharacters, 12);
    assert.deepEqual(Buffer.concat(pcmChunks), fakePcm);

    // Session-seeded random voice assignment:
    // 1) Deterministic within the same sessionSeed
    // 2) Distinct across multi-round Gauntlet interviewers
    // 3) Varies randomly across different session seeds for the same job & interviewer
    const samplePanel = INTERVIEWERS.slice(0, 4);
    const runA1 = assignSessionVoiceConfigs(samplePanel, 'zh', { style: 'analytical', source: 'job_fallback' }, 'seed-alpha');
    const runA2 = assignSessionVoiceConfigs(samplePanel, 'zh', { style: 'analytical', source: 'job_fallback' }, 'seed-alpha');
    assert.deepEqual([...runA1.entries()], [...runA2.entries()]);
    const uniqueVoicesInGauntlet = new Set([...runA1.values()].map((cfg) => cfg.voice));
    assert.equal(uniqueVoicesInGauntlet.size, samplePanel.length);
    for (const cfg of runA1.values()) {
      assert.ok(VERIFIED_DOUBAO_V3_VOICES.has(cfg.voice), `Expected verified v3 voice, got ${cfg.voice}`);
      assert.ok(!cfg.voice.startsWith('cartesia:'));
    }

    const pickedAcrossSessions = new Set<string>();
    for (let i = 0; i < 20; i += 1) {
      const cfg = assignSessionVoiceConfigs([samplePanel[0]], 'zh', { style: 'direct', source: 'job_fallback' }, `session-${i}`).get(samplePanel[0].id)!;
      pickedAcrossSessions.add(cfg.voice);
    }
    assert.ok(pickedAcrossSessions.size >= 2, 'Expected session seed randomization across multiple sessions');

    // Job-matched filler prompts, anti-repetition opener guard, & personalized resume-grounded openings
    const recentOpeners = extractRecentInterviewerOpeners([
      { role: 'interviewer', content: '嗯，明白。具体指标是多少？' },
      { role: 'candidate', content: '延迟降了 40%。' },
      { role: 'interviewer', content: '行，换个角度聊聊架构。' },
    ], 'zh');
    assert.deepEqual(recentOpeners, ['嗯', '行']);
    const zhFillerBlock = buildVoiceStyleFillerBlock('direct', 'zh', {
      turnNumber: 3,
      sessionSeed: 'seed-xyz',
      recentOpeners,
      planAction: 'probe',
    });
    assert.ok(zhFillerBlock.includes('direct'));
    assert.ok(zhFillerBlock.includes('禁止复读开头'));
    assert.ok(buildVoiceStyleFillerBlock('warm', 'en', { turnNumber: 2, recentOpeners: ['Mm-hmm'] }).includes('ANTI-REPETITION'));

    const digest = buildInterviewContextDigest({
      language: 'zh',
      company: 'Stripe',
      title: 'Backend Engineer',
      direction: 'Backend',
      jobDescription: 'High throughput distributed payment systems',
      profile: {
        internships: [{ company: 'ByteDance', role: '低延迟网关后端实习' }],
        skills: ['Go', 'Redis', 'Kubernetes'],
      },
    });
    const openings = new Set<string>();
    for (let i = 0; i < 12; i += 1) {
      openings.add(buildPersonalizedOpening({
        language: 'zh',
        interviewer: samplePanel[0],
        jobTitle: 'Backend Engineer',
        voiceStyle: 'analytical',
        digest,
        sessionSeed: `open-seed-${i}`,
      }));
    }
    assert.ok(openings.size >= 4, `Expected varied openings across sessions, got ${openings.size}`);
    assert.ok([...openings].some((text) => text.includes('ByteDance')), 'Expected resume-anchored opening');
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv();
  }
}

void runTests().then(() => {
  console.log('Doubao TTS provider & voice randomization tests passed');
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
