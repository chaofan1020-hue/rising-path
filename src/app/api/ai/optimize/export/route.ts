import { NextRequest, NextResponse } from 'next/server';
import { getAuthContext, unauthorizedResponse } from '@/lib/auth-server';
import { optimizedResumeSchema } from '@/lib/optimized-resume-contract';
import {
  resumeToDocx, resumeToMarkdown, resumeToPlainText, safeExportName,
  type OptimizedResumeLike,
} from '@/lib/ats-engine/render';
import { pickLocale, resolveRequestLocale } from '@/lib/request-locale';

// Export the resume the user is actually looking at.
//
// `docx` is generated server-side as real OOXML (single column, real paragraphs, bullet list
// items, no tables / text boxes / images) so an ATS can parse it back. PDF is deliberately *not*
// produced here: the client prints a single-column HTML view, which yields a text-layer PDF
// without shipping a headless browser into this process.

export const runtime = 'nodejs';

const FORMATS = {
  docx: {
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    extension: 'docx',
  },
  md: { contentType: 'text/markdown; charset=utf-8', extension: 'md' },
  txt: { contentType: 'text/plain; charset=utf-8', extension: 'txt' },
} as const;

type ExportFormat = keyof typeof FORMATS;

function positiveInteger(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function isFormat(value: unknown): value is ExportFormat {
  return typeof value === 'string' && Object.hasOwn(FORMATS, value);
}

function contentDisposition(name: string, extension: string): string {
  const ascii = name.replace(/[^\x20-\x7e]+/g, '_').replace(/["\\]/g, '_') || 'resume';
  return `attachment; filename="${ascii}.${extension}"; filename*=UTF-8''${encodeURIComponent(`${name}.${extension}`)}`;
}

export async function POST(request: NextRequest) {
  let locale = resolveRequestLocale(request);
  try {
    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedResponse(request, locale);

    const body = await request.json();
    locale = resolveRequestLocale(request, body?.locale);
    const format = body?.format;
    if (!isFormat(format)) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Unsupported export format. Only docx, md, and txt are supported.',
            'zh-TW': '不支援的匯出格式，僅支援 docx / md / txt',
            'zh-CN': '不支持的导出格式，仅支持 docx / md / txt',
          }),
        },
        { status: 400 },
      );
    }

    let data: OptimizedResumeLike | null = null;
    let defaultName = '';

    if (body?.resumeData !== undefined && body?.resumeData !== null) {
      const parsed = optimizedResumeSchema.omit({ change_items: true }).safeParse(body.resumeData);
      if (!parsed.success) {
        return NextResponse.json(
          {
            error: pickLocale(locale, {
              en: 'Invalid resume content format for export',
              'zh-TW': '要匯出的履歷內容格式無效',
              'zh-CN': '要导出的简历内容格式无效',
            }),
          },
          { status: 400 },
        );
      }
      data = parsed.data as OptimizedResumeLike;
    } else {
      const optimizationId = positiveInteger(body?.optimizationId);
      if (optimizationId === null) {
        return NextResponse.json(
          {
            error: pickLocale(locale, {
              en: 'Either optimizationId or resumeData is required',
              'zh-TW': '必須提供優化版本 ID 或履歷內容',
              'zh-CN': '必须提供优化版本 ID 或简历内容',
            }),
          },
          { status: 400 },
        );
      }
      const { data: record, error } = await auth.client
        .from('resume_optimizations')
        .select('id, target_company, target_position, optimized_content, reviewed_content')
        .eq('id', optimizationId)
        .eq('user_id', auth.user.id)
        .single();
      if (error || !record) {
        return NextResponse.json(
          {
            error: pickLocale(locale, {
              en: 'Optimization version not found or access denied',
              'zh-TW': '優化版本不存在或無權存取',
              'zh-CN': '优化版本不存在或无权访问',
            }),
          },
          { status: 404 },
        );
      }
      const parsed = optimizedResumeSchema
        .omit({ change_items: true })
        .safeParse(record.reviewed_content || record.optimized_content);
      if (!parsed.success) {
        return NextResponse.json(
          {
            error: pickLocale(locale, {
              en: 'Resume content for this optimization version cannot be exported',
              'zh-TW': '此優化版本的履歷內容無法匯出',
              'zh-CN': '该优化版本的简历内容无法导出',
            }),
          },
          { status: 422 },
        );
      }
      data = parsed.data as OptimizedResumeLike;
      defaultName = [record.target_company, record.target_position].filter(Boolean).join('-');
    }

    const requested = typeof body?.fileName === 'string' ? body.fileName.trim() : '';
    const name = safeExportName(requested || defaultName || data.name || 'resume-ats');
    const meta = FORMATS[format];
    const headers = {
      'Content-Type': meta.contentType,
      'Content-Disposition': contentDisposition(name, meta.extension),
      'Cache-Control': 'private, no-store',
    };

    if (format === 'docx') {
      const buffer = await resumeToDocx(data);
      return new NextResponse(new Uint8Array(buffer), { headers });
    }
    if (format === 'md') {
      return new NextResponse(resumeToMarkdown(data), { headers });
    }
    return new NextResponse(resumeToPlainText(data), { headers });
  } catch (error) {
    console.error('[ats-export] failed:', error);
    return NextResponse.json(
      {
        error: pickLocale(locale, {
          en: 'Failed to export resume. Please try again later.',
          'zh-TW': '匯出履歷失敗，請稍後重試',
          'zh-CN': '导出简历失败，请稍后重试',
        }),
      },
      { status: 500 },
    );
  }
}
