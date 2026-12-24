import { NextRequest, NextResponse } from 'next/server';
import { getAuthContext, unauthorizedResponse } from '@/lib/auth-server';
import { consumeAuthRateLimit } from '@/lib/auth-security';
import { creditResponse } from '@/lib/credits';
import {
  assertActiveInterviewBillingHold,
  recordInterviewActivityAndEnsureHold,
} from '@/lib/interview-billing';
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
import { pickLocale, resolveRequestLocale, toVoiceLanguage } from '@/lib/request-locale';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  let uiLocale = resolveRequestLocale(request);
  try {
    const body = await request.json();
    uiLocale = resolveRequestLocale(request, body?.locale);
    const { text, speaker, speechRate, loudnessRate, pitch, voiceStyle, sessionId } = body;

    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedResponse(request, uiLocale);
    const rateLimit = await consumeAuthRateLimit(`interview-tts:user:${auth.user.id}`, 80, 300, 600);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        {
          error: pickLocale(uiLocale, {
            en: 'Too many speech synthesis requests. Please try again later.',
            'zh-TW': '語音合成請求過於頻繁，請稍後再試',
            'zh-CN': '语音合成请求过于频繁，请稍后再试',
          }),
        },
        { status: 429, headers: { 'Retry-After': String(Math.max(rateLimit.retryAfterSeconds, 30)) } },
      );
    }
    if (!text || typeof text !== 'string' || !text.trim()) {
      return NextResponse.json(
        {
          error: pickLocale(uiLocale, {
            en: 'Missing required parameters',
            'zh-TW': '缺少必要參數',
            'zh-CN': '缺少必要参数',
          }),
        },
        { status: 400 },
      );
    }
    if (text.length > 2_000) {
      return NextResponse.json(
        {
          error: pickLocale(uiLocale, {
            en: 'Speech text cannot exceed 2000 characters',
            'zh-TW': '語音文字不能超過 2000 字元',
            'zh-CN': '语音文本不能超过 2000 字符',
          }),
        },
        { status: 400 },
      );
    }

    const parsedSessionId = Number(sessionId);
    if (!Number.isInteger(parsedSessionId) || parsedSessionId <= 0) {
      return NextResponse.json(
        {
          error: pickLocale(uiLocale, {
            en: 'Invalid interview session parameter',
            'zh-TW': '面試工作階段參數無效',
            'zh-CN': '面试会话参数无效',
          }),
        },
        { status: 400 },
      );
    }
    const { data: session, error: sessionError } = await auth.client
      .from('interview_sessions')
      .select('id, status, language')
      .eq('id', parsedSessionId)
      .eq('user_id', auth.user.id)
      .maybeSingle();
    if (sessionError) throw new Error(sessionError.message);
    if (!session) {
      return NextResponse.json(
        {
          error: pickLocale(uiLocale, {
            en: 'Access to this interview session is denied',
            'zh-TW': '無權存取該面試工作階段',
            'zh-CN': '无权访问该面试会话',
          }),
        },
        { status: 403 },
      );
    }
    if (session.status !== 'in_progress') {
      return NextResponse.json(
        {
          error: pickLocale(uiLocale, {
            en: 'Interview session has already ended',
            'zh-TW': '面試工作階段已結束',
            'zh-CN': '面试会话已结束',
          }),
        },
        { status: 409 },
      );
    }

    const holdCheck = await assertActiveInterviewBillingHold({
      sessionId: parsedSessionId,
      userId: auth.user.id,
    });
    if (!holdCheck.ok) {
      return NextResponse.json({ error: holdCheck.error, code: holdCheck.code }, { status: holdCheck.status });
    }
    await recordInterviewActivityAndEnsureHold({
      sessionId: parsedSessionId,
      userId: auth.user.id,
    });

    const requestId = createAiUsageRequestId();
    const startedAt = Date.now();
    // Voice synthesis cost is included in the unified per-minute `interview_minute`
    // session billing; only internal telemetry is recorded here.

    const sessionLanguage: 'zh' | 'en' = session.language === 'en'
      ? 'en'
      : session.language === 'zh'
        ? 'zh'
        : toVoiceLanguage(uiLocale);

    try {
      await ensureRuntimeVoiceCatalogLoaded();
      const ttsClient = createTTSProviderClient({ requestHeaders: request.headers });
      const result = await ttsClient.synthesize({
        text,
        language: sessionLanguage,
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
        textCharacters: result.usageCharacters ?? countTextCharacters(text.slice(0, 2000)),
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

      return new NextResponse(result.audio, {
        headers: {
          'Content-Type': result.contentType,
          'Cache-Control': 'no-store',
        },
      });
    } catch (error) {
      await recordAiUsageError({
        userId: auth.user.id,
        feature: 'interview_tts',
        provider: 'doubao',
        modality: 'audio',
        model: getDoubaoTtsModel(),
        requestId,
        usageSource: 'unknown',
        textCharacters: countTextCharacters(text.slice(0, 2000)),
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
    const creditErr = creditResponse(error, uiLocale);
    if (creditErr) return creditErr;
    console.error('TTS error:', error);
    return NextResponse.json(
      {
        error: error instanceof Error
          ? error.message
          : pickLocale(uiLocale, {
            en: 'Speech synthesis failed',
            'zh-TW': '語音合成失敗',
            'zh-CN': '语音合成失败',
          }),
      },
      { status: 500 },
    );
  }
}
