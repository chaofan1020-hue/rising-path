import { randomUUID } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import WebSocket from 'ws';
import {
  DoubaoSpeechConfigError,
  getDoubaoAsrEndWindowSizeMs,
  getDoubaoAsrRealtimeTimeoutMs,
  getDoubaoAsrResourceId,
  getDoubaoSpeechApiKey,
  getDoubaoSpeechWsBaseUrl,
} from './doubao-speech-config';

export const INTERVIEW_ASR_WS_PATH = '/ws/interview/asr';

// Volcengine SAUC recommends 200 ms packets for 16 kHz 16-bit mono PCM (6400 bytes).
export const DOUBAO_ASR_PCM_CHUNK_BYTES = 6_400;

export class RealtimeASRProviderConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RealtimeASRProviderConfigError';
  }
}

export type DoubaoAsrSocketMode = 'async' | 'nostream';

export interface DoubaoAsrAudioConfig {
  format: 'pcm' | 'wav' | 'ogg' | 'mp3';
  rate?: number;
  bits?: number;
  channel?: number;
  language?: string;
}

export interface DoubaoAsrUtterance {
  text?: string;
  start_time?: number;
  end_time?: number;
  definite?: boolean;
}

export interface DoubaoAsrServerPayload {
  audio_info?: {
    duration?: number;
  };
  result?: {
    text?: string;
    utterances?: DoubaoAsrUtterance[];
  };
}

export type ParsedDoubaoAsrFrame =
  | {
      kind: 'response';
      isFinal: boolean;
      sequence: number | null;
      payload: DoubaoAsrServerPayload;
    }
  | {
      kind: 'error';
      code: number;
      message: string;
    };

const PROTOCOL_VERSION = 0x01;
const HEADER_SIZE_WORDS = 0x01; // 4 bytes
const MSG_TYPE_FULL_CLIENT_REQUEST = 0x01;
const MSG_TYPE_AUDIO_ONLY_REQUEST = 0x02;
const MSG_TYPE_SERVER_RESPONSE = 0x09;
const MSG_TYPE_SERVER_ERROR = 0x0f;
const FLAG_NONE = 0x00;
const FLAG_POS_SEQUENCE = 0x01;
const FLAG_LAST_PACKET = 0x02;
const FLAG_NEG_SEQUENCE = 0x03;
const SERIAL_NONE = 0x00;
const SERIAL_JSON = 0x01;
const COMP_NONE = 0x00;
const COMP_GZIP = 0x01;

function wrapConfigError(error: unknown): never {
  if (error instanceof RealtimeASRProviderConfigError) throw error;
  if (error instanceof DoubaoSpeechConfigError) {
    throw new RealtimeASRProviderConfigError(error.message);
  }
  throw error;
}

function buildSaucFrame(
  msgType: number,
  flags: number,
  serialization: number,
  compression: number,
  payload: Buffer,
): Buffer {
  const header = Buffer.from([
    (PROTOCOL_VERSION << 4) | HEADER_SIZE_WORDS,
    (msgType << 4) | (flags & 0x0f),
    ((serialization & 0x0f) << 4) | (compression & 0x0f),
    0x00,
  ]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(payload.byteLength, 0);
  return Buffer.concat([header, size, payload]);
}

export function getDoubaoAsrEndpoint(mode: DoubaoAsrSocketMode = 'async'): string {
  try {
    const wsBase = getDoubaoSpeechWsBaseUrl();
    const path = mode === 'nostream' ? '/api/v3/sauc/bigmodel_nostream' : '/api/v3/sauc/bigmodel_async';
    return `${wsBase}${path}`;
  } catch (error) {
    wrapConfigError(error);
  }
}

export function createDoubaoRealtimeASRSocket(
  mode: DoubaoAsrSocketMode = 'async',
  options: { connectId?: string; timeoutMs?: number } = {},
): WebSocket {
  let apiKey: string;
  let resourceId: string;
  let timeoutMs: number;
  let endpoint: string;
  try {
    apiKey = getDoubaoSpeechApiKey();
    resourceId = getDoubaoAsrResourceId();
    timeoutMs = options.timeoutMs ?? getDoubaoAsrRealtimeTimeoutMs();
    endpoint = getDoubaoAsrEndpoint(mode);
  } catch (error) {
    wrapConfigError(error);
  }

  return new WebSocket(endpoint, {
    handshakeTimeout: timeoutMs,
    headers: {
      'X-Api-Key': apiKey,
      'X-Api-Resource-Id': resourceId,
      'X-Api-Connect-Id': options.connectId || randomUUID(),
    },
  });
}

export function buildDoubaoAsrFullClientRequest(options: {
  uid?: string;
  audio?: DoubaoAsrAudioConfig;
  mode?: DoubaoAsrSocketMode;
  language?: 'zh' | 'en';
  endWindowSizeMs?: number;
  hotwords?: string[];
} = {}): Buffer {
  const mode = options.mode ?? 'async';
  const baseAudio: DoubaoAsrAudioConfig = options.audio ?? {
    format: 'pcm',
    rate: 16000,
    bits: 16,
    channel: 1,
  };
  // Lock English interviews to en-US so bilingual Seed-ASR does not decode
  // English hesitation sounds ("um"/"uh"/"mm") as Chinese fillers ("嗯"/"呃").
  // Leave Chinese interviews unset so CN+EN mixed tech terminology stays active.
  const audio: DoubaoAsrAudioConfig =
    options.language === 'en' && !baseAudio.language
      ? { ...baseAudio, language: 'en-US' }
      : baseAudio;
  const endWindowSize = options.endWindowSizeMs ?? getDoubaoAsrEndWindowSizeMs();
  const hotwordEntries = (options.hotwords || [])
    .map((word) => word.trim())
    .filter((word) => word.length >= 2 && word.length <= 32)
    .slice(0, 60)
    .map((word) => ({ word }));
  const payload = {
    user: { uid: options.uid || 'liorvix-interview' },
    audio,
    request: {
      model_name: 'bigmodel',
      enable_itn: true,
      enable_punc: true,
      enable_ddc: true,
      show_utterances: true,
      result_type: 'full',
      ...(mode === 'async'
        ? {
            enable_nonstream: true,
            end_window_size: endWindowSize,
          }
        : {}),
      ...(hotwordEntries.length > 0
        ? {
            corpus: {
              context: JSON.stringify({ hotwords: hotwordEntries }),
            },
          }
        : {}),
    },
  };
  const compressed = gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'));
  return buildSaucFrame(
    MSG_TYPE_FULL_CLIENT_REQUEST,
    FLAG_NONE,
    SERIAL_JSON,
    COMP_GZIP,
    compressed,
  );
}

export function buildDoubaoAsrAudioFrame(audio: Buffer, isLast = false): Buffer {
  const compressed = gzipSync(audio);
  return buildSaucFrame(
    MSG_TYPE_AUDIO_ONLY_REQUEST,
    isLast ? FLAG_LAST_PACKET : FLAG_NONE,
    SERIAL_NONE,
    COMP_GZIP,
    compressed,
  );
}

export function parseDoubaoAsrServerFrame(raw: Buffer): ParsedDoubaoAsrFrame {
  if (raw.byteLength < 8) {
    return { kind: 'error', code: -1, message: '豆包 ASR 返回了过短的数据帧' };
  }
  const headerSize = (raw[0] & 0x0f) * 4;
  const msgType = (raw[1] >> 4) & 0x0f;
  const flags = raw[1] & 0x0f;
  const compression = raw[2] & 0x0f;
  let offset = headerSize;

  if (msgType === MSG_TYPE_SERVER_ERROR) {
    const code = raw.byteLength >= offset + 4 ? raw.readUInt32BE(offset) : -1;
    offset += 4;
    const msgSize = raw.byteLength >= offset + 4 ? raw.readUInt32BE(offset) : 0;
    offset += 4;
    const message = msgSize > 0
      ? raw.subarray(offset, offset + msgSize).toString('utf8')
      : `豆包 ASR 错误（${code}）`;
    return { kind: 'error', code, message };
  }

  if (msgType !== MSG_TYPE_SERVER_RESPONSE) {
    return { kind: 'response', isFinal: false, sequence: null, payload: {} };
  }

  let sequence: number | null = null;
  if (flags === FLAG_POS_SEQUENCE || flags === FLAG_NEG_SEQUENCE) {
    if (raw.byteLength < offset + 4) {
      return { kind: 'error', code: -1, message: '豆包 ASR 帧序号字段截断' };
    }
    sequence = raw.readInt32BE(offset);
    offset += 4;
  }

  if (raw.byteLength < offset + 4) {
    return { kind: 'error', code: -1, message: '豆包 ASR 帧长度字段截断' };
  }
  const payloadSize = raw.readUInt32BE(offset);
  offset += 4;
  let payloadBuf = raw.subarray(offset, offset + payloadSize);
  if (compression === COMP_GZIP && payloadBuf.byteLength > 0) {
    payloadBuf = gunzipSync(payloadBuf);
  }

  let payload: DoubaoAsrServerPayload = {};
  if (payloadBuf.byteLength > 0) {
    try {
      payload = JSON.parse(payloadBuf.toString('utf8')) as DoubaoAsrServerPayload;
    } catch {
      return { kind: 'error', code: -1, message: '豆包 ASR 返回了无法解析的 JSON 负载' };
    }
  }

  const isFinal = flags === FLAG_LAST_PACKET
    || flags === FLAG_NEG_SEQUENCE
    || (sequence !== null && sequence < 0);

  return { kind: 'response', isFinal, sequence, payload };
}

export function splitDoubaoUtterances(
  result?: DoubaoAsrServerPayload['result'],
  language: 'zh' | 'en' = 'zh',
): {
  fullText: string;
  confirmedText: string;
  draftText: string;
} {
  const fullText = String(result?.text || '').trim();
  const utterances = Array.isArray(result?.utterances) ? result.utterances : [];
  if (utterances.length === 0) {
    return { fullText, confirmedText: '', draftText: fullText };
  }
  const confirmedParts: string[] = [];
  const draftParts: string[] = [];
  for (const utterance of utterances) {
    const text = String(utterance?.text || '').trim();
    if (!text) continue;
    if (utterance.definite) confirmedParts.push(text);
    else draftParts.push(text);
  }
  const sep = language === 'en' ? ' ' : '';
  return {
    fullText: fullText || [...confirmedParts, ...draftParts].join(sep || ' ').trim(),
    confirmedText: confirmedParts.join(sep).trim(),
    draftText: draftParts.join(sep).trim(),
  };
}
