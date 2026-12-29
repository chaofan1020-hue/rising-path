import { NextRequest, NextResponse } from 'next/server';
import { getAuthContext, unauthorizedResponse } from '@/lib/auth-server';
import { optimizedResumeSchema } from '@/lib/optimized-resume-contract';
import { downloadResumeFile } from '@/lib/resume-storage';
import { patchDocxInPlace, type DocxTextReplacement } from '@/lib/ats-engine/docx-patcher';
import {
  detectResumeDataLanguage,
  sanitizeResumeForLanguage,
} from '@/lib/ats-engine/language-guard';
import { resumeToPdf } from '@/lib/ats-engine/pdf-render';
import {
  resumeToDocx, resumeToMarkdown, resumeToPlainText, safeExportName,
  type OptimizedResumeLike,
} from '@/lib/ats-engine/render';
import { pickLocale, resolveRequestLocale } from '@/lib/request-locale';

// Export the resume the user is actually looking at:
//   * `docx`: when the source resume was a `.docx` file and accepted edits map cleanly onto
//     original paragraphs, patches `word/document.xml` in place (`X-Liorvix-Export-Mode: in-place`)
//     to preserve 100% of original Word styling; otherwise exports via the recruiter-grade
//     single-column OOXML template (`X-Liorvix-Export-Mode: template`).
//   * `pdf`: server-side single-column, selectable text-layer PDF honoring original language,
//     section order, skill groups, and custom sections (no ugly browser print headers).
//   * `md` / `txt`: strictly rendered in the resume's own language & section order.

export const runtime = 'nodejs';

const FORMATS = {
  docx: {
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    extension: 'docx',
  },
  pdf: { contentType: 'application/pdf', extension: 'pdf' },
  md: { contentType: 'text/markdown; charset=utf-8', extension: 'md' },
  txt: { contentType: 'text/plain; charset=utf-8', extension: 'txt' },
} as const;

type ExportFormat = keyof typeof FORMATS;

const MAX_INPLACE_DOCX_BYTES = 15 * 1024 * 1024;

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

function normSnippet(value: unknown): string {
  return String(value || '')
    .replace(/^[\s•\-*·▪◦‣●]+/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function buildInPlaceReplacements(
  changeItems: unknown,
  originalData: OptimizedResumeLike | null,
  finalData: OptimizedResumeLike,
): DocxTextReplacement[] {
  const pairs: DocxTextReplacement[] = [];
  const finalFlatText = resumeToPlainText(finalData).toLowerCase();

  if (Array.isArray(changeItems)) {
    for (const raw of changeItems) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Record<string, unknown>;
      if (item.status === 'skipped') continue;
      const before = typeof item.before === 'string' ? item.before.trim() : '';
      const after = typeof item.after === 'string' ? item.after.trim() : '';
      if (!before || !after || normSnippet(before) === normSnippet(after)) continue;
      // Only include edits that actually survive in the user's reviewed/exported resumeData.
      const probe = normSnippet(after).slice(0, 48);
      if (probe.length >= 8 && !finalFlatText.includes(probe)) continue;
      pairs.push({ before, after });
    }
  }

  // Also diff aligned bullets between originalData and finalData to catch manual user edits.
  if (originalData) {
    (originalData.experience || []).forEach((origExp, ei) => {
      const nextExp = finalData.experience?.[ei];
      if (!nextExp) return;
      (origExp.highlights || []).forEach((origBullet, bi) => {
        const nextBullet = nextExp.highlights?.[bi];
        if (origBullet && nextBullet && normSnippet(origBullet) !== normSnippet(nextBullet)) {
          pairs.push({ before: origBullet, after: nextBullet });
        }
      });
    });
    (originalData.projects || []).forEach((origProj, pi) => {
      const nextProj = finalData.projects?.[pi];
      if (!nextProj) return;
      (origProj.highlights || []).forEach((origBullet, bi) => {
        const nextBullet = nextProj.highlights?.[bi];
        if (origBullet && nextBullet && normSnippet(origBullet) !== normSnippet(nextBullet)) {
          pairs.push({ before: origBullet, after: nextBullet });
        }
      });
    });
    if (
      originalData.summary
      && finalData.summary
      && normSnippet(originalData.summary) !== normSnippet(finalData.summary)
    ) {
      pairs.push({ before: originalData.summary, after: finalData.summary });
    }
  }

  return pairs;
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
            en: 'Unsupported export format. Only docx, pdf, md, and txt are supported.',
            'zh-TW': '不支援的匯出格式，僅支援 docx / pdf / md / txt',
            'zh-CN': '不支持的导出格式，仅支持 docx / pdf / md / txt',
          }),
        },
        { status: 400 },
      );
    }

    const optimizationId = positiveInteger(body?.optimizationId);
    let record: Record<string, unknown> | null = null;
    if (optimizationId !== null) {
      const { data: found, error } = await auth.client
        .from('resume_optimizations')
        .select('id, resume_id, target_company, target_position, original_content, original_data, optimized_content, reviewed_content, change_items')
        .eq('id', optimizationId)
        .eq('user_id', auth.user.id)
        .maybeSingle();
      if (!error && found) {
        record = found as unknown as Record<string, unknown>;
      } else if (body?.resumeData === undefined || body?.resumeData === null) {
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
      if (record) {
        defaultName = [record.target_company, record.target_position].filter(Boolean).join('-');
      }
    } else if (record) {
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
    } else {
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

    // Backfill layout metadata from `record.original_data` if client payload didn't carry it,
    // and enforce language purity before rendering any export format.
    const originalData = record?.original_data && typeof record.original_data === 'object'
      ? (record.original_data as OptimizedResumeLike)
      : null;
    const mergedData: OptimizedResumeLike = {
      ...(originalData?.language ? { language: originalData.language } : {}),
      ...(originalData?.has_original_summary !== undefined ? { has_original_summary: originalData.has_original_summary } : {}),
      ...(originalData?.section_order?.length ? { section_order: originalData.section_order } : {}),
      ...(originalData?.section_titles ? { section_titles: originalData.section_titles } : {}),
      ...(originalData?.skill_groups?.length ? { skill_groups: originalData.skill_groups } : {}),
      ...(originalData?.custom_sections?.length ? { custom_sections: originalData.custom_sections } : {}),
      ...data,
    };
    const originalText = typeof record?.original_content === 'string' ? record.original_content : '';
    const lang = detectResumeDataLanguage(mergedData, originalText);
    const cleanData = sanitizeResumeForLanguage(mergedData, lang, originalText);

    const requested = typeof body?.fileName === 'string' ? body.fileName.trim() : '';
    const name = safeExportName(requested || defaultName || cleanData.name || 'resume-ats');
    const meta = FORMATS[format];
    const baseHeaders: Record<string, string> = {
      'Content-Type': meta.contentType,
      'Content-Disposition': contentDisposition(name, meta.extension),
      'Cache-Control': 'private, no-store',
    };

    if (format === 'docx') {
      const preserveOriginal = body?.preserveOriginalFormat !== false;
      const resumeId = positiveInteger(record?.resume_id);
      if (preserveOriginal && resumeId !== null) {
        try {
          const { data: resumeRow } = await auth.client
            .from('resumes')
            .select('file_key, file_name')
            .eq('id', resumeId)
            .eq('user_id', auth.user.id)
            .maybeSingle();
          const fileKey = typeof resumeRow?.file_key === 'string' ? resumeRow.file_key.trim() : '';
          const fileName = typeof resumeRow?.file_name === 'string' ? resumeRow.file_name.trim() : '';
          const isDocxSource = /\.docx$/i.test(fileName) || /\.docx$/i.test(fileKey);
          if (isDocxSource && fileKey && !fileKey.startsWith('local://')) {
            const rawBytes = await downloadResumeFile(fileKey);
            if (rawBytes.byteLength > 0 && rawBytes.byteLength <= MAX_INPLACE_DOCX_BYTES) {
              const replacements = buildInPlaceReplacements(
                body?.changeItems ?? record?.change_items,
                originalData,
                cleanData,
              );
              const patched = patchDocxInPlace(new Uint8Array(rawBytes), replacements);
              if (patched && (patched.appliedCount > 0 || patched.totalTargets === 0)) {
                return new NextResponse(new Uint8Array(patched.buffer), {
                  headers: { ...baseHeaders, 'X-Liorvix-Export-Mode': 'in-place' },
                });
              }
            }
          }
        } catch (patchErr) {
          console.warn('[ats-export] in-place DOCX patch failed, falling back to template:', patchErr);
        }
      }

      const buffer = await resumeToDocx(cleanData);
      return new NextResponse(new Uint8Array(buffer), {
        headers: { ...baseHeaders, 'X-Liorvix-Export-Mode': 'template' },
      });
    }

    if (format === 'pdf') {
      const pdfResult = resumeToPdf(cleanData);
      if (!pdfResult.ok) {
        return NextResponse.json(
          {
            code: 'PDF_CJK_FONT_UNAVAILABLE',
            fallback: 'print',
            error: pickLocale(locale, {
              en: 'Server PDF font unavailable for CJK text; please use print preview or DOCX export.',
              'zh-TW': '伺服器暫無中文字型，請使用瀏覽器列印預覽或 DOCX 匯出',
              'zh-CN': '服务器暂无中文字体，请使用打印预览或 DOCX 导出',
            }),
          },
          { status: 422 },
        );
      }
      return new NextResponse(new Uint8Array(pdfResult.buffer), {
        headers: { ...baseHeaders, 'X-Liorvix-Export-Mode': 'server-pdf' },
      });
    }

    if (format === 'md') {
      return new NextResponse(resumeToMarkdown(cleanData), { headers: baseHeaders });
    }
    return new NextResponse(resumeToPlainText(cleanData), { headers: baseHeaders });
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
