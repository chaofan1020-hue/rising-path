import { NextRequest, NextResponse } from 'next/server';
import { getAuthContext, unauthorizedResponse } from '@/lib/auth-server';
import { createTTSProviderClient } from '@/lib/tts-provider';
import { ensureRuntimeVoiceCatalogLoaded } from '@/lib/interview-voice-store';
import { getDoubaoTtsModel, getDoubaoTtsMp3BitRate } from '@/lib/doubao-speech-config';
import {
  countTextCharacters,
  createAiUsageRequestId,
  estimateMp3DurationSeconds,
  recordAiUsageError,
  recordAiUsageEvent,
} from '@/lib/ai-usage';
import { betaEntitlementResponse } from '@/lib/beta-entitlements';
import { reserveCredits, settleCredits } from '@/lib/credits';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { text, speaker, speechRate, loudnessRate, pitch, voiceStyle, sessionId } = body;

    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedResponse();
    if (!text || typeof text !== 'string') {
      return NextResponse.json({ error: '缺少必要参数' }, { status: 400 });
    }

    const parsedSessionId = Number(sessionId);
    if (!Number.isInteger(parsedSessionId) || parsedSessionId <= 0) {
      return NextResponse.json({ error: '面试会话参数无效' }, { status: 400 });
    }
    const { data: session, error: sessionError } = await auth.client
      .from('interview_sessions')
      .select('id, status, language')
      .eq('id', parsedSessionId)
      .eq('user_id', auth.user.id)
      .maybeSingle();
    if (sessionError) throw new Error(sessionError.message);
    if (!session) return NextResponse.json({ error: '无权访问该面试会话' }, { status: 403 });
    if (session.status !== 'in_progress') {
      return NextResponse.json({ error: '面试会话已结束' }, { status: 409 });
    }

    const requestId = createAiUsageRequestId();
    const startedAt = Date.now();
    const estimatedMinutes = Math.max(1 / 60, Math.min(5, text.length / 12 / 60));
    const reservation = await reserveCredits({
      userId: auth.user.id,
      metric: 'tts_minutes',
      units: estimatedMinutes,
      idempotencyKey: requestId,
      metadata: { feature: 'interview_tts', session_id: parsedSessionId },
    });

    try {
      await ensureRuntimeVoiceCatalogLoaded();
      const ttsClient = createTTSProviderClient({ requestHeaders: request.headers });
      const result = await ttsClient.synthesize({
        text,
        language: session.language === 'en' ? 'en' : 'zh',
        speaker,
        speechRate,
        loudnessRate,
        pitch,
        voiceStyle,
        userId: auth.user.id,
      });
      const outputBytes = result.audio.byteLength;
      const bitRate = result.bitRate || getDoubaoTtsMp3BitRate();
      const outputAudioSeconds = estimateMp3DurationSeconds(outputBytes, bitRate);
      await recordAiUsageEvent({
        userId: auth.user.id,
        feature: 'interview_tts',
        provider: result.provider,
        modality: 'audio',
        model: result.model,
        requestId,
        usageSource: result.usageCharacters !== null ? 'actual' : 'estimated',
        outputAudioSeconds,
        outputAudioBytes: outputBytes,
        textCharacters: result.usageCharacters ?? countTextCharacters(text.slice(0, 1000)),
        billingUnit: 'audio_seconds',
        billingUnits: outputAudioSeconds,
        measurementSource: 'container_estimated',
        interviewSessionId: parsedSessionId,
        metadata: {
          provider_request_id: result.requestId,
          voice_id: result.voiceId,
          sample_rate: result.sampleRate,
          content_type: result.contentType,
          bitrate: bitRate,
        },
        durationMs: Date.now() - startedAt,
        totalMs: Date.now() - startedAt,
        phase: 'interviewer_playback_fallback',
        fallback: true,
      });
      await settleCredits(reservation, 'committed');

      return new NextResponse(result.audio, {
        headers: {
          'Content-Type': result.contentType,
          'Cache-Control': 'no-store',
        },
      });
    } catch (error) {
      await settleCredits(reservation, 'released');
      await recordAiUsageError({
        userId: auth.user.id,
        feature: 'interview_tts',
        provider: 'doubao',
        modality: 'audio',
        model: getDoubaoTtsModel(),
        requestId,
        usageSource: 'unknown',
        textCharacters: countTextCharacters(text.slice(0, 1000)),
        measurementSource: 'request',
        interviewSessionId: parsedSessionId,
        durationMs: Date.now() - startedAt,
        totalMs: Date.now() - startedAt,
        phase: 'interviewer_playback_fallback',
        fallback: true,
        error,
      });
      throw error;
    }
  } catch (error) {
    console.error('TTS error:', error);
    const betaResponse = betaEntitlementResponse(error);
    if (betaResponse) return betaResponse;
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '语音合成失败' },
      { status: 500 },
    );
  }
}
