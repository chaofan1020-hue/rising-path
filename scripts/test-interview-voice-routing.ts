import assert from 'node:assert/strict';
import {
  getEffectiveInterviewTTSProvider,
  parseInterviewVoiceRoute,
  resolveInterviewVoiceRoute,
} from '../src/lib/interview-voice-routing';

assert.equal(resolveInterviewVoiceRoute('United States').id, 'doubao_seed');
assert.equal(resolveInterviewVoiceRoute('North America').asrProvider, 'doubao_seed_asr');
assert.equal(resolveInterviewVoiceRoute('New York').ttsProvider, 'doubao_seed_tts');
assert.equal(resolveInterviewVoiceRoute('英国 London').market, 'overseas');
assert.equal(resolveInterviewVoiceRoute('Singapore').ttsProvider, 'doubao_seed_tts');
assert.equal(resolveInterviewVoiceRoute('中国北京').id, 'doubao_seed');
assert.equal(resolveInterviewVoiceRoute('中国北京').market, 'domestic');
assert.equal(resolveInterviewVoiceRoute('cn_t1').asrProvider, 'doubao_seed_asr');
assert.equal(resolveInterviewVoiceRoute('unknown-market').id, 'doubao_seed');

// Legacy DB values still resolve cleanly to Doubao Speech
assert.equal(parseInterviewVoiceRoute('overseas_cartesia')?.id, 'doubao_seed');
assert.equal(parseInterviewVoiceRoute('domestic_alibaba')?.id, 'doubao_seed');
assert.equal(parseInterviewVoiceRoute('doubao_seed')?.id, 'doubao_seed');
assert.equal(parseInterviewVoiceRoute(null), null);

assert.deepEqual(getEffectiveInterviewTTSProvider(resolveInterviewVoiceRoute('中国')), {
  provider: 'doubao_seed_tts',
  fallback: false,
  fallbackReason: null,
});

console.log('interview voice routing checks passed');
