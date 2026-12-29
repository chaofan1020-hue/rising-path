import { NextRequest, NextResponse } from 'next/server';
import { getAuthContext, unauthorizedResponse } from '@/lib/auth-server';
import { requireConfirmedResume } from '@/lib/resume-access';
import { downloadResumeFile } from '@/lib/resume-storage';
import { jobReadTable } from '@/lib/job-read-source';
import { resolveRegionKey } from '@/lib/region-dna';
import type { UserSegmentation } from '@/lib/user-segmentation';
import { diagnoseResume } from '@/lib/ats-engine/diagnose';
import { cleanJdText } from '@/lib/ats-engine/jd-keywords';
import { resolveVisualResumeText } from '@/lib/ats-engine/resume-structure';
import type { JdKeyword } from '@/lib/ats-engine/types';
import { pickLocale, resolveRequestLocale } from '@/lib/request-locale';

// Deterministic ATS diagnosis: no model call, no credit spend, and the same resume + JD always
// produces the same numbers. The file bytes are downloaded here (not inside the engine) so the
// engine stays a pure function; when the object is missing the diagnosis degrades and says so.

const MAX_DIAGNOSED_FILE_BYTES = 15 * 1024 * 1024;

function positiveInteger(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function textValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function curatedKeywords(value: unknown): JdKeyword[] | null {
  if (!Array.isArray(value)) return null;
  const parsed = value
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map((item) => {
      const name = textValue(item.name);
      if (!name) return null;
      const category = ['technical', 'tool', 'domain', 'method', 'soft', 'credential'].includes(String(item.category))
        ? item.category as JdKeyword['category']
        : 'technical';
      const importance = item.importance === 'nice_to_have' ? 'nice_to_have' : 'must_have';
      return { name, category, importance } as JdKeyword;
    })
    .filter((item): item is JdKeyword => item !== null);
  return parsed.length ? parsed : null;
}

async function readResumeBytes(fileKey: string): Promise<Uint8Array | null> {
  if (!fileKey || fileKey.startsWith('local://')) return null;
  try {
    const buffer = await downloadResumeFile(fileKey);
    if (buffer.byteLength > MAX_DIAGNOSED_FILE_BYTES) return null;
    return new Uint8Array(buffer);
  } catch {
    return null;
  }
}

export async function POST(request: NextRequest) {
  let locale = resolveRequestLocale(request);
  try {
    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedResponse(request, locale);

    const body = await request.json();
    locale = resolveRequestLocale(request, body?.locale);
    const resumeId = positiveInteger(body?.resumeId);
    if (resumeId === null) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Invalid resume ID',
            'zh-TW': '履歷 ID 無效',
            'zh-CN': '简历 ID 无效',
          }),
        },
        { status: 404 },
      );
    }
    const jobIdValue = body?.jobId;
    const jobId = jobIdValue === undefined || jobIdValue === null || jobIdValue === ''
      ? null
      : positiveInteger(jobIdValue);
    if (jobIdValue !== undefined && jobIdValue !== null && jobIdValue !== '' && jobId === null) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Invalid target job ID',
            'zh-TW': '目標職位 ID 無效',
            'zh-CN': '目标岗位 ID 无效',
          }),
        },
        { status: 400 },
      );
    }

    const access = await requireConfirmedResume(auth.client, resumeId, auth.user.id, locale);
    if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
    const resume = access.resume;

    let position = textValue(body?.targetPosition);
    let company = textValue(body?.targetCompany);
    let region = textValue(body?.targetRegion);
    let jdContent = textValue(body?.jdContent);

    if (jobId !== null) {
      const { data, error } = await auth.client
        .from(jobReadTable())
        .select('id, title, company, region, description, requirements')
        .eq('id', jobId)
        .eq('is_active', true)
        .maybeSingle();
      if (error) throw new Error(`查询诊断岗位失败: ${error.message}`);
      if (!data) {
        return NextResponse.json(
          {
            error: pickLocale(locale, {
              en: 'Target job not found or no longer active',
              'zh-TW': '目標職位不存在或已下架',
              'zh-CN': '目标岗位不存在或已下架',
            }),
          },
          { status: 404 },
        );
      }
      position ||= textValue(data.title);
      company ||= textValue(data.company);
      region ||= textValue(data.region);
      jdContent ||= [data.description, data.requirements].filter(Boolean).join('\n\n');
    }
    jdContent = cleanJdText(jdContent);

    if (!position) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Target position is required',
            'zh-TW': '目標職位不能為空',
            'zh-CN': '目标岗位不能为空',
          }),
        },
        { status: 400 },
      );
    }

    const segmentation = (resume.segmentation && typeof resume.segmentation === 'object')
      ? resume.segmentation as UserSegmentation
      : null;
    if (!region) region = resolveRegionKey(segmentation?.regions?.[0] || '') || '';

    const fileName = textValue(resume.file_name) || 'resume';
    const buffer = await readResumeBytes(textValue(resume.file_key));
    const parsedContent = await resolveVisualResumeText(textValue(resume.parsed_content), buffer, fileName);

    const diagnosis = await diagnoseResume({
      resume: {
        id: resume.id,
        fileName,
        parsedContent,
        profile: resume.profile,
        userInfo: resume.user_info,
        segmentation,
      },
      target: { jobId, position, company, region, jdContent },
      buffer,
      keywords: curatedKeywords(body?.keywords),
      locale,
    });

    const softCount = diagnosis.keywords.soft.total;
    return NextResponse.json({
      engine: diagnosis.engine,
      target: {
        jobId,
        position,
        company,
        region,
        jdChars: jdContent.length,
        jdKeywordCount: diagnosis.jdKeywords.length - softCount,
      },
      resume: {
        id: resume.id,
        name: textValue((resume.user_info as Record<string, unknown> | null)?.name) || fileName.replace(/\.[^.]+$/, ''),
        fileName,
        fileType: diagnosis.fileType,
        sizeBytes: diagnosis.sizeBytes,
        pages: diagnosis.pages,
        language: diagnosis.language,
      },
      score: diagnosis.score,
      keywords: diagnosis.keywords,
      format: diagnosis.format,
      impact: diagnosis.impact,
      jdKeywords: diagnosis.jdKeywords,
      suggestions: diagnosis.suggestions,
      warnings: diagnosis.warnings,
    });
  } catch (error) {
    console.error('[ats-diagnose] failed:', error);
    return NextResponse.json(
      {
        error: pickLocale(locale, {
          en: 'Resume diagnosis failed. Please try again later.',
          'zh-TW': '履歷診斷失敗，請稍後重試',
          'zh-CN': '简历诊断失败，请稍后重试',
        }),
      },
      { status: 500 },
    );
  }
}
