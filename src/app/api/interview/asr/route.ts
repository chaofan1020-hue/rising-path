import { NextRequest, NextResponse } from 'next/server';
import { getAuthContext, unauthorizedResponse } from '@/lib/auth-server';
import { consumeAuthRateLimit } from '@/lib/auth-security';
import { creditResponse } from '@/lib/credits';
import {
  assertActiveInterviewBillingHold,
  recordInterviewActivityAndEnsureHold,
} from '@/lib/interview-billing';
import { recognizeWithDoubao } from '@/lib/asr-provider';
import { getDoubaoAsrModel } from '@/lib/doubao-speech-config';
import {
  countTextCharacters,
  createAiUsageRequestId,
  recordAiUsageError,
  recordAiUsageEvent,
} from '@/lib/ai-usage';
import { extractSessionAsrHotwords } from '@/lib/interview-asr-hotwords';
import { parseInterviewContextDigest } from '@/lib/interview-context-memory';
import { parseInterviewVoiceRoute, resolveInterviewVoiceRoute } from '@/lib/interview-voice-routing';
import { jobReadTable } from '@/lib/job-read-source';
import { pickLocale, resolveRequestLocale, toVoiceLanguage } from '@/lib/request-locale';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  let uiLocale = resolveRequestLocale(request);
  try {
    const body = await request.json();
    uiLocale = resolveRequestLocale(request, body?.locale);
    const { audioBase64, audioMimeType, sessionId, fallback } = body;

    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedResponse(request, uiLocale);
    const rateLimit = await consumeAuthRateLimit(`interview-asr:user:${auth.user.id}`, 80, 300, 600);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        {
          error: pickLocale(uiLocale, {
            en: 'Too many speech recognition requests. Please try again later.',
            'zh-TW': '語音辨識請求過於頻繁，請稍後再試',
            'zh-CN': '语音识别请求过于频繁，请稍后再试',
          }),
        },
        { status: 429, headers: { 'Retry-After': String(Math.max(rateLimit.retryAfterSeconds, 30)) } },
      );
    }
    if (!audioBase64 || typeof audioBase64 !== 'string' || audioBase64.length > 8_000_000) {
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
      .select('id, status, language, voice_route, job_id, target_company, context_digest')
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

    let voiceRoute = parseInterviewVoiceRoute(session.voice_route);
    if (!voiceRoute && session.job_id) {
      const { data: job } = await auth.client.from(jobReadTable()).select('region').eq('id', session.job_id).maybeSingle();
      voiceRoute = resolveInterviewVoiceRoute(job?.region);
    }
    voiceRoute ||= resolveInterviewVoiceRoute(null);

    const requestId = createAiUsageRequestId();
    const startedAt = Date.now();
    // Voice recognition cost is included in the unified per-minute `interview_minute`
    // session billing; only internal telemetry is recorded here.

    const sessionLanguage: 'zh' | 'en' = session.language === 'en'
      ? 'en'
      : session.language === 'zh'
        ? 'zh'
        : toVoiceLanguage(uiLocale);
    const hotwords = extractSessionAsrHotwords({
      targetCompany: session.target_company,
      digest: parseInterviewContextDigest(session.context_digest),
      language: sessionLanguage,
    });

    try {
      const result = await recognizeWithDoubao({
        audioBase64,
        audioMimeType,
        language: sessionLanguage,
        hotwords,
      });
      await recordAiUsageEvent({
        userId: auth.user.id,
        feature: 'interview_asr',
        provider: 'doubao',
        modality: 'audio',
        model: result.usage.model || getDoubaoAsrModel(),
        requestId,
        usageSource: result.usage.usageSource,
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        totalTokens: result.usage.totalTokens,
        inputAudioSeconds: result.usage.inputAudioSeconds,
        inputAudioBytes: result.audioBytes,
        audioTokens: result.usage.audioTokens,
        textCharacters: countTextCharacters(result.text),
        billingUnit: result.usage.inputAudioSeconds !== null ? 'audio_seconds' : null,
        billingUnits: result.usage.inputAudioSeconds,
        measurementSource: result.usage.inputAudioSeconds !== null ? 'provider' : 'request',
        interviewSessionId: parsedSessionId,
        metadata: {
          provider_request_id: result.usage.requestId,
          audio_mime_type: audioMimeType || null,
          realtime_route: voiceRoute.id,
          fallback: fallback === true,
        },
        durationMs: Date.now() - startedAt,
      });

      return NextResponse.json({ text: result.text, silence: !result.text.trim() });
    } catch (error) {
      await recordAiUsageError({
        userId: auth.user.id,
        feature: 'interview_asr',
        provider: 'doubao',
        modality: 'audio',
        model: getDoubaoAsrModel(),
        requestId,
        usageSource: 'unknown',
        measurementSource: 'request',
        interviewSessionId: parsedSessionId,
        metadata: {
          audio_base64_length: audioBase64.length,
          audio_mime_type: audioMimeType || null,
          realtime_route: voiceRoute.id,
          fallback: fallback === true,
        },
        durationMs: Date.now() - startedAt,
        error,
      });
      throw error;
    }
  } catch (error) {
    const creditErr = creditResponse(error, uiLocale);
    if (creditErr) return creditErr;
    const fallbackError = pickLocale(uiLocale, {
      en: 'Speech recognition failed',
      'zh-TW': '語音辨識失敗',
      'zh-CN': '语音识别失败',
    });
    const message = error instanceof Error ? error.message : fallbackError;
    const isSilence =
      message.includes('no valid speech')
      || message.includes('silence')
      || message.includes('20000003')
      || message.includes('empty audio')
      || message.includes('invalid argument');
    if (isSilence) return NextResponse.json({ text: '', silence: true });
    console.error('ASR error:', error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
