import { randomUUID } from 'node:crypto';
import {
  DoubaoSpeechConfigError,
  getDoubaoSpeechApiKey,
  getDoubaoSpeechBaseUrl,
  getDoubaoTtsModel,
  getDoubaoTtsMp3BitRate,
  getDoubaoTtsSampleRate,
  getDoubaoTtsTimeoutMs,
} from './doubao-speech-config';
import {
  DEFAULT_DOUBAO_VOICES,
  VERIFIED_DOUBAO_V3_VOICES,
  getActiveDefaultVoiceId,
  getCatalogVoices,
  isRuntimeManagedVoiceId,
  isValidDoubaoVoiceIdFormat,
  normalizeDoubaoVoiceIdInput,
  type VoiceGender,
  type VoiceLanguage,
} from './interview-voice-catalog';
import type { InterviewVoiceStyle } from './interview-company-context';

export type TTSProvider = 'doubao';

export interface TTSRequest {
  text: string;
  language?: string;
  speaker?: string;
  allowDirectSpeaker?: boolean;
  speechRate?: number;
  loudnessRate?: number;
  pitch?: number;
  voiceStyle?: InterviewVoiceStyle;
  userId?: string;
}

export interface TTSResult {
  audio: ArrayBuffer;
  contentType: string;
  provider: TTSProvider;
  model: string;
  requestId: string | null;
  voiceId: string;
  sampleRate: number;
  bitRate?: number;
  usageCharacters: number | null;
}

export interface TTSProviderClient {
  synthesize(request: TTSRequest): Promise<TTSResult>;
}

export class TTSProviderConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TTSProviderConfigError';
  }
}

export interface DoubaoTtsStreamOptions {
  text: string;
  language?: string;
  speaker?: string;
  allowDirectSpeaker?: boolean;
  speechRate?: number;
  loudnessRate?: number;
  pitch?: number;
  voiceStyle?: InterviewVoiceStyle;
  format: 'pcm' | 'mp3';
  sampleRate?: 16000 | 24000 | 44100;
  bitRate?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
  onAudioChunk: (chunk: Buffer) => void | Promise<void>;
}

export interface DoubaoTtsStreamSummary {
  voiceId: string;
  model: string;
  sampleRate: number;
  requestId: string;
  sessionId: string | null;
  usageCharacters: number | null;
  audioBytes: number;
}

interface DoubaoTtsStreamEvent {
  event?: string;
  audio?: string;
  session_id?: string;
  is_final?: boolean;
  reason?: string;
  error?: string;
  message?: string;
  code?: number | string;
  usage?: {
    characters?: number;
  };
}

function wrapConfigError(error: unknown): never {
  if (error instanceof TTSProviderConfigError) throw error;
  if (error instanceof DoubaoSpeechConfigError) {
    throw new TTSProviderConfigError(error.message);
  }
  throw error;
}

export function getTTSProvider(): TTSProvider {
  const provider = process.env.TTS_PROVIDER?.trim().toLowerCase() || 'doubao';
  if (provider === 'doubao') return provider;
  throw new TTSProviderConfigError('TTS_PROVIDER 只支持 doubao');
}

function normalizeLanguage(language?: string): VoiceLanguage {
  return language?.toLowerCase().startsWith('en') ? 'en' : 'zh';
}

export function normalizeSpeechRate(speechRate?: number): number {
  const rate = typeof speechRate === 'number' && Number.isFinite(speechRate) && speechRate >= -50 && speechRate <= 100
    ? speechRate
    : 0;
  return Number(Math.max(0.8, Math.min(1.4, 1 + rate / 250)).toFixed(3));
}

export function normalizeVolume(loudnessRate?: number): number {
  const rate = typeof loudnessRate === 'number' && Number.isFinite(loudnessRate) && loudnessRate >= -50 && loudnessRate <= 100
    ? loudnessRate
    : 0;
  return Number(Math.max(0.7, Math.min(1.5, 1 + rate / 200)).toFixed(3));
}

// Seed TTS 3.0 expects an integer semitone offset (`pitch: 0` = neutral).
// Keep neutral pitch (0) by default so neural voices never sound distorted or unnatural.
export function normalizePitch(pitch?: number, _voiceStyle?: InterviewVoiceStyle): number {
  if (typeof pitch === 'number' && Number.isFinite(pitch)) {
    return Math.max(-6, Math.min(6, Math.round(pitch)));
  }
  return 0;
}

/**
 * Optimizes candidate-visible interviewer text for natural spoken synthesis on
 * ByteDance Seed TTS 3.0 without altering what the user reads in the transcript:
 * removes stray markdown symbols, smooths slash-separated tokens, and converts
 * explicit light laughter cues on warm/creative styles into native vocal tags.
 */
export function prepareTextForDoubaoTts(
  rawText: string,
  options: { language: VoiceLanguage; voiceStyle?: InterviewVoiceStyle },
): string {
  let text = rawText
    .replace(/\r?\n+/g, ' ')
    .replace(/[*_`~#]+/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  // Smooth written slashes so TTS doesn't pause awkwardly or spell "斜杠"
  text = text.replace(/\bA\/B\b/gi, 'AB');
  text = text.replace(/([\u4e00-\u9fff])\/([\u4e00-\u9fff])/g, '$1和$2');
  text = text.replace(/([A-Za-z]{2,})\/([A-Za-z]{2,})/g, '$1 or $2');

  // Remove parenthetical wrappers while keeping their spoken content natural
  text = text.replace(/[（(]([^（）()]{1,28})[）)]/g, '，$1，');
  text = text.replace(/，{2,}/g, '，').replace(/^，+/, '');

  // Subtle non-verbal Seed TTS 3.0 vocal cues ONLY when the text itself already
  // carries an explicit lighthearted cue for warm/creative personas.
  if (options.voiceStyle === 'warm' || options.voiceStyle === 'creative') {
    if (options.language === 'zh') {
      text = text.replace(/^(哈哈|呵呵)[，,！!\s]*/, '[轻笑]');
    } else {
      text = text.replace(/^(haha|heh)[,!\s]+/i, '[chuckles] ');
    }
  }

  return text.slice(0, 2000).trim();
}

function isDoubaoV3VoiceId(value: string): boolean {
  const cleaned = normalizeDoubaoVoiceIdInput(value);
  if (!cleaned || /^interview_(zh|en)_/i.test(cleaned)) return false;
  if (VERIFIED_DOUBAO_V3_VOICES.has(cleaned) || isRuntimeManagedVoiceId(cleaned)) {
    return true;
  }
  if (/^multi_[a-z0-9_-]+_v3_[a-z0-9_]+$/i.test(cleaned)) {
    return true;
  }
  // Allow standard Doubao Seed TTS / Volcengine speaker IDs configured by admins
  if (/^(zh|en|ja|ko|es|pt|fr|de|ICL|S|BV)[_-][A-Za-z0-9_.-]{3,110}$/i.test(cleaned)) {
    return isValidDoubaoVoiceIdFormat(cleaned);
  }
  return false;
}

function configuredSemanticVoice(language: VoiceLanguage, speaker?: string): string | null {
  const match = speaker?.trim().match(/^interview_(zh|en)_(analytical|direct|warm|executive|creative|balanced)_(female|male)$/);
  if (!match || match[1] !== language) return null;
  const [, , style, gender] = match as unknown as [string, VoiceLanguage, InterviewVoiceStyle, VoiceGender];
  const prefix = `DOUBAO_VOICE_${language.toUpperCase()}_${style.toUpperCase()}`;
  const envVoice = process.env[`${prefix}_${gender.toUpperCase()}`]?.trim()
    || process.env[prefix]?.trim();
  if (envVoice) return envVoice;
  const catalogMatch = getCatalogVoices(language).find(
    (voice) => voice.gender === gender && voice.styles.includes(style),
  );
  return catalogMatch?.id ?? null;
}

export function resolveDoubaoVoiceId(language: VoiceLanguage, speaker?: string): string {
  const requested = speaker?.trim();
  if (requested && isDoubaoV3VoiceId(requested)) {
    return normalizeDoubaoVoiceIdInput(requested);
  }

  const semanticVoice = configuredSemanticVoice(language, requested);
  if (semanticVoice) {
    return normalizeDoubaoVoiceIdInput(semanticVoice);
  }

  const envDefault = language === 'en'
    ? process.env.DOUBAO_VOICE_EN?.trim()
    : process.env.DOUBAO_VOICE_ZH?.trim();
  if (envDefault) {
    return normalizeDoubaoVoiceIdInput(envDefault);
  }

  return getActiveDefaultVoiceId(language) || DEFAULT_DOUBAO_VOICES[language];
}

function buildCombinedSignal(timeoutMs: number, externalSignal?: AbortSignal): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timeout = setTimeout(() => {
    controller.abort(new Error(`豆包 TTS 请求超时（>${timeoutMs}ms）`));
  }, timeoutMs);

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason ?? new Error('TTS request cancelled'));
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      onExternalAbort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timeout);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

export async function streamDoubaoTTS(options: DoubaoTtsStreamOptions): Promise<DoubaoTtsStreamSummary> {
  let apiKey: string;
  let baseUrl: string;
  let model: string;
  let sampleRate: 16000 | 24000 | 44100;
  let timeoutMs: number;
  try {
    apiKey = getDoubaoSpeechApiKey();
    baseUrl = getDoubaoSpeechBaseUrl();
    model = getDoubaoTtsModel();
    sampleRate = options.sampleRate ?? getDoubaoTtsSampleRate();
    timeoutMs = options.timeoutMs ?? getDoubaoTtsTimeoutMs();
  } catch (error) {
    wrapConfigError(error);
  }

  const language = normalizeLanguage(options.language);
  const directCandidate = options.allowDirectSpeaker && options.speaker
    ? normalizeDoubaoVoiceIdInput(options.speaker)
    : null;
  const voiceId = directCandidate && isValidDoubaoVoiceIdFormat(directCandidate)
    ? directCandidate
    : resolveDoubaoVoiceId(language, options.speaker);
  const spokenText = prepareTextForDoubaoTts(options.text, {
    language,
    voiceStyle: options.voiceStyle,
  });
  const requestId = randomUUID();
  const endpoint = `${baseUrl}/api/v3/text-to-speech/${encodeURIComponent(voiceId)}/streaming`;
  const outputFormat = options.format === 'mp3'
    ? {
        format: 'mp3',
        sample_rate: sampleRate,
        bit_rate: options.bitRate ?? getDoubaoTtsMp3BitRate(),
      }
    : {
        format: 'pcm',
        sample_rate: sampleRate,
      };

  const { signal, cleanup } = buildCombinedSignal(timeoutMs, options.signal);
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Api-Key': apiKey,
        'X-Api-Request-Id': requestId,
      },
      body: JSON.stringify({
        text: spokenText,
        output_format: outputFormat,
        voice_settings: {
          speed: normalizeSpeechRate(options.speechRate),
          volume: normalizeVolume(options.loudnessRate),
          pitch: normalizePitch(options.pitch, options.voiceStyle),
        },
      }),
      signal,
    });

    if (!response.ok) {
      const detail = (await response.text()).slice(0, 500);
      throw new Error(`豆包 TTS 请求失败（${response.status}）：${detail}`);
    }

    let sessionId: string | null = null;
    let usageCharacters: number | null = null;
    let audioBytes = 0;

    const handleLine = async (rawLine: string) => {
      const line = rawLine.trim();
      if (!line) return;
      let event: DoubaoTtsStreamEvent;
      try {
        event = JSON.parse(line) as DoubaoTtsStreamEvent;
      } catch {
        throw new Error(`豆包 TTS 返回了无法解析的事件：${line.slice(0, 200)}`);
      }
      if (event.session_id && !sessionId) {
        sessionId = event.session_id;
      }
      if (event.event === 'error' || (event.code !== undefined && Number(event.code) !== 0 && Number(event.code) !== 20000000)) {
        throw new Error(`豆包 TTS 合成失败：${event.message || event.error || String(event.code || 'unknown')}`);
      }
      if (event.event === 'audio' && typeof event.audio === 'string' && event.audio.length > 0) {
        const chunk = Buffer.from(event.audio, 'base64');
        if (chunk.byteLength > 0) {
          audioBytes += chunk.byteLength;
          await options.onAudioChunk(chunk);
        }
      }
      if (event.event === 'final' && typeof event.usage?.characters === 'number' && Number.isFinite(event.usage.characters)) {
        usageCharacters = event.usage.characters;
      }
    };

    if (response.body && typeof response.body.getReader === 'function') {
      const reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffered = '';
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffered += decoder.decode(value, { stream: true });
          let newlineIndex = buffered.indexOf('\n');
          while (newlineIndex !== -1) {
            const line = buffered.slice(0, newlineIndex);
            buffered = buffered.slice(newlineIndex + 1);
            await handleLine(line);
            newlineIndex = buffered.indexOf('\n');
          }
        }
        buffered += decoder.decode();
        if (buffered.trim()) {
          await handleLine(buffered);
        }
      } finally {
        reader.releaseLock();
      }
    } else {
      const rawText = await response.text();
      for (const line of rawText.split('\n')) {
        await handleLine(line);
      }
    }

    return {
      voiceId,
      model,
      sampleRate,
      requestId,
      sessionId,
      usageCharacters,
      audioBytes,
    };
  } finally {
    cleanup();
  }
}

export function createTTSProviderClient(options: { requestHeaders?: Headers } = {}): TTSProviderClient {
  void options;
  getTTSProvider();
  try {
    getDoubaoSpeechApiKey();
    getDoubaoSpeechBaseUrl();
  } catch (error) {
    wrapConfigError(error);
  }

  return {
    async synthesize(request) {
      const sampleRate = getDoubaoTtsSampleRate();
      const bitRate = getDoubaoTtsMp3BitRate();
      const chunks: Buffer[] = [];
      const summary = await streamDoubaoTTS({
        text: request.text.slice(0, 2000),
        language: request.language,
        speaker: request.speaker,
        allowDirectSpeaker: request.allowDirectSpeaker,
        speechRate: request.speechRate,
        loudnessRate: request.loudnessRate,
        pitch: request.pitch,
        voiceStyle: request.voiceStyle,
        format: 'mp3',
        sampleRate,
        bitRate,
        onAudioChunk: (chunk) => {
          chunks.push(chunk);
        },
      });
      const merged = Buffer.concat(chunks);
      const audio = merged.buffer.slice(merged.byteOffset, merged.byteOffset + merged.byteLength);
      return {
        audio,
        contentType: 'audio/mpeg',
        provider: 'doubao',
        model: summary.model,
        requestId: summary.sessionId || summary.requestId,
        voiceId: summary.voiceId,
        sampleRate: summary.sampleRate,
        bitRate,
        usageCharacters: summary.usageCharacters,
      };
    },
  };
}
