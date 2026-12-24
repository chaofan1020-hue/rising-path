import type { IncomingMessage, Server } from 'node:http';
import { createHash } from 'node:crypto';
import WebSocket, { WebSocketServer } from 'ws';
import { getSupabaseClient } from '@/storage/database/supabase-client';
import {
  countTextCharacters,
  estimatePcmDurationSeconds,
  recordAiUsageEvent,
} from '@/lib/ai-usage';
import {
  getDoubaoTtsModel,
  getDoubaoTtsSampleRate,
} from '@/lib/doubao-speech-config';
import type { InterviewVoiceStyle } from '@/lib/interview-company-context';
import {
  parseInterviewVoiceRoute,
  resolveInterviewVoiceRoute,
  type InterviewVoiceRoute,
} from '@/lib/interview-voice-routing';
import { jobReadTable } from '@/lib/job-read-source';
import {
  resolveDoubaoVoiceId,
  streamDoubaoTTS,
} from '@/lib/tts-provider';
import { ensureRuntimeVoiceCatalogLoaded } from '@/lib/interview-voice-store';
import {
  assertActiveInterviewBillingHold,
  recordInterviewActivityAndEnsureHold,
} from '@/lib/interview-billing';

const TTS_WS_PATH = '/ws/interview/tts';
const CLIENT_PROTOCOL = 'rising-path-tts-v1';
const AUTH_PROTOCOL_PREFIX = 'rising-path-auth.';
const MAX_CONNECTION_MS = Number(process.env.INTERVIEW_REALTIME_CONNECTION_MAX_MS || 30 * 60 * 1000);
// Keep persistent TTS WebSocket alive across long candidate answers (browser also pings every 25s).
const IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_ACTIVE_CONNECTIONS = 50;
const MAX_CONNECTIONS_PER_USER = 3;
const MAX_QUEUED_SPEAK_REQUESTS = 32;
const MAX_SPEAK_REQUESTS_PER_CONNECTION = 300;
const MAX_TTS_CHARS_PER_CONNECTION = 35_000;
const BILLING_CHECK_INTERVAL_MS = 30_000;
let activeConnections = 0;
const activeConnectionsByUser = new Map<string, number>();

const VALID_VOICE_STYLES = new Set<InterviewVoiceStyle>([
  'analytical',
  'direct',
  'warm',
  'executive',
  'creative',
  'balanced',
]);

function parseVoiceStyle(value: unknown): InterviewVoiceStyle | undefined {
  return typeof value === 'string' && VALID_VOICE_STYLES.has(value as InterviewVoiceStyle)
    ? (value as InterviewVoiceStyle)
    : undefined;
}

function sendJSON(socket: WebSocket, value: Record<string, unknown>): void {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(value));
}

function rejectUpgrade(socket: import('node:stream').Duplex, status: number, message: string): void {
  const statusText = status === 429 ? 'Too Many Requests' : status === 401 ? 'Unauthorized' : 'Bad Request';
  socket.write(`HTTP/1.1 ${status} ${statusText}\r\nConnection: close\r\n\r\n${message}`);
  socket.destroy();
}

function getProtocols(request: IncomingMessage): string[] {
  const header = request.headers['sec-websocket-protocol'];
  return header ? header.split(',').map((value) => value.trim()).filter(Boolean) : [];
}

function getTicket(request: IncomingMessage): string | null {
  const authProtocol = getProtocols(request).find((protocol) => protocol.startsWith(AUTH_PROTOCOL_PREFIX));
  return authProtocol?.slice(AUTH_PROTOCOL_PREFIX.length).trim() || null;
}

interface AuthenticatedTtsSession {
  userId: string;
  sessionId: number;
  language: 'zh' | 'en';
  voiceRoute: InterviewVoiceRoute;
}

async function authenticateTicket(ticket: string): Promise<AuthenticatedTtsSession | null> {
  try {
    const ticketHash = createHash('sha256').update(ticket).digest('hex');
    const client = getSupabaseClient();
    const { data, error } = await client
      .from('interview_realtime_tickets')
      .select('id, user_id, session_id')
      .eq('ticket_hash', ticketHash)
      .eq('capability', 'tts')
      .is('used_at', null)
      .gt('expires_at', new Date().toISOString())
      .maybeSingle();
    if (error || !data || !data.session_id) return null;

    const { data: session } = await client
      .from('interview_sessions')
      .select('id, status, language, voice_route, job_id')
      .eq('id', data.session_id)
      .eq('user_id', data.user_id)
      .maybeSingle();
    if (!session || session.status !== 'in_progress') return null;

    const holdCheck = await assertActiveInterviewBillingHold({
      sessionId: Number(data.session_id),
      userId: String(data.user_id),
    });
    if (!holdCheck.ok) return null;

    const { data: claimed } = await client
      .from('interview_realtime_tickets')
      .update({ used_at: new Date().toISOString() })
      .eq('id', data.id)
      .is('used_at', null)
      .select('user_id, session_id')
      .maybeSingle();
    if (!claimed?.user_id || !claimed.session_id) return null;

    let voiceRoute = parseInterviewVoiceRoute(session.voice_route);
    if (!voiceRoute && session.job_id) {
      const { data: job } = await client.from(jobReadTable()).select('region').eq('id', session.job_id).maybeSingle();
      voiceRoute = resolveInterviewVoiceRoute(job?.region);
    }

    return {
      userId: claimed.user_id,
      sessionId: Number(claimed.session_id),
      language: session.language === 'en' ? 'en' : 'zh',
      voiceRoute: voiceRoute || resolveInterviewVoiceRoute(null),
    };
  } catch (error) {
    console.error('[Interview TTS WS] Supabase authentication failed:', error);
    return null;
  }
}

interface QueuedSpeakPayload {
  requestId: string;
  text: string;
  speaker?: string;
  speechRate?: number;
  loudnessRate?: number;
  pitch?: number;
  voiceStyle?: InterviewVoiceStyle;
}

interface ActiveTtsRequest {
  requestId: string;
  voiceId: string;
  sampleRate: 16000 | 24000 | 44100;
  outputAudioBytes: number;
  textCharacters: number;
  usageCharacters: number | null;
  upstreamSessionId: string | null;
  startedAt: number;
  firstAudioAt: number | null;
  settled: boolean;
  abortController: AbortController;
}

export type TtsDisconnectEventKind =
  | 'client_cancelled'
  | 'client_disconnected'
  | 'client_socket_error'
  | 'upstream_error';

export interface TtsSettlementOutcome {
  status: 'success' | 'error';
  frameType: 'cancelled' | 'error';
  closedReason: TtsDisconnectEventKind;
  errorMessage: string | null;
}

// Only genuine upstream Doubao/provider failures should count as gateway errors
// in `ai_usage_events`. Browser tab closes, navigation, explicit cancel frames,
// or client-side socket drops terminate playback gracefully without polluting
// Doubao service health metrics.
export function resolveTtsSettlementOnEvent(
  kind: TtsDisconnectEventKind,
  upstreamErrorMessage?: string,
): TtsSettlementOutcome {
  if (kind === 'upstream_error') {
    return {
      status: 'error',
      frameType: 'error',
      closedReason: 'upstream_error',
      errorMessage: upstreamErrorMessage || '豆包 TTS 生成失败',
    };
  }
  return {
    status: 'success',
    frameType: 'cancelled',
    closedReason: kind,
    errorMessage: null,
  };
}

function isClientRequestId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9._:-]{8,80}$/.test(value);
}

function handleConnection(client: WebSocket, auth: AuthenticatedTtsSession): void {
  const { userId, sessionId: ticketSessionId, language: sessionLanguage, voiceRoute } = auth;
  activeConnections += 1;
  activeConnectionsByUser.set(userId, (activeConnectionsByUser.get(userId) || 0) + 1);
  let activeRequest: ActiveTtsRequest | null = null;
  let draining = false;
  let speakRequestCount = 0;
  let totalTtsChars = 0;
  let lastBillingCheckAt = 0;
  const speakQueue: QueuedSpeakPayload[] = [];
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  const connectionTimer = setTimeout(() => client.close(1008, 'TTS connection time limit'), MAX_CONNECTION_MS);
  const touch = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => client.close(1000, 'TTS connection idle timeout'), IDLE_TIMEOUT_MS);
  };
  touch();

  const recordUsage = async (
    request: ActiveTtsRequest,
    status: 'success' | 'error',
    closedReason: string,
    errorMessage: string | null = null,
  ) => {
    const outputAudioSeconds = estimatePcmDurationSeconds(request.outputAudioBytes, request.sampleRate, 1, 16);
    await recordAiUsageEvent({
      userId,
      feature: 'interview_tts_realtime',
      provider: 'doubao',
      modality: 'audio',
      model: getDoubaoTtsModel(),
      requestId: request.requestId,
      status,
      usageSource: outputAudioSeconds !== null ? 'actual' : 'unknown',
      outputAudioSeconds,
      outputAudioBytes: request.outputAudioBytes,
      textCharacters: request.usageCharacters ?? request.textCharacters,
      billingUnit: outputAudioSeconds !== null ? 'audio_seconds' : null,
      billingUnits: outputAudioSeconds,
      measurementSource: outputAudioSeconds !== null ? 'pcm_exact' : 'unknown',
      interviewSessionId: ticketSessionId,
      metadata: {
        audio_format: 'pcm_s16le',
        sample_rate: request.sampleRate,
        channels: 1,
        voice_id: request.voiceId,
        upstream_session_id: request.upstreamSessionId,
        client_request_id: request.requestId,
        voice_route: voiceRoute.id,
        closed_reason: closedReason,
      },
      durationMs: Date.now() - request.startedAt,
      totalMs: Date.now() - request.startedAt,
      ttfbMs: request.firstAudioAt === null ? null : request.firstAudioAt - request.startedAt,
      phase: 'interviewer_playback',
      errorMessage,
    });
  };

  const settleRequest = (
    request: ActiveTtsRequest,
    status: 'success' | 'error',
    type: 'done' | 'cancelled' | 'error',
    closedReason: string,
    error?: string | null,
  ) => {
    if (request.settled) return;
    request.settled = true;
    if (activeRequest === request) activeRequest = null;
    if (type === 'error') {
      sendJSON(client, { type, requestId: request.requestId, error: error || '豆包 TTS 生成失败' });
    } else {
      sendJSON(client, { type, requestId: request.requestId, sampleRate: request.sampleRate, voiceId: request.voiceId });
    }
    void recordUsage(request, status, closedReason, error || null);
  };

  const runSingleSpeak = async (item: QueuedSpeakPayload) => {
    if (client.readyState !== WebSocket.OPEN) return;

    const nowMs = Date.now();
    if (nowMs - lastBillingCheckAt >= BILLING_CHECK_INTERVAL_MS) {
      lastBillingCheckAt = nowMs;
      try {
        await recordInterviewActivityAndEnsureHold({
          sessionId: ticketSessionId,
          userId,
          nowMs,
        });
      } catch (billingErr) {
        const msg = billingErr instanceof Error ? billingErr.message : '积分余额不足或会话已结束';
        sendJSON(client, { type: 'error', requestId: item.requestId, error: msg });
        client.close(1008, 'Interview billing limit reached');
        return;
      }
    }

    let sampleRate: 16000 | 24000 | 44100;
    try {
      sampleRate = getDoubaoTtsSampleRate();
    } catch (error) {
      sendJSON(client, {
        type: 'error',
        requestId: item.requestId,
        error: error instanceof Error ? error.message : '豆包 TTS 采样率配置错误',
      });
      return;
    }

    if (client.readyState !== WebSocket.OPEN) {
      return;
    }

    await ensureRuntimeVoiceCatalogLoaded();
    if (client.readyState !== WebSocket.OPEN) {
      return;
    }
    const voiceId = resolveDoubaoVoiceId(sessionLanguage, item.speaker);
    const active: ActiveTtsRequest = {
      requestId: item.requestId,
      voiceId,
      sampleRate,
      outputAudioBytes: 0,
      textCharacters: countTextCharacters(item.text.slice(0, 2000)),
      usageCharacters: null,
      upstreamSessionId: null,
      startedAt: Date.now(),
      firstAudioAt: null,
      settled: false,
      abortController: new AbortController(),
    };
    activeRequest = active;

    // Inform the browser of the exact PCM16 sample rate before binary frames arrive.
    sendJSON(client, {
      type: 'meta',
      requestId: active.requestId,
      sampleRate: active.sampleRate,
      provider: 'doubao',
      voiceId: active.voiceId,
    });

    let oddByte: Buffer | null = null;
    try {
      const summary = await streamDoubaoTTS({
        text: item.text.slice(0, 2000),
        language: sessionLanguage,
        speaker: voiceId,
        speechRate: item.speechRate,
        loudnessRate: item.loudnessRate,
        pitch: item.pitch,
        voiceStyle: item.voiceStyle,
        format: 'pcm',
        sampleRate,
        signal: active.abortController.signal,
        onAudioChunk: (chunk) => {
          if (active.settled || client.readyState !== WebSocket.OPEN) return;
          touch();
          const combined = oddByte ? Buffer.concat([oddByte, chunk]) : chunk;
          const evenLength = combined.byteLength - (combined.byteLength % 2);
          oddByte = combined.byteLength % 2 === 1 ? Buffer.from(combined.subarray(evenLength)) : null;
          if (evenLength <= 0) return;
          const aligned = evenLength === combined.byteLength ? combined : combined.subarray(0, evenLength);
          if (active.firstAudioAt === null) active.firstAudioAt = Date.now();
          active.outputAudioBytes += aligned.byteLength;
          client.send(aligned);
        },
      });
      if (active.settled) return;
      active.upstreamSessionId = summary.sessionId || summary.requestId;
      active.usageCharacters = summary.usageCharacters;
      settleRequest(active, 'success', 'done', 'completed');
    } catch (error) {
      if (active.settled) return;
      const outcome = resolveTtsSettlementOnEvent(
        'upstream_error',
        error instanceof Error ? error.message : '豆包 TTS 生成失败',
      );
      console.error('[Interview TTS WS] Doubao stream failed:', outcome.errorMessage);
      settleRequest(
        active,
        outcome.status,
        outcome.frameType,
        outcome.closedReason,
        outcome.errorMessage,
      );
    }
  };

  const drainQueue = async () => {
    if (draining) return;
    draining = true;
    try {
      while (speakQueue.length > 0 && client.readyState === WebSocket.OPEN) {
        const next = speakQueue.shift();
        if (!next) break;
        await runSingleSpeak(next);
      }
    } finally {
      draining = false;
      if (speakQueue.length > 0 && client.readyState === WebSocket.OPEN) {
        void drainQueue();
      }
    }
  };

  client.on('message', (raw, isBinary) => {
    touch();
    if (isBinary) return;

    let request: {
      type?: string;
      text?: string;
      language?: string;
      speaker?: string;
      speechRate?: number;
      loudnessRate?: number;
      pitch?: number;
      voiceStyle?: string;
      sessionId?: number | string | null;
      requestId?: string;
    };
    try {
      request = JSON.parse(raw.toString()) as typeof request;
    } catch {
      sendJSON(client, { type: 'error', error: 'TTS 请求格式错误' });
      return;
    }

    if (request.type === 'cancel') {
      const targetId = request.requestId;
      if (!targetId) {
        // Global cancel: abort active request and flush all queued sentence segments.
        const queued = speakQueue.splice(0, speakQueue.length);
        for (const item of queued) {
          sendJSON(client, { type: 'cancelled', requestId: item.requestId });
        }
        if (activeRequest) {
          const target = activeRequest;
          const outcome = resolveTtsSettlementOnEvent('client_cancelled');
          target.abortController.abort(new Error('TTS cancelled by client'));
          settleRequest(target, outcome.status, outcome.frameType, outcome.closedReason, outcome.errorMessage);
        }
        return;
      }

      const queuedIdx = speakQueue.findIndex((item) => item.requestId === targetId);
      if (queuedIdx !== -1) {
        const [removed] = speakQueue.splice(queuedIdx, 1);
        sendJSON(client, { type: 'cancelled', requestId: removed.requestId });
      }
      if (activeRequest && activeRequest.requestId === targetId) {
        const target = activeRequest;
        const outcome = resolveTtsSettlementOnEvent('client_cancelled');
        target.abortController.abort(new Error('TTS cancelled by client'));
        settleRequest(target, outcome.status, outcome.frameType, outcome.closedReason, outcome.errorMessage);
      }
      return;
    }

    if (request.type === 'ping') {
      sendJSON(client, { type: 'pong' });
      return;
    }

    if (request.type !== 'speak' || !request.text?.trim()) return;

    if (!isClientRequestId(request.requestId)) {
      sendJSON(client, { type: 'error', error: 'TTS requestId 无效' });
      return;
    }
    if (speakQueue.length >= MAX_QUEUED_SPEAK_REQUESTS) {
      sendJSON(client, { type: 'error', requestId: request.requestId, error: '语音合成队列已满' });
      return;
    }
    if (request.text.length > 2_000) {
      sendJSON(client, { type: 'error', requestId: request.requestId, error: 'TTS 文本不能超过 2000 字符' });
      return;
    }

    const requestedSessionId = Number(request.sessionId);
    if (!Number.isInteger(requestedSessionId) || requestedSessionId !== ticketSessionId) {
      sendJSON(client, { type: 'error', requestId: request.requestId, error: '实时 TTS 会话不匹配' });
      client.close(1008, 'Realtime TTS session mismatch');
      return;
    }

    const requestedLanguage = request.language?.trim().toLowerCase();
    if (requestedLanguage && requestedLanguage !== sessionLanguage) {
      sendJSON(client, { type: 'error', requestId: request.requestId, error: '实时 TTS 语言与面试会话不一致' });
      return;
    }

    const trimmedText = request.text.trim();
    if (speakRequestCount >= MAX_SPEAK_REQUESTS_PER_CONNECTION || totalTtsChars + trimmedText.length > MAX_TTS_CHARS_PER_CONNECTION) {
      sendJSON(client, { type: 'error', requestId: request.requestId, error: '单次连接语音合成额度已达上限' });
      client.close(1008, 'TTS connection quota exceeded');
      return;
    }
    speakRequestCount += 1;
    totalTtsChars += trimmedText.length;

    speakQueue.push({
      requestId: request.requestId,
      text: trimmedText,
      speaker: request.speaker,
      speechRate: request.speechRate,
      loudnessRate: request.loudnessRate,
      pitch: request.pitch,
      voiceStyle: parseVoiceStyle(request.voiceStyle),
    });
    void drainQueue();
  });

  client.on('close', () => {
    clearTimeout(connectionTimer);
    if (idleTimer) clearTimeout(idleTimer);
    activeConnections = Math.max(0, activeConnections - 1);
    const nextUserConns = Math.max(0, (activeConnectionsByUser.get(userId) || 1) - 1);
    if (nextUserConns === 0) activeConnectionsByUser.delete(userId);
    else activeConnectionsByUser.set(userId, nextUserConns);
    speakQueue.length = 0;
    if (activeRequest) {
      const target = activeRequest;
      const outcome = resolveTtsSettlementOnEvent('client_disconnected');
      target.abortController.abort(new Error('TTS client disconnected'));
      settleRequest(target, outcome.status, outcome.frameType, outcome.closedReason, outcome.errorMessage);
    }
  });

  client.on('error', (error) => {
    speakQueue.length = 0;
    if (activeRequest) {
      const target = activeRequest;
      const outcome = resolveTtsSettlementOnEvent('client_socket_error');
      target.abortController.abort(error);
      settleRequest(target, outcome.status, outcome.frameType, outcome.closedReason, outcome.errorMessage);
    }
  });
}

export function attachInterviewTTSWebSocket(
  server: Server,
): (request: IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => void {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 64 * 1024,
    handleProtocols: (protocols) => (protocols.has(CLIENT_PROTOCOL) ? CLIENT_PROTOCOL : ''),
  });

  const handleUpgrade = (request: IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => {
    const requestUrl = new URL(request.url || '/', 'http://localhost');
    if (requestUrl.pathname !== TTS_WS_PATH) return;

    const protocols = getProtocols(request);
    const ticket = getTicket(request);
    if (!protocols.includes(CLIENT_PROTOCOL) || !ticket) {
      rejectUpgrade(socket, 401, 'Missing realtime TTS authentication');
      return;
    }

    void authenticateTicket(ticket).then((auth) => {
      if (!auth) {
        rejectUpgrade(socket, 401, 'Invalid realtime TTS authentication');
        return;
      }
      if (activeConnections >= MAX_ACTIVE_CONNECTIONS) {
        rejectUpgrade(socket, 429, 'Realtime TTS capacity reached');
        return;
      }
      if ((activeConnectionsByUser.get(auth.userId) || 0) >= MAX_CONNECTIONS_PER_USER) {
        rejectUpgrade(socket, 429, 'Too many concurrent TTS connections for user');
        return;
      }
      wss.handleUpgrade(request, socket, head, (client) => handleConnection(client, auth));
    }).catch((error) => {
      console.error('[Interview TTS WS] Upgrade failed:', error);
      rejectUpgrade(socket, 401, 'Realtime TTS authentication failed');
    });
  };

  server.on('upgrade', handleUpgrade);
  return handleUpgrade;
}
