import { randomUUID } from 'node:crypto';
import type WebSocket from 'ws';
import {
  DoubaoSpeechConfigError,
  getDoubaoAsrModel,
  getDoubaoAsrTimeoutMs,
  getDoubaoSpeechApiKey,
} from './doubao-speech-config';
import {
  buildDoubaoAsrAudioFrame,
  buildDoubaoAsrFullClientRequest,
  createDoubaoRealtimeASRSocket,
  parseDoubaoAsrServerFrame,
  RealtimeASRProviderConfigError,
  type DoubaoAsrAudioConfig,
} from './asr-realtime-provider';
import { sanitizeRecognizedTranscript } from './interview-transcript';

export interface ASRRequest {
  audioBase64: string;
  audioMimeType?: string;
  language?: string;
  hotwords?: string[];
}

export interface ASRUsage {
  inputAudioSeconds: number | null;
  audioTokens: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  requestId: string | null;
  model: string | null;
  usageSource: 'actual' | 'unknown';
}

export interface ASRResult {
  text: string;
  language?: string;
  emotion?: string;
  audioBytes: number | null;
  usage: ASRUsage;
}

export class ASRProviderConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ASRProviderConfigError';
  }
}

export interface RecognizeWithDoubaoOptions {
  createSocket?: (connectId: string, timeoutMs: number) => WebSocket;
}

const ONESHOT_CHUNK_BYTES = 16_000;

function decodeAudioBase64(audioBase64: string): Buffer {
  const encoded = audioBase64.replace(/^data:[^,]+,/, '').replace(/\s/g, '');
  if (!encoded || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) {
    throw new Error('empty audio: 无效的音频编码数据');
  }
  const buffer = Buffer.from(encoded, 'base64');
  if (buffer.byteLength === 0) {
    throw new Error('empty audio: 音频内容为空');
  }
  return buffer;
}

function detectAudioConfig(audioBuffer: Buffer, audioMimeType?: string): DoubaoAsrAudioConfig {
  const mime = (audioMimeType || '').toLowerCase();
  const isWavHeader = audioBuffer.byteLength >= 12
    && audioBuffer.subarray(0, 4).toString('ascii') === 'RIFF'
    && audioBuffer.subarray(8, 12).toString('ascii') === 'WAVE';
  if (isWavHeader || mime.includes('wav')) {
    return { format: 'wav' };
  }
  if (mime.includes('ogg') || mime.includes('opus')) {
    return { format: 'ogg' };
  }
  if (mime.includes('mp3') || mime.includes('mpeg')) {
    return { format: 'mp3' };
  }
  return { format: 'pcm', rate: 16000, bits: 16, channel: 1 };
}

function wrapConfigError(error: unknown): never {
  if (error instanceof ASRProviderConfigError) throw error;
  if (error instanceof DoubaoSpeechConfigError || error instanceof RealtimeASRProviderConfigError) {
    throw new ASRProviderConfigError(error.message);
  }
  throw error;
}

export async function recognizeWithDoubao(
  request: ASRRequest,
  options: RecognizeWithDoubaoOptions = {},
): Promise<ASRResult> {
  let timeoutMs: number;
  let model: string;
  try {
    getDoubaoSpeechApiKey();
    timeoutMs = getDoubaoAsrTimeoutMs();
    model = getDoubaoAsrModel();
  } catch (error) {
    wrapConfigError(error);
  }

  const audioBuffer = decodeAudioBase64(request.audioBase64);
  const audioConfig = detectAudioConfig(audioBuffer, request.audioMimeType);
  const speechLanguage: 'zh' | 'en' = request.language === 'en' ? 'en' : 'zh';
  const connectId = randomUUID();

  let socket: WebSocket;
  try {
    socket = options.createSocket
      ? options.createSocket(connectId, timeoutMs)
      : createDoubaoRealtimeASRSocket('nostream', { connectId, timeoutMs });
  } catch (error) {
    wrapConfigError(error);
  }

  return await new Promise<ASRResult>((resolve, reject) => {
    let settled = false;
    let latestText = '';
    let durationMs: number | null = null;

    const finish = (outcome: { ok: true; value: ASRResult } | { ok: false; error: Error }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (socket.readyState === 1 /* OPEN */) socket.close(1000);
        else if (socket.readyState === 0 /* CONNECTING */) socket.terminate();
      } catch {
        // Socket may already be closed.
      }
      if (outcome.ok) resolve(outcome.value);
      else reject(outcome.error);
    };

    const timer = setTimeout(() => {
      finish({ ok: false, error: new Error(`豆包 ASR 请求超时（>${timeoutMs}ms）`) });
    }, timeoutMs);

    socket.on('open', () => {
      try {
        socket.send(buildDoubaoAsrFullClientRequest({
          uid: 'liorvix-http-asr',
          audio: audioConfig,
          mode: 'nostream',
          language: speechLanguage,
          hotwords: request.hotwords,
        }));

        for (let offset = 0; offset < audioBuffer.byteLength; offset += ONESHOT_CHUNK_BYTES) {
          const end = Math.min(offset + ONESHOT_CHUNK_BYTES, audioBuffer.byteLength);
          const slice = audioBuffer.subarray(offset, end);
          const isLast = end >= audioBuffer.byteLength;
          socket.send(buildDoubaoAsrAudioFrame(slice, isLast));
        }
      } catch (error) {
        finish({
          ok: false,
          error: error instanceof Error ? error : new Error('豆包 ASR 发送音频失败'),
        });
      }
    });

    socket.on('message', (raw) => {
      const buffer = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer);
      const frame = parseDoubaoAsrServerFrame(buffer);
      if (frame.kind === 'error') {
        finish({
          ok: false,
          error: new Error(`豆包 ASR 请求失败（${frame.code}）：${frame.message}`),
        });
        return;
      }

      if (typeof frame.payload.result?.text === 'string' && frame.payload.result.text.trim()) {
        latestText = frame.payload.result.text.trim();
      }
      if (typeof frame.payload.audio_info?.duration === 'number' && Number.isFinite(frame.payload.audio_info.duration) && frame.payload.audio_info.duration >= 0) {
        durationMs = frame.payload.audio_info.duration;
      }

      if (frame.isFinal) {
        const inputAudioSeconds = durationMs !== null ? Number((durationMs / 1000).toFixed(3)) : null;
        const cleanedText = sanitizeRecognizedTranscript(latestText, speechLanguage);
        finish({
          ok: true,
          value: {
            text: cleanedText,
            language: request.language,
            audioBytes: audioBuffer.byteLength,
            usage: {
              inputAudioSeconds,
              audioTokens: null,
              inputTokens: null,
              outputTokens: null,
              totalTokens: null,
              requestId: connectId,
              model,
              usageSource: inputAudioSeconds !== null ? 'actual' : 'unknown',
            },
          },
        });
      }
    });

    socket.on('error', (error) => {
      finish({
        ok: false,
        error: new Error(`豆包 ASR 连接失败：${error instanceof Error ? error.message : String(error)}`),
      });
    });

    socket.on('close', () => {
      if (settled) return;
      const inputAudioSeconds = durationMs !== null ? Number((durationMs / 1000).toFixed(3)) : null;
      if (latestText || durationMs !== null) {
        const cleanedText = sanitizeRecognizedTranscript(latestText, speechLanguage);
        finish({
          ok: true,
          value: {
            text: cleanedText,
            language: request.language,
            audioBytes: audioBuffer.byteLength,
            usage: {
              inputAudioSeconds,
              audioTokens: null,
              inputTokens: null,
              outputTokens: null,
              totalTokens: null,
              requestId: connectId,
              model,
              usageSource: inputAudioSeconds !== null ? 'actual' : 'unknown',
            },
          },
        });
      } else {
        finish({ ok: false, error: new Error('豆包 ASR 连接意外关闭') });
      }
    });
  });
}
