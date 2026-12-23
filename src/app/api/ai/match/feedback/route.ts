import { NextRequest, NextResponse } from 'next/server';
import { getAuthContext, unauthorizedResponse } from '@/lib/auth-server';
import { jobReadTable } from '@/lib/job-read-source';
import { normalizeAppLocale, pickLocale, resolveRequestLocale } from '@/lib/request-locale';

const FEEDBACK_VALUES = new Set(['interested', 'not_interested', 'inaccurate']);

function positiveInteger(value: unknown): number | null {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

export async function POST(request: NextRequest) {
  let locale = resolveRequestLocale(request);
  try {
    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedResponse(request, locale);

    const body: unknown = await request.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Invalid request body',
            'zh-TW': '請求內容格式錯誤',
            'zh-CN': '请求体格式错误',
          }),
        },
        { status: 400 },
      );
    }
    const payload = body as Record<string, unknown>;
    if (payload.locale !== undefined && !normalizeAppLocale(payload.locale)) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Invalid locale parameter',
            'zh-TW': '語言參數無效',
            'zh-CN': '语言参数无效',
          }),
        },
        { status: 400 },
      );
    }
    locale = resolveRequestLocale(request, payload.locale);

    const resumeId = positiveInteger(payload.resumeId ?? payload.resume_id);
    const jobId = positiveInteger(payload.jobId ?? payload.job_id);
    const feedback = typeof payload.feedback === 'string' ? payload.feedback : '';
    if (!resumeId || !jobId || !FEEDBACK_VALUES.has(feedback)) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Invalid feedback parameters',
            'zh-TW': '回饋參數無效',
            'zh-CN': '反馈参数无效',
          }),
        },
        { status: 400 },
      );
    }

    const { data: resume, error: resumeError } = await auth.client
      .from('resumes')
      .select('id, profile_version')
      .eq('id', resumeId)
      .eq('user_id', auth.user.id)
      .maybeSingle();
    if (resumeError) throw new Error(`验证简历归属失败: ${resumeError.message}`);
    if (!resume) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Resume not found or access denied',
            'zh-TW': '履歷不存在或無權使用',
            'zh-CN': '简历不存在或无权使用',
          }),
        },
        { status: 404 },
      );
    }

    const { data: job, error: jobError } = await auth.client
      .from(jobReadTable())
      .select('id')
      .eq('id', jobId)
      .maybeSingle();
    if (jobError) throw new Error(`验证岗位失败: ${jobError.message}`);
    if (!job) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Job not found',
            'zh-TW': '職位不存在',
            'zh-CN': '岗位不存在',
          }),
        },
        { status: 404 },
      );
    }

    const profileVersion = positiveInteger(resume.profile_version);
    if (!profileVersion) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Resume profile version is not ready yet',
            'zh-TW': '履歷畫像版本尚未準備好',
            'zh-CN': '简历画像版本尚未准备好',
          }),
        },
        { status: 409 },
      );
    }

    const { data, error } = await auth.client
      .from('ai_match_feedback')
      .upsert({
        user_id: auth.user.id,
        resume_id: resumeId,
        job_id: jobId,
        resume_profile_version: profileVersion,
        feedback,
        locale,
      }, { onConflict: 'user_id,resume_id,job_id,resume_profile_version' })
      .select('id, resume_id, job_id, resume_profile_version, feedback, locale, created_at')
      .single();
    if (error || !data) throw new Error(`保存匹配反馈失败: ${error?.message || '未返回反馈记录'}`);

    return NextResponse.json({ feedback: data });
  } catch (error) {
    console.error('[AI match feedback] failed:', error);
    return NextResponse.json(
      {
        error: pickLocale(locale, {
          en: 'Failed to save feedback',
          'zh-TW': '儲存回饋失敗',
          'zh-CN': '保存反馈失败',
        }),
      },
      { status: 500 },
    );
  }
}

export async function DELETE(request: NextRequest) {
  const locale = resolveRequestLocale(request);
  try {
    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedResponse(request, locale);
    const body: unknown = await request.json().catch(() => null);
    const payload = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {};
    const resumeId = positiveInteger(payload.resumeId ?? payload.resume_id ?? request.nextUrl.searchParams.get('resumeId'));
    const jobId = positiveInteger(payload.jobId ?? payload.job_id ?? request.nextUrl.searchParams.get('jobId'));
    if (!resumeId || !jobId) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Invalid feedback parameters',
            'zh-TW': '回饋參數無效',
            'zh-CN': '反馈参数无效',
          }),
        },
        { status: 400 },
      );
    }

    const { data: resume, error: resumeError } = await auth.client
      .from('resumes')
      .select('id, profile_version')
      .eq('id', resumeId)
      .eq('user_id', auth.user.id)
      .maybeSingle();
    if (resumeError) throw new Error(`验证简历归属失败: ${resumeError.message}`);
    if (!resume) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Resume not found or access denied',
            'zh-TW': '履歷不存在或無權使用',
            'zh-CN': '简历不存在或无权使用',
          }),
        },
        { status: 404 },
      );
    }
    const profileVersion = positiveInteger(resume.profile_version);
    if (!profileVersion) return NextResponse.json({ ok: true });

    const { error } = await auth.client
      .from('ai_match_feedback')
      .delete()
      .eq('user_id', auth.user.id)
      .eq('resume_id', resumeId)
      .eq('job_id', jobId)
      .eq('resume_profile_version', profileVersion);
    if (error) throw new Error(`删除匹配反馈失败: ${error.message}`);
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error('[AI match feedback] delete failed:', error);
    return NextResponse.json(
      {
        error: pickLocale(locale, {
          en: 'Failed to delete feedback',
          'zh-TW': '刪除回饋失敗',
          'zh-CN': '删除反馈失败',
        }),
      },
      { status: 500 },
    );
  }
}

export async function GET(request: NextRequest) {
  const locale = resolveRequestLocale(request);
  try {
    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedResponse(request, locale);
    const resumeId = positiveInteger(request.nextUrl.searchParams.get('resumeId'));
    if (!resumeId) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Invalid resume ID',
            'zh-TW': '履歷 ID 無效',
            'zh-CN': '简历 ID 无效',
          }),
        },
        { status: 400 },
      );
    }

    const { data: resume, error: resumeError } = await auth.client
      .from('resumes')
      .select('id, profile_version')
      .eq('id', resumeId)
      .eq('user_id', auth.user.id)
      .maybeSingle();
    if (resumeError) throw new Error(`验证简历归属失败: ${resumeError.message}`);
    if (!resume) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Resume not found or access denied',
            'zh-TW': '履歷不存在或無權使用',
            'zh-CN': '简历不存在或无权使用',
          }),
        },
        { status: 404 },
      );
    }
    const profileVersion = positiveInteger(resume.profile_version);
    if (!profileVersion) return NextResponse.json({ feedback: [] });

    const { data, error } = await auth.client
      .from('ai_match_feedback')
      .select('job_id, feedback, locale, created_at')
      .eq('user_id', auth.user.id)
      .eq('resume_id', resumeId)
      .eq('resume_profile_version', profileVersion)
      .order('created_at', { ascending: false });
    if (error) throw new Error(`读取匹配反馈失败: ${error.message}`);
    return NextResponse.json({ feedback: data || [], resume_profile_version: profileVersion });
  } catch (error) {
    console.error('[AI match feedback] read failed:', error);
    return NextResponse.json(
      {
        error: pickLocale(locale, {
          en: 'Failed to load feedback',
          'zh-TW': '讀取回饋失敗',
          'zh-CN': '读取反馈失败',
        }),
      },
      { status: 500 },
    );
  }
}
