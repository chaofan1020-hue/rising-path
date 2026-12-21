import { NextRequest, NextResponse } from 'next/server';
import { ADMIN_PERMISSIONS, requireAdminPermission } from '@/lib/admin-permissions';
import { recordAdminAuditEvent, recordAdminAuditFailure } from '@/lib/admin-audit';
import {
  ALL_VOICE_STYLES,
  EXCLUDED_INTERVIEW_VOICES,
  type VoiceGender,
  type VoiceLanguage,
} from '@/lib/interview-voice-catalog';
import type { InterviewVoiceStyle } from '@/lib/interview-company-context';
import {
  VoiceStoreValidationError,
  applyAddVoice,
  applyDeleteVoice,
  applyUpdateVoice,
  loadManagedDoubaoVoices,
  resetManagedDoubaoVoices,
  saveManagedDoubaoVoices,
} from '@/lib/interview-voice-store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function buildSummary(voices: Array<{ language: VoiceLanguage; gender: VoiceGender; enabled: boolean }>) {
  const zhAll = voices.filter((v) => v.language === 'zh');
  const enAll = voices.filter((v) => v.language === 'en');
  return {
    total: voices.length,
    enabledTotal: voices.filter((v) => v.enabled).length,
    zhTotal: zhAll.length,
    zhEnabled: zhAll.filter((v) => v.enabled).length,
    enTotal: enAll.length,
    enEnabled: enAll.filter((v) => v.enabled).length,
  };
}

export async function GET(request: NextRequest) {
  const permissionError = await requireAdminPermission(request, ADMIN_PERMISSIONS.configWrite);
  if (permissionError) return permissionError;

  try {
    const forceRefresh = request.nextUrl.searchParams.get('refresh') === '1';
    const snapshot = await loadManagedDoubaoVoices({ forceRefresh });
    return NextResponse.json({
      voices: snapshot.voices,
      source: snapshot.source,
      updatedAt: snapshot.updatedAt,
      summary: buildSummary(snapshot.voices),
      styles: ALL_VOICE_STYLES,
      excludedVoices: EXCLUDED_INTERVIEW_VOICES,
    });
  } catch (error) {
    console.error('[Admin Voices] GET failed:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '读取豆包音色列表失败' },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  const permissionError = await requireAdminPermission(request, ADMIN_PERMISSIONS.configWrite);
  if (permissionError) return permissionError;

  try {
    const body = (await request.json()) as {
      id?: string;
      language?: VoiceLanguage;
      gender?: VoiceGender;
      label?: string;
      styles?: InterviewVoiceStyle[];
      note?: string;
      enabled?: boolean;
      isDefault?: boolean;
    };

    const current = await loadManagedDoubaoVoices({ forceRefresh: true });
    const nextVoices = applyAddVoice(current.voices, {
      id: body.id || '',
      language: body.language === 'en' ? 'en' : 'zh',
      gender: body.gender === 'female' ? 'female' : 'male',
      label: body.label || '',
      styles: Array.isArray(body.styles) ? body.styles : ['balanced'],
      note: body.note,
      enabled: body.enabled,
      isDefault: body.isDefault,
    });

    const saved = await saveManagedDoubaoVoices(nextVoices);
    await recordAdminAuditEvent({
      request,
      action: 'voice.create',
      resourceType: 'doubao_interview_voices',
      resourceId: `${body.language === 'en' ? 'en' : 'zh'}:${(body.id || '').trim()}`,
      afterData: body,
    });

    return NextResponse.json({
      voices: saved.voices,
      source: saved.source,
      updatedAt: saved.updatedAt,
      summary: buildSummary(saved.voices),
    });
  } catch (error) {
    if (error instanceof VoiceStoreValidationError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('[Admin Voices] POST failed:', error);
    await recordAdminAuditFailure({
      request,
      action: 'voice.create',
      resourceType: 'doubao_interview_voices',
      error,
    });
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '添加豆包音色失败' },
      { status: 500 },
    );
  }
}

export async function PATCH(request: NextRequest) {
  const permissionError = await requireAdminPermission(request, ADMIN_PERMISSIONS.configWrite);
  if (permissionError) return permissionError;

  try {
    const body = (await request.json()) as {
      action?: 'reset' | 'update';
      id?: string;
      language?: VoiceLanguage;
      label?: string;
      gender?: VoiceGender;
      styles?: InterviewVoiceStyle[];
      note?: string;
      enabled?: boolean;
      isDefault?: boolean;
    };

    if (body.action === 'reset') {
      const resetSnapshot = await resetManagedDoubaoVoices();
      await recordAdminAuditEvent({
        request,
        action: 'voice.reset_defaults',
        resourceType: 'doubao_interview_voices',
        resourceId: 'default_catalog',
      });
      return NextResponse.json({
        voices: resetSnapshot.voices,
        source: resetSnapshot.source,
        updatedAt: resetSnapshot.updatedAt,
        summary: buildSummary(resetSnapshot.voices),
      });
    }

    if (!body.id) {
      return NextResponse.json({ error: '缺少音色 ID' }, { status: 400 });
    }

    const current = await loadManagedDoubaoVoices({ forceRefresh: true });
    const nextVoices = applyUpdateVoice(current.voices, {
      id: body.id,
      language: body.language === 'en' ? 'en' : 'zh',
      label: body.label,
      gender: body.gender,
      styles: body.styles,
      note: body.note,
      enabled: body.enabled,
      isDefault: body.isDefault,
    });

    const saved = await saveManagedDoubaoVoices(nextVoices);
    await recordAdminAuditEvent({
      request,
      action: 'voice.update',
      resourceType: 'doubao_interview_voices',
      resourceId: `${body.language === 'en' ? 'en' : 'zh'}:${body.id.trim()}`,
      afterData: body,
    });

    return NextResponse.json({
      voices: saved.voices,
      source: saved.source,
      updatedAt: saved.updatedAt,
      summary: buildSummary(saved.voices),
    });
  } catch (error) {
    if (error instanceof VoiceStoreValidationError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('[Admin Voices] PATCH failed:', error);
    await recordAdminAuditFailure({
      request,
      action: 'voice.update',
      resourceType: 'doubao_interview_voices',
      error,
    });
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '更新豆包音色失败' },
      { status: 500 },
    );
  }
}

export async function DELETE(request: NextRequest) {
  const permissionError = await requireAdminPermission(request, ADMIN_PERMISSIONS.configWrite);
  if (permissionError) return permissionError;

  try {
    const id = request.nextUrl.searchParams.get('id')?.trim() || '';
    const language: VoiceLanguage = request.nextUrl.searchParams.get('language') === 'en' ? 'en' : 'zh';
    if (!id) {
      return NextResponse.json({ error: '缺少音色 ID' }, { status: 400 });
    }

    const current = await loadManagedDoubaoVoices({ forceRefresh: true });
    const nextVoices = applyDeleteVoice(current.voices, id, language);
    const saved = await saveManagedDoubaoVoices(nextVoices);

    await recordAdminAuditEvent({
      request,
      action: 'voice.delete',
      resourceType: 'doubao_interview_voices',
      resourceId: `${language}:${id}`,
    });

    return NextResponse.json({
      voices: saved.voices,
      source: saved.source,
      updatedAt: saved.updatedAt,
      summary: buildSummary(saved.voices),
    });
  } catch (error) {
    if (error instanceof VoiceStoreValidationError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('[Admin Voices] DELETE failed:', error);
    await recordAdminAuditFailure({
      request,
      action: 'voice.delete',
      resourceType: 'doubao_interview_voices',
      error,
    });
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '删除豆包音色失败' },
      { status: 500 },
    );
  }
}
