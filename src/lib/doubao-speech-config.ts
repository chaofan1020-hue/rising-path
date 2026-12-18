export class DoubaoSpeechConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DoubaoSpeechConfigError';
  }
}

function readIntegerEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new DoubaoSpeechConfigError(
      `${name} 配置无效，请设置为 ${min} 到 ${max} 之间的整数`,
    );
  }
  return parsed;
}

export function getDoubaoSpeechApiKey(): string {
  const apiKey = process.env.DOUBAO_SPEECH_API_KEY?.trim();
  if (!apiKey) {
    throw new DoubaoSpeechConfigError(
      '豆包语音未配置，请设置 DOUBAO_SPEECH_API_KEY',
    );
  }
  return apiKey;
}

export function getDoubaoSpeechBaseUrl(): string {
  const raw = process.env.DOUBAO_SPEECH_BASE_URL?.trim() || 'https://openspeech.bytedance.com';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('invalid protocol');
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch {
    throw new DoubaoSpeechConfigError(
      'DOUBAO_SPEECH_BASE_URL 配置无效，请设置完整的 http(s) 地址',
    );
  }
}

export function getDoubaoSpeechWsBaseUrl(): string {
  const parsed = new URL(getDoubaoSpeechBaseUrl());
  parsed.protocol = parsed.protocol === 'http:' ? 'ws:' : 'wss:';
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
}

export function getDoubaoTtsModel(): string {
  return process.env.DOUBAO_TTS_MODEL?.trim() || 'seed-tts-3.0';
}

export function getDoubaoTtsSampleRate(): 16000 | 24000 | 44100 {
  const raw = process.env.DOUBAO_TTS_SAMPLE_RATE?.trim();
  if (!raw) return 24000;
  const parsed = Number(raw);
  if (parsed === 16000 || parsed === 24000 || parsed === 44100) return parsed;
  throw new DoubaoSpeechConfigError(
    'DOUBAO_TTS_SAMPLE_RATE 配置无效，仅支持 16000、24000 或 44100',
  );
}

export function getDoubaoTtsMp3BitRate(): number {
  return readIntegerEnv('DOUBAO_TTS_MP3_BIT_RATE', 64000, 32000, 320000);
}

export function getDoubaoTtsTimeoutMs(): number {
  const name = process.env.DOUBAO_TTS_TIMEOUT_MS?.trim() ? 'DOUBAO_TTS_TIMEOUT_MS' : 'TTS_TIMEOUT_MS';
  return readIntegerEnv(name, 30_000, 5_000, 120_000);
}

export function getDoubaoAsrModel(): string {
  return process.env.DOUBAO_ASR_MODEL?.trim() || 'seed-asr-2.0';
}

export function getDoubaoAsrResourceId(): string {
  return process.env.DOUBAO_ASR_RESOURCE_ID?.trim() || 'volc.seedasr.sauc.duration';
}

export function getDoubaoAsrTimeoutMs(): number {
  return readIntegerEnv('DOUBAO_ASR_TIMEOUT_MS', 30_000, 5_000, 120_000);
}

export function getDoubaoAsrRealtimeTimeoutMs(): number {
  return readIntegerEnv('DOUBAO_ASR_REALTIME_TIMEOUT_MS', 15_000, 5_000, 120_000);
}

export function getDoubaoAsrMaxActiveStreams(): number {
  return readIntegerEnv('DOUBAO_ASR_MAX_ACTIVE_STREAMS', 10, 1, 1_000);
}

export function getDoubaoAsrIdleCloseMs(): number {
  return readIntegerEnv('DOUBAO_ASR_IDLE_CLOSE_MS', 10_000, 2_000, 60_000);
}

export function getDoubaoAsrEndWindowSizeMs(): number {
  return readIntegerEnv('DOUBAO_ASR_END_WINDOW_SIZE_MS', 800, 200, 3_000);
}
