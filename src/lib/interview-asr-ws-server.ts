import type { IncomingMessage, Server } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import WebSocket, { WebSocketServer } from 'ws';
import { getSupabaseClient } from '@/storage/database/supabase-client';
import {
  countTextCharacters,
  createAiUsageRequestId,
  estimatePcmDurationSeconds,
  recordAiUsageEvent,
} from '@/lib/ai-usage';
import {
  INTERVIEW_ASR_WS_PATH,
  buildDoubaoAsrAudioFrame,
  buildDoubaoAsrFullClientRequest,
  createDoubaoRealtimeASRSocket,
  parseDoubaoAsrServerFrame,
  splitDoubaoUtterances,
} from '@/lib/asr-realtime-provider';
import {
  getDoubaoAsrIdleCloseMs,
  getDoubaoAsrMaxActiveStreams,
  getDoubaoAsrModel,
} from '@/lib/doubao-speech-config';
import { extractSessionAsrHotwords } from '@/lib/interview-asr-hotwords';
import { sanitizeRecognizedTranscript } from '@/lib/interview-transcript';
import { parseInterviewContextDigest } from '@/lib/interview-context-memory';
import {
  parseInterviewVoiceRoute,
  resolveInterviewVoiceRoute,
  type InterviewVoiceRoute,
} from '@/lib/interview-voice-routing';
import { jobReadTable } from '@/lib/job-read-source';
import {
  assertActiveInterviewBillingHold,
  recordInterviewActivityAndEnsureHold,
} from '@/lib/interview-billing';

const CLIENT_PROTOCOL = 'rising-path-asr-v1';
const AUTH_PROTOCOL_PREFIX = 'rising-path-auth.';
const MAX_QUEUED_AUDIO_BYTES = 1024 * 1024;
const MAX_AUDIO_BYTES_PER_CONNECTION = 64 * 1024 * 1024;
const MAX_CONNECTION_MS = Number(process.env.INTERVIEW_REALTIME_CONNECTION_MAX_MS || 30 * 60 * 1000);
// Keep the authenticated proxy alive during long pauses or multi-minute interviewer turns.
const IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_ACTIVE_CONNECTIONS = 50;
const MAX_CONNECTIONS_PER_USER = 3;
const BILLING_CHECK_INTERVAL_MS = 30_000;
// 100 ms of 16 kHz 16-bit mono PCM balances low subtitle latency with SAUC packet efficiency.
const SAUC_PCM_PACKET_BYTES = 3_200;
// 240 ms trailing zero-PCM pad sent on commit so SAUC cleanly finalizes the last syllable.
const COMMIT_TRAILING_SILENCE_BYTES = 7_680;
// Keep ~250 ms of pre-wake audio so soft-spoken opening syllables are never clipped.
const PRE_WAKE_BUFFER_MAX_FRAMES = 6;
let activeConnections = 0;
let activeDoubaoStreams = 0;
const activeConnectionsByUser = new Map<string, number>();

interface ClientStartMessage {
  type: 'start';
  language?: string;
  sessionId?: number | string | null;
}

interface AuthenticatedRealtimeSession {
  userId: string;
  sessionId: number;
  language: 'zh' | 'en';
  voiceRoute: InterviewVoiceRoute;
  hotwords: string[];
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
  if (!header) return [];
  return header.split(',').map((value) => value.trim()).filter(Boolean);
}

function getTicket(request: IncomingMessage): string | null {
  const authProtocol = getProtocols(request).find((protocol) => protocol.startsWith(AUTH_PROTOCOL_PREFIX));
  const token = authProtocol?.slice(AUTH_PROTOCOL_PREFIX.length).trim();
  return token || null;
}

async function authenticateTicket(ticket: string): Promise<AuthenticatedRealtimeSession | null> {
  try {
    const ticketHash = createHash('sha256').update(ticket).digest('hex');
    const client = getSupabaseClient();
    const { data, error } = await client
      .from('interview_realtime_tickets')
      .select('id, user_id, session_id, capability, expires_at, used_at')
      .eq('ticket_hash', ticketHash)
      .eq('capability', 'asr')
      .is('used_at', null)
      .gt('expires_at', new Date().toISOString())
      .maybeSingle();
    if (error || !data || !data.session_id) return null;

    const { data: session } = await client
      .from('interview_sessions')
      .select('id, status, language, voice_route, job_id, target_company, context_digest')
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
      const { data: job } = await client
        .from(jobReadTable())
        .select('region')
        .eq('id', session.job_id)
        .maybeSingle();
      voiceRoute = resolveInterviewVoiceRoute(job?.region);
    }

    const sessionLanguage: 'zh' | 'en' = session.language === 'en' ? 'en' : 'zh';
    const digest = parseInterviewContextDigest(session.context_digest);
    const hotwords = extractSessionAsrHotwords({
      targetCompany: session.target_company,
      digest,
      language: sessionLanguage,
    });

    return {
      userId: claimed.user_id,
      sessionId: Number(claimed.session_id),
      language: sessionLanguage,
      voiceRoute: voiceRoute || resolveInterviewVoiceRoute(null),
      hotwords,
    };
  } catch (error) {
    console.error('[Interview ASR WS] Supabase authentication failed:', error);
    return null;
  }
}

function hasSpeechEnergy(chunk: Buffer): boolean {
  if (chunk.byteLength < 4) return false;
  let peak = 0;
  let sum = 0;
  const sampleCount = Math.floor(chunk.byteLength / 2);
  for (let index = 0; index < sampleCount; index += 1) {
    const value = Math.abs(chunk.readInt16LE(index * 2));
    peak = Math.max(peak, value);
    sum += value;
  }
  return peak >= 45 && sum / sampleCount >= 5;
}

function joinTranscriptParts(parts: string[], language: 'zh' | 'en'): string {
  const cleaned = parts
    .map((part) => sanitizeRecognizedTranscript(part, language))
    .filter(Boolean);
  if (cleaned.length === 0) return '';
  if (language === 'en') return sanitizeRecognizedTranscript(cleaned.join(' '), 'en');
  return cleaned.join('').trim();
}

function setupConnection(client: WebSocket, auth: AuthenticatedRealtimeSession): void {
  const { userId, sessionId: ticketSessionId, language, voiceRoute, hotwords } = auth;
  activeConnections += 1;
  activeConnectionsByUser.set(userId, (activeConnectionsByUser.get(userId) || 0) + 1);
  let lastBillingCheckAt = 0;
  let billingCheckInFlight = false;

  const ensureVoiceBilling = () => {
    const nowMs = Date.now();
    if (billingCheckInFlight || nowMs - lastBillingCheckAt < BILLING_CHECK_INTERVAL_MS) return;
    billingCheckInFlight = true;
    lastBillingCheckAt = nowMs;
    void recordInterviewActivityAndEnsureHold({
      sessionId: ticketSessionId,
      userId,
      nowMs,
    }).catch((billingErr) => {
      if (client.readyState !== WebSocket.OPEN) return;
      const msg = billingErr instanceof Error ? billingErr.message : '积分余额不足或面试会话已结束';
      lastError = msg;
      sendJSON(client, { type: 'error', error: msg });
      closeUpstream(true);
      void recordUsage('error');
      client.close(1008, 'Interview billing limit reached');
    }).finally(() => {
      billingCheckInFlight = false;
    });
  };

  let upstream: WebSocket | null = null;
  let upstreamReady = false;
  let upstreamLastPacketSent = false;
  let finishing = false;
  let committing = false;
  let started = false;
  let queuedAudio: Buffer[] = [];
  let queuedAudioBytes = 0;
  let preWakeRing: Buffer[] = [];
  let pcmRemainder: Buffer = Buffer.alloc(0);
  let audioBytes = 0;
  let textCharacters = 0;
  let completedProviderAudioSeconds = 0;
  let currentStreamAudioSeconds = 0;
  let upstreamSessionId: string | null = null;
  let interviewSessionId: number | null = null;
  let usageRecorded = false;
  let lastError: string | null = null;
  let lastAudioAt = 0;
  let upstreamIdleTimer: ReturnType<typeof setTimeout> | null = null;
  let commitFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  let utteranceSeq = 0;
  let activeUtteranceId: string | null = null;
  let lastEmittedSignature = '';
  let currentStreamFullText = '';
  let turnCommittedSegments: string[] = [];

  const releasedStreams = new WeakSet<WebSocket>();
  const suppressedCloses = new WeakSet<WebSocket>();
  const usageRequestId = createAiUsageRequestId();
  const startedAt = Date.now();

  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  const connectionTimer = setTimeout(() => client.close(1008, 'ASR connection time limit'), MAX_CONNECTION_MS);
  const touch = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => client.close(1000, 'ASR connection idle timeout'), IDLE_TIMEOUT_MS);
  };
  touch();

  const clearTimers = () => {
    if (upstreamIdleTimer) {
      clearTimeout(upstreamIdleTimer);
      upstreamIdleTimer = null;
    }
    if (commitFallbackTimer) {
      clearTimeout(commitFallbackTimer);
      commitFallbackTimer = null;
    }
  };

  const releaseStreamSlot = (connection: WebSocket) => {
    if (releasedStreams.has(connection)) return;
    releasedStreams.add(connection);
    activeDoubaoStreams = Math.max(0, activeDoubaoStreams - 1);
  };

  const finalizeCurrentStreamAudio = () => {
    if (currentStreamAudioSeconds > 0) {
      completedProviderAudioSeconds += currentStreamAudioSeconds;
      currentStreamAudioSeconds = 0;
    }
  };

  const closeUpstream = (suppressNotice = false) => {
    clearTimers();
    const connection = upstream;
    if (!connection) return;
    if (suppressNotice) suppressedCloses.add(connection);
    upstream = null;
    upstreamReady = false;
    upstreamLastPacketSent = false;
    pcmRemainder = Buffer.alloc(0);
    activeUtteranceId = null;
    lastEmittedSignature = '';
    currentStreamFullText = '';
    finalizeCurrentStreamAudio();
    if (connection.readyState === WebSocket.OPEN) connection.close(1000);
    else if (connection.readyState === WebSocket.CONNECTING) connection.terminate();
    releaseStreamSlot(connection);
  };

  const flushLastPacket = (connection: WebSocket, padSilence = false) => {
    if (upstreamLastPacketSent || connection.readyState !== WebSocket.OPEN) return;
    upstreamLastPacketSent = true;
    const tail = pcmRemainder;
    pcmRemainder = Buffer.alloc(0);
    const finalPayload = padSilence
      ? Buffer.concat([tail, Buffer.alloc(COMMIT_TRAILING_SILENCE_BYTES)])
      : tail;
    try {
      connection.send(buildDoubaoAsrAudioFrame(finalPayload, true));
    } catch {
      // Upstream may already be closing.
    }
  };

  const recordUsage = async (status: 'success' | 'error') => {
    if (usageRecorded || !started) return;
    usageRecorded = true;
    finalizeCurrentStreamAudio();
    const totalProviderSeconds = completedProviderAudioSeconds > 0 ? completedProviderAudioSeconds : null;
    const inputAudioSeconds = totalProviderSeconds ?? estimatePcmDurationSeconds(audioBytes, 16000, 1, 16);
    await recordAiUsageEvent({
      userId,
      feature: 'interview_asr_realtime',
      provider: 'doubao',
      modality: 'audio',
      model: getDoubaoAsrModel(),
      requestId: usageRequestId,
      status,
      usageSource: totalProviderSeconds !== null ? 'actual' : inputAudioSeconds !== null ? 'estimated' : 'unknown',
      inputAudioSeconds,
      inputAudioBytes: audioBytes,
      textCharacters,
      billingUnit: inputAudioSeconds !== null ? 'audio_seconds' : null,
      billingUnits: inputAudioSeconds,
      measurementSource: totalProviderSeconds !== null ? 'provider' : inputAudioSeconds !== null ? 'pcm_exact' : 'unknown',
      interviewSessionId,
      metadata: {
        upstream_session_id: upstreamSessionId,
        audio_format: 'pcm_s16le',
        sample_rate: 16000,
        channels: 1,
        voice_route: voiceRoute.id,
        active_stream_count_at_close: activeDoubaoStreams,
        closed_reason: lastError ? 'error' : 'turn_complete_or_client_closed',
      },
      durationMs: Date.now() - startedAt,
      errorMessage: lastError,
    });
  };

  const scheduleUpstreamIdleClose = () => {
    if (upstreamIdleTimer) clearTimeout(upstreamIdleTimer);
    const idleCloseMs = getDoubaoAsrIdleCloseMs();
    upstreamIdleTimer = setTimeout(() => {
      upstreamIdleTimer = null;
      if (!upstream || committing || finishing) return;
      if (Date.now() - lastAudioAt >= idleCloseMs) {
        const current = upstream;
        flushLastPacket(current);
        // Close after giving SAUC a brief window to emit its final punctuation pass.
        setTimeout(() => {
          if (upstream === current) closeUpstream(true);
        }, 1_200);
      }
    }, idleCloseMs);
  };

  const sendPcmToUpstream = (chunk: Buffer) => {
    if (!upstream || !upstreamReady || upstream.readyState !== WebSocket.OPEN || upstreamLastPacketSent) {
      if (!upstream && !hasSpeechEnergy(chunk)) {
        preWakeRing.push(chunk);
        if (preWakeRing.length > PRE_WAKE_BUFFER_MAX_FRAMES) preWakeRing.shift();
        return;
      }
      if (!upstream && preWakeRing.length > 0) {
        for (const frame of preWakeRing) {
          if (queuedAudioBytes + frame.byteLength <= MAX_QUEUED_AUDIO_BYTES) {
            queuedAudio.push(frame);
            queuedAudioBytes += frame.byteLength;
          }
        }
        preWakeRing = [];
      }
      if (queuedAudioBytes + chunk.byteLength <= MAX_QUEUED_AUDIO_BYTES) {
        queuedAudio.push(chunk);
        queuedAudioBytes += chunk.byteLength;
      }
      if (!upstream && !committing && !finishing) {
        startUpstream();
      }
      return;
    }

    lastAudioAt = Date.now();
    const combined = pcmRemainder.byteLength > 0 ? Buffer.concat([pcmRemainder, chunk]) : chunk;
    let offset = 0;
    while (offset + SAUC_PCM_PACKET_BYTES <= combined.byteLength) {
      const slice = combined.subarray(offset, offset + SAUC_PCM_PACKET_BYTES);
      upstream.send(buildDoubaoAsrAudioFrame(slice, false));
      offset += SAUC_PCM_PACKET_BYTES;
    }
    pcmRemainder = offset < combined.byteLength ? Buffer.from(combined.subarray(offset)) : Buffer.alloc(0);
    scheduleUpstreamIdleClose();
  };

  const flushQueuedAudio = () => {
    const pending = queuedAudio;
    queuedAudio = [];
    queuedAudioBytes = 0;
    pending.forEach(sendPcmToUpstream);
  };

  const startUpstream = () => {
    if (upstream) return;
    if (activeDoubaoStreams >= getDoubaoAsrMaxActiveStreams()) {
      lastError = 'Doubao ASR concurrency capacity reached';
      sendJSON(client, {
        type: 'error',
        code: 'DOUBAO_ASR_CAPACITY',
        error: '实时语音识别当前繁忙，请稍后重新开始回答',
      });
      return;
    }

    const connectId = randomUUID();
    let connection: WebSocket;
    try {
      connection = createDoubaoRealtimeASRSocket('async', { connectId });
      upstream = connection;
      upstreamSessionId = connectId;
      upstreamLastPacketSent = false;
      activeDoubaoStreams += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : '豆包实时 ASR 配置错误';
      lastError = message;
      sendJSON(client, { type: 'error', error: message });
      client.close(1011, 'Realtime ASR configuration error');
      return;
    }

    connection.on('open', () => {
      if (upstream !== connection) return;
      try {
        connection.send(buildDoubaoAsrFullClientRequest({
          uid: userId,
          mode: 'async',
          language,
          hotwords,
        }));
      } catch (error) {
        lastError = error instanceof Error ? error.message : '豆包 ASR 初始化失败';
        closeUpstream(false);
        return;
      }
      upstreamReady = true;
      lastError = null;
      lastAudioAt = Date.now();
      console.info('[Interview ASR WS] upstream ready', {
        sessionId: ticketSessionId,
        provider: 'doubao',
        model: getDoubaoAsrModel(),
        activeStreams: activeDoubaoStreams,
      });
      flushQueuedAudio();
      if (committing) {
        flushLastPacket(connection, true);
      }
    });

    connection.on('message', (raw) => {
      if (upstream !== connection) return;
      touch();
      const buffer = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer);
      const frame = parseDoubaoAsrServerFrame(buffer);
      if (frame.kind === 'error') {
        const isIdlePacketTimeout = frame.code === 45000081
          || /timed out waiting for the next audio packet/i.test(frame.message || '');
        if (isIdlePacketTimeout) {
          if (currentStreamFullText) {
            turnCommittedSegments.push(currentStreamFullText);
            textCharacters += countTextCharacters(currentStreamFullText);
            currentStreamFullText = '';
          }
          if (committing) {
            committing = false;
            if (commitFallbackTimer) {
              clearTimeout(commitFallbackTimer);
              commitFallbackTimer = null;
            }
            const allConfirmed = joinTranscriptParts(turnCommittedSegments, language);
            sendJSON(client, {
              type: 'final',
              utteranceId: activeUtteranceId || `doubao_${++utteranceSeq}`,
              text: allConfirmed,
              confirmedText: allConfirmed,
              commitAck: true,
              language,
            });
            turnCommittedSegments = [];
          } else {
            sendJSON(client, { type: 'reconnecting', provider: 'doubao' });
          }
          closeUpstream(true);
          return;
        }
        lastError = frame.message;
        console.error('[Interview ASR WS] Doubao frame error:', frame.code, frame.message);
        sendJSON(client, {
          type: 'error',
          code: `DOUBAO_ASR_${frame.code}`,
          error: frame.message || '豆包实时语音识别失败',
        });
        closeUpstream(true);
        return;
      }

      const durationMs = frame.payload.audio_info?.duration;
      if (typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 0) {
        currentStreamAudioSeconds = durationMs / 1000;
      }

      const rawSplit = splitDoubaoUtterances(frame.payload.result, language);
      const fullText = sanitizeRecognizedTranscript(rawSplit.fullText, language);
      const streamConfirmed = sanitizeRecognizedTranscript(rawSplit.confirmedText, language);
      const streamDraft = sanitizeRecognizedTranscript(rawSplit.draftText, language);
      if (fullText) {
        currentStreamFullText = fullText;
      }

      const ensureUtteranceId = (): string => {
        if (activeUtteranceId) return activeUtteranceId;
        activeUtteranceId = `doubao_${++utteranceSeq}`;
        sendJSON(client, { type: 'speech_started', utteranceId: activeUtteranceId, requestId: upstreamSessionId });
        return activeUtteranceId;
      };

      if (frame.isFinal) {
        const utteranceId = activeUtteranceId || ensureUtteranceId();
        const finalStreamText = fullText || currentStreamFullText;
        if (finalStreamText) {
          turnCommittedSegments.push(finalStreamText);
          textCharacters += countTextCharacters(finalStreamText);
        }
        const allConfirmed = joinTranscriptParts(turnCommittedSegments, language);
        const wasCommitting = committing;
        if (wasCommitting) {
          committing = false;
          if (commitFallbackTimer) {
            clearTimeout(commitFallbackTimer);
            commitFallbackTimer = null;
          }
          turnCommittedSegments = [];
        }
        sendJSON(client, { type: 'speech_stopped', utteranceId, requestId: upstreamSessionId });
        sendJSON(client, {
          type: 'final',
          itemId: upstreamSessionId || `doubao-final-${utteranceSeq}`,
          utteranceId,
          text: finalStreamText,
          confirmedText: allConfirmed,
          commitAck: wasCommitting,
          language,
        });
        closeUpstream(true);
        if (finishing) {
          sendJSON(client, { type: 'finished' });
          void recordUsage('success');
        }
        return;
      }

      if (!fullText && !streamConfirmed && !streamDraft) return;
      const utteranceId = ensureUtteranceId();
      const combinedConfirmed = joinTranscriptParts([...turnCommittedSegments, streamConfirmed], language);
      const signature = `${combinedConfirmed}\u0000${streamDraft}`;
      if (signature === lastEmittedSignature) return;
      lastEmittedSignature = signature;

      sendJSON(client, {
        type: 'partial',
        itemId: upstreamSessionId || undefined,
        utteranceId,
        text: streamDraft || fullText,
        confirmedText: combinedConfirmed,
        draftText: streamDraft,
        language,
      });
    });

    connection.on('error', (error) => {
      if (upstream !== connection) return;
      console.error('[Interview ASR WS] Doubao connection failed:', error.message);
      lastError = error.message;
      if (!finishing) {
        sendJSON(client, { type: 'reconnecting', provider: 'doubao' });
      }
    });

    connection.on('close', () => {
      const isCurrent = upstream === connection;
      if (isCurrent) {
        clearTimers();
        upstream = null;
        upstreamReady = false;
        upstreamLastPacketSent = false;
        pcmRemainder = Buffer.alloc(0);
        finalizeCurrentStreamAudio();
      }
      releaseStreamSlot(connection);

      const suppressNotice = suppressedCloses.has(connection);
      if (committing) {
        committing = false;
        if (commitFallbackTimer) {
          clearTimeout(commitFallbackTimer);
          commitFallbackTimer = null;
        }
        if (currentStreamFullText) {
          turnCommittedSegments.push(currentStreamFullText);
          textCharacters += countTextCharacters(currentStreamFullText);
        }
        const allConfirmed = joinTranscriptParts(turnCommittedSegments, language);
        sendJSON(client, {
          type: 'final',
          utteranceId: activeUtteranceId || `doubao_${++utteranceSeq}`,
          text: currentStreamFullText,
          confirmedText: allConfirmed,
          commitAck: true,
          language,
        });
        turnCommittedSegments = [];
        currentStreamFullText = '';
        activeUtteranceId = null;
      } else if (!finishing && !suppressNotice) {
        sendJSON(client, { type: 'reconnecting', provider: 'doubao' });
      }

      if (!finishing && !committing && queuedAudioBytes > 0) {
        setTimeout(() => {
          if (!upstream && !finishing && !committing && queuedAudioBytes > 0) {
            startUpstream();
          }
        }, 80);
      }
    });
  };

  const armCommitFallbackTimer = (timeoutMs: number) => {
    if (commitFallbackTimer) clearTimeout(commitFallbackTimer);
    commitFallbackTimer = setTimeout(() => {
      commitFallbackTimer = null;
      if (!committing) return;
      committing = false;
      if (currentStreamFullText) {
        turnCommittedSegments.push(currentStreamFullText);
        textCharacters += countTextCharacters(currentStreamFullText);
      }
      const allConfirmed = joinTranscriptParts(turnCommittedSegments, language);
      sendJSON(client, {
        type: 'final',
        utteranceId: activeUtteranceId || `doubao_${++utteranceSeq}`,
        text: currentStreamFullText,
        confirmedText: allConfirmed,
        commitAck: true,
        language,
      });
      turnCommittedSegments = [];
      closeUpstream(true);
    }, timeoutMs);
  };

  client.on('message', (raw, isBinary) => {
    touch();
    if (isBinary) {
      if (!started) {
        sendJSON(client, { type: 'error', error: '请先启动当前面试语音会话' });
        return;
      }
      const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer);
      audioBytes += chunk.byteLength;
      if (audioBytes > MAX_AUDIO_BYTES_PER_CONNECTION) {
        lastError = 'ASR audio limit exceeded';
        sendJSON(client, { type: 'error', error: '实时 ASR 音频额度已用尽' });
        void recordUsage('error');
        client.close(1008, 'ASR audio limit exceeded');
        return;
      }

      ensureVoiceBilling();
      sendPcmToUpstream(chunk);
      return;
    }

    let message: ClientStartMessage | { type: 'stop' } | { type: 'ping' } | { type: 'commit' } | { type: 'reset' } | { type: 'pause' } | { type: 'listen' } | { type: 'resume' };
    try {
      message = JSON.parse(raw.toString()) as typeof message;
    } catch {
      sendJSON(client, { type: 'error', error: '实时 ASR 客户端消息格式错误' });
      return;
    }

    if (message.type === 'start') {
      const requestedLanguage = message.language?.trim().toLowerCase();
      if (requestedLanguage && requestedLanguage !== 'zh' && requestedLanguage !== 'en') {
        sendJSON(client, { type: 'error', error: '不支持的 ASR 语言' });
        return;
      }
      const requestedSessionId = Number(message.sessionId);
      if (!Number.isInteger(requestedSessionId) || requestedSessionId !== ticketSessionId) {
        sendJSON(client, { type: 'error', error: '实时 ASR 会话不匹配' });
        client.close(1008, 'Realtime ASR session mismatch');
        return;
      }
      interviewSessionId = ticketSessionId;
      started = true;
      // Open Doubao SAUC lazily on candidate turn start ('listen') or first speech
      // energy so idle interviewer playback time never incurs upstream ASR cost.
      sendJSON(client, { type: 'ready', provider: 'doubao', language, deferredUpstream: true });
    } else if (message.type === 'reset') {
      committing = false;
      turnCommittedSegments = [];
      queuedAudio = [];
      queuedAudioBytes = 0;
      preWakeRing = [];
      closeUpstream(true);
    } else if (message.type === 'pause') {
      committing = false;
      queuedAudio = [];
      queuedAudioBytes = 0;
      preWakeRing = [];
      if (currentStreamFullText) {
        turnCommittedSegments.push(currentStreamFullText);
        textCharacters += countTextCharacters(currentStreamFullText);
        currentStreamFullText = '';
      }
      closeUpstream(true);
    } else if (message.type === 'listen' || message.type === 'resume') {
      if (!started || finishing) return;
      ensureVoiceBilling();
      committing = false;
      if (message.type === 'listen') {
        turnCommittedSegments = [];
      }
      queuedAudio = [];
      queuedAudioBytes = 0;
      preWakeRing = [];
      if (upstream && (upstreamLastPacketSent || upstream.readyState !== WebSocket.OPEN)) {
        closeUpstream(true);
      }
      if (!upstream) {
        startUpstream();
      } else {
        lastAudioAt = Date.now();
        scheduleUpstreamIdleClose();
      }
    } else if (message.type === 'commit') {
      committing = true;
      if (upstream && upstreamReady && upstream.readyState === WebSocket.OPEN) {
        const current = upstream;
        flushLastPacket(current, true);
        armCommitFallbackTimer(3_000);
      } else if (upstream && upstream.readyState === WebSocket.CONNECTING) {
        // Upstream handshake is still in progress: keep committing=true so
        // connection.on('open') flushes queuedAudio + final silence pad.
        armCommitFallbackTimer(3_500);
      } else if (queuedAudioBytes > 0 || preWakeRing.length > 0) {
        if (preWakeRing.length > 0) {
          for (const frame of preWakeRing) {
            if (queuedAudioBytes + frame.byteLength <= MAX_QUEUED_AUDIO_BYTES) {
              queuedAudio.push(frame);
              queuedAudioBytes += frame.byteLength;
            }
          }
          preWakeRing = [];
        }
        startUpstream();
        armCommitFallbackTimer(3_500);
      } else {
        committing = false;
        const allConfirmed = joinTranscriptParts(turnCommittedSegments, language);
        sendJSON(client, {
          type: 'final',
          utteranceId: activeUtteranceId || `doubao_${++utteranceSeq}`,
          text: '',
          confirmedText: allConfirmed,
          commitAck: true,
          language,
        });
        turnCommittedSegments = [];
        closeUpstream(true);
      }
    } else if (message.type === 'stop') {
      finishing = true;
      if (upstream && upstreamReady && upstream.readyState === WebSocket.OPEN) {
        const current = upstream;
        flushLastPacket(current);
        setTimeout(() => {
          if (upstream === current) {
            closeUpstream(true);
            void recordUsage('success');
          }
        }, 1_500);
      } else {
        closeUpstream(true);
        void recordUsage('success');
      }
    } else if (message.type === 'ping') {
      sendJSON(client, { type: 'pong' });
    }
  });

  client.on('close', () => {
    clearTimeout(connectionTimer);
    if (idleTimer) clearTimeout(idleTimer);
    clearTimers();
    activeConnections = Math.max(0, activeConnections - 1);
    const nextUserConns = Math.max(0, (activeConnectionsByUser.get(userId) || 1) - 1);
    if (nextUserConns === 0) activeConnectionsByUser.delete(userId);
    else activeConnectionsByUser.set(userId, nextUserConns);
    finishing = true;
    queuedAudio = [];
    queuedAudioBytes = 0;
    closeUpstream(true);
    void recordUsage(lastError ? 'error' : 'success');
  });

  client.on('error', (error) => {
    lastError = error instanceof Error ? error.message : 'ASR client connection failed';
    closeUpstream(true);
    void recordUsage('error');
  });
}

export function attachInterviewASRWebSocket(
  server: Server,
): (request: IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => void {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_QUEUED_AUDIO_BYTES,
    handleProtocols: (protocols) => (protocols.has(CLIENT_PROTOCOL) ? CLIENT_PROTOCOL : ''),
  });

  const handleUpgrade = (request: IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => {
    const requestUrl = new URL(request.url || '/', 'http://localhost');
    if (requestUrl.pathname !== INTERVIEW_ASR_WS_PATH) return;

    const protocols = getProtocols(request);
    const ticket = getTicket(request);
    if (!protocols.includes(CLIENT_PROTOCOL) || !ticket) {
      console.warn('[Interview ASR WS] rejected upgrade: missing protocol or ticket');
      rejectUpgrade(socket, 401, 'Missing realtime ASR authentication');
      return;
    }

    void authenticateTicket(ticket).then((auth) => {
      if (!auth) {
        console.warn('[Interview ASR WS] rejected upgrade: invalid or expired ticket');
        rejectUpgrade(socket, 401, 'Invalid realtime ASR authentication');
        return;
      }
      if (activeConnections >= MAX_ACTIVE_CONNECTIONS) {
        console.warn('[Interview ASR WS] rejected upgrade: proxy capacity reached');
        rejectUpgrade(socket, 429, 'Realtime ASR capacity reached');
        return;
      }
      if ((activeConnectionsByUser.get(auth.userId) || 0) >= MAX_CONNECTIONS_PER_USER) {
        console.warn('[Interview ASR WS] rejected upgrade: per-user connection limit reached', { userId: auth.userId });
        rejectUpgrade(socket, 429, 'Too many concurrent ASR connections for user');
        return;
      }
      console.info('[Interview ASR WS] browser proxy connected', {
        sessionId: auth.sessionId,
        provider: auth.voiceRoute.asrProvider,
        language: auth.language,
      });
      wss.handleUpgrade(request, socket, head, (client) => setupConnection(client, auth));
    }).catch((error) => {
      console.error('[Interview ASR WS] Upgrade failed:', error);
      rejectUpgrade(socket, 401, 'Realtime ASR authentication failed');
    });
  };

  server.on('upgrade', handleUpgrade);
  return handleUpgrade;
}
