import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseClient } from '@/storage/database/supabase-client';
import { hasValidAdminSession } from '@/lib/admin-auth';
import { getAuthContext, unauthorizedResponse } from '@/lib/auth-server';
import { consumeAuthRateLimit } from '@/lib/auth-security';
import {
  hasSupportedResumeFileSignature,
  isSupportedResumeFile,
  MAX_RESUME_FILE_SIZE_BYTES,
  sanitizeResumeRecord,
  type ResumeFileOptions,
} from '@/lib/resume-parser';
import { processResume } from '@/lib/resume-processing';
import { deleteResumeFile, uploadResumeFile } from '@/lib/resume-storage';
import { creditResponse, holdCredits, releaseCredits } from '@/lib/credits';
import { pickLocale, resolveRequestLocale } from '@/lib/request-locale';

export async function GET(request: NextRequest) {
  const locale = resolveRequestLocale(request);
  try {
    const isAdmin = await hasValidAdminSession(request);
    if (isAdmin) {
      return NextResponse.json({ error: '管理员请使用 /api/admin/resumes 获取脱敏分页数据' }, { status: 403 });
    }
    const auth = isAdmin ? null : await getAuthContext(request);
    if (!isAdmin && !auth) return unauthorizedResponse(request, locale);
    const client = isAdmin ? getSupabaseClient() : auth!.client;
    let query = client.from('resumes').select('*');
    if (auth) query = query.eq('user_id', auth.user.id);

    const { data, error } = await query.order('created_at', { ascending: false });
    if (error) throw new Error(`查询简历失败: ${error.message}`);

    return NextResponse.json({
      resumes: (data || []).map((resume) => sanitizeResumeRecord(resume)),
    });
  } catch (error) {
    console.error('Error fetching resumes:', error);
    return NextResponse.json(
      {
        error: pickLocale(locale, {
          en: 'Failed to load resumes',
          'zh-TW': '取得履歷列表失敗',
          'zh-CN': '获取简历列表失败',
        }),
      },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  const locale = resolveRequestLocale(request);
  try {
    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedResponse(request, locale);
    const rateLimit = await consumeAuthRateLimit(`resume-upload:user:${auth.user.id}`, 8, 600, 900);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Too many resume uploads. Please try again later.',
            'zh-TW': '履歷上傳過於頻繁，請稍後再試',
            'zh-CN': '简历上传过于频繁，请稍后再试',
          }),
        },
        { status: 429, headers: { 'Retry-After': String(Math.max(rateLimit.retryAfterSeconds, 60)) } },
      );
    }
    const client = auth.client;
    const formData = await request.formData();
    const fileEntry = formData.get('file');

    if (!(fileEntry instanceof File)) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'No file provided',
            'zh-TW': '未提供檔案',
            'zh-CN': '未提供文件',
          }),
        },
        { status: 400 },
      );
    }
    if (fileEntry.size === 0) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'File is empty',
            'zh-TW': '檔案內容為空',
            'zh-CN': '文件内容为空',
          }),
        },
        { status: 400 },
      );
    }
    if (fileEntry.size > MAX_RESUME_FILE_SIZE_BYTES) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Resume file cannot exceed 10MB',
            'zh-TW': '履歷檔案不能超過 10MB',
            'zh-CN': '简历文件不能超过 10MB',
          }),
        },
        { status: 413 },
      );
    }

    const fileName = fileEntry.name.trim() || 'resume';
    const fileOptions: ResumeFileOptions = {
      fileName,
      contentType: fileEntry.type,
    };
    if (!isSupportedResumeFile(fileOptions)) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Unsupported file format. Only PDF, DOCX, and TXT are supported.',
            'zh-TW': '不支援的檔案格式，目前僅支援 PDF、DOCX 和 TXT',
            'zh-CN': '不支持的文件格式，目前仅支持 PDF、DOCX 和 TXT',
          }),
        },
        { status: 400 },
      );
    }

    const buffer = Buffer.from(await fileEntry.arrayBuffer());
    if (!hasSupportedResumeFileSignature(buffer, fileOptions)) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'File contents do not match the declared file format',
            'zh-TW': '檔案內容與宣告格式不符',
            'zh-CN': '文件内容与声明格式不匹配',
          }),
        },
        { status: 400 },
      );
    }

    const billingHold = await holdCredits({
      userId: auth.user.id,
      metric: 'resume_parse',
      units: 1,
      bizType: 'resume',
      ttlSeconds: 900,
      metadata: { file_name: fileName },
      locale,
    });

    const storedUserInfo = { file_type: fileEntry.type };
    let fileKey: string | null = null;
    let resumeData: { id: number } & Record<string, unknown>;
    try {
      fileKey = await uploadResumeFile(buffer, auth.user.id, fileName, fileEntry.type);
      const { data, error: insertError } = await client
        .from('resumes')
        .insert({
          file_key: fileKey,
          file_name: fileName,
          parsed_content: pickLocale(locale, {
            en: 'Parsing resume content...',
            'zh-TW': '正在解析履歷內容...',
            'zh-CN': '正在解析简历内容...',
          }),
          user_info: storedUserInfo,
          user_id: auth.user.id,
          processing_status: 'uploaded',
          processing_stage: 'queued',
          processing_attempts: 0,
        })
        .select()
        .single();

      if (insertError || !data) {
        throw new Error(`创建简历记录失败: ${insertError?.message || '未返回简历记录'}`);
      }
      resumeData = data as { id: number } & Record<string, unknown>;
      await client
        .from('profiles')
        .update({ active_resume_id: resumeData.id, updated_at: new Date().toISOString() })
        .eq('id', auth.user.id);
    } catch (error) {
      await releaseCredits(billingHold, 'resume_upload_failed');
      if (fileKey) {
        try {
          await deleteResumeFile(fileKey);
        } catch (cleanupError) {
          console.error('[Resume] orphaned upload cleanup failed:', cleanupError);
        }
      }
      throw error;
    }

    void processResume({
      resumeId: resumeData.id,
      userId: auth.user.id,
      buffer,
      fileOptions,
      initialUserInfo: storedUserInfo,
      source: 'initial_parse',
      billingHoldId: billingHold.holdId,
    }).catch((error) => {
      console.error('Background parsing error:', error);
    });

    return NextResponse.json({ resume: sanitizeResumeRecord(resumeData) });
  } catch (error) {
    console.error('Error uploading resume:', error);
    const creditsResponse = creditResponse(error, locale);
    if (creditsResponse) return creditsResponse;
    return NextResponse.json(
      {
        error: pickLocale(locale, {
          en: 'Failed to upload resume',
          'zh-TW': '上傳履歷失敗',
          'zh-CN': '上传简历失败',
        }),
      },
      { status: 500 },
    );
  }
}
