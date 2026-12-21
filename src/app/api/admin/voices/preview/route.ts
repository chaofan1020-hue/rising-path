import { NextRequest, NextResponse } from 'next/server';
import { ADMIN_PERMISSIONS, requireAdminPermission } from '@/lib/admin-permissions';
import {
  isValidDoubaoVoiceIdFormat,
  normalizeDoubaoVoiceIdInput,
  type VoiceLanguage,
} from '@/lib/interview-voice-catalog';
import { createTTSProviderClient, TTSProviderConfigError } from '@/lib/tts-provider';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DEFAULT_PREVIEW_TEXT: Record<VoiceLanguage, string> = {
  zh: '你好，我是今天的面试官。刚才看了你简历里的核心项目，能直接说说你当时做出的最关键技术取舍吗？',
  en: 'Hi, I will be your interviewer today. Looking at the main project on your resume, could you walk me through the toughest technical trade-off you owned?',
};

export async function POST(request: NextRequest) {
  const permissionError = await requireAdminPermission(request, ADMIN_PERMISSIONS.configWrite);
  if (permissionError) return permissionError;

  try {
    const body = (await request.json()) as {
      voiceId?: string;
      language?: string;
      text?: string;
      speechRate?: number;
      pitch?: number;
    };

    const voiceId = normalizeDoubaoVoiceIdInput(body.voiceId || '');
    if (!voiceId || !isValidDoubaoVoiceIdFormat(voiceId)) {
      return NextResponse.json({ error: '请填写有效的豆包音色 ID 再试听' }, { status: 400 });
    }

    const language: VoiceLanguage = body.language === 'en' ? 'en' : 'zh';
    const rawText = typeof body.text === 'string' && body.text.trim()
      ? body.text.trim().slice(0, 260)
      : DEFAULT_PREVIEW_TEXT[language];

    const speechRate = typeof body.speechRate === 'number' && Number.isFinite(body.speechRate)
      ? Math.max(-50, Math.min(100, body.speechRate))
      : 0;
    const pitch = typeof body.pitch === 'number' && Number.isFinite(body.pitch)
      ? Math.max(-6, Math.min(6, Math.round(body.pitch)))
      : 0;

    const ttsClient = createTTSProviderClient({ requestHeaders: request.headers });
    const result = await ttsClient.synthesize({
      text: rawText,
      language,
      speaker: voiceId,
      allowDirectSpeaker: true,
      speechRate,
      pitch,
    });

    if (!result.audio || result.audio.byteLength === 0) {
      return NextResponse.json(
        { error: `豆包未返回音频数据，请确认音色 ID「${voiceId}」在当前账号下已开通` },
        { status: 502 },
      );
    }

    return new NextResponse(result.audio, {
      headers: {
        'Content-Type': result.contentType || 'audio/mpeg',
        'Cache-Control': 'no-store',
        'X-Voice-Id': result.voiceId,
        'X-Audio-Bytes': String(result.audio.byteLength),
      },
    });
  } catch (error) {
    if (error instanceof TTSProviderConfigError) {
      return NextResponse.json({ error: error.message }, { status: 503 });
    }
    console.error('[Admin Voices Preview] failed:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '试听合成失败，请检查音色 ID 是否可用' },
      { status: 502 },
    );
  }
}
