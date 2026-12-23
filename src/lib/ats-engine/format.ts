// Real format parsing for the ATS check.
//
// The point of this module is that "格式兼容性" is measured on the uploaded file, not guessed
// from prose: text items come from the actual PDF (`pdfjs-dist/legacy/build/pdf.mjs`, which
// runs reliably on Node 20+ without ES2025 `Iterator` globals and also reads files the old
// `pdf2json` build rejects), DOCX structure comes from `mammoth`. When the stored file cannot
// be read the report degrades honestly — the checks widen to `warn` and a warning says so,
// instead of pretending everything passed.

import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { pickLocale, type AppLocale } from '@/lib/request-locale';
import type { FormatCheck, FormatReport } from './types';
import { readDocxContent, type DocxContent } from './docx-reader';

export type ResumeFileType = 'pdf' | 'docx' | 'txt' | 'unknown';

export interface FormatInput {
  buffer: Uint8Array | null;
  fileName: string;
  parsedText: string;
  headingCount: number;
  /** Drives the length expectation: a 1-page rule is a junior/senior convention, not a universal one. */
  careerStage?: string | null;
  warnings?: string[];
  locale?: AppLocale;
}

interface PdfGeometry {
  pages: number;
  chars: number;
  pagesWithText: number;
  multiColumn: boolean;
  tableRows: number;
  lineCount: number;
}

const STATUS_VALUE: Record<FormatCheck['status'], number> = { pass: 100, warn: 60, fail: 0 };
const CHECK_WEIGHT: Record<string, number> = {
  text_extractable: 0.34,
  layout_columns: 0.26,
  heading_hierarchy: 0.16,
  contact_block: 0.12,
  file_pages: 0.12,
};

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const PHONE = /(?:\+?\d[\d\s().-]{7,}\d)/;
const CJK = /[\u3400-\u9fff]/;

export function detectFileType(fileName: string, buffer?: Uint8Array | null): ResumeFileType {
  const name = String(fileName || '').toLowerCase();
  if (name.endsWith('.pdf')) return 'pdf';
  if (name.endsWith('.docx')) return 'docx';
  if (name.endsWith('.doc')) return 'docx';
  if (name.endsWith('.txt') || name.endsWith('.md')) return 'txt';
  if (buffer && buffer.length >= 4) {
    if (buffer[0] === 0x25 && buffer[1] === 0x50 && buffer[2] === 0x44 && buffer[3] === 0x46) return 'pdf';
    if (buffer[0] === 0x50 && buffer[1] === 0x4b) return 'docx';
  }
  return 'unknown';
}

function bucketRows(items: Array<{ x: number; y: number; width: number }>): number {
  const rows = new Map<number, Array<{ x: number; width: number }>>();
  items.forEach((item) => {
    const key = Math.round(item.y / 3) * 3;
    const row = rows.get(key) || [];
    row.push({ x: item.x, width: item.width });
    rows.set(key, row);
  });
  let tableRows = 0;
  rows.forEach((row) => {
    if (row.length < 3) return;
    row.sort((left, right) => left.x - right.x);
    let wideGaps = 0;
    for (let index = 1; index < row.length; index += 1) {
      const gap = row[index].x - (row[index - 1].x + row[index - 1].width);
      if (gap > 24) wideGaps += 1;
    }
    if (wideGaps >= 2) tableRows += 1;
  });
  return tableRows;
}

function detectMultiColumn(items: Array<{ x: number; y: number; width: number }>): boolean {
  if (items.length < 20) return false;
  const estimatedWidth = items.reduce((max, item) => Math.max(max, item.x + item.width), 0);
  if (estimatedWidth < 200) return false;
  const buckets = new Map<number, number>();
  items.forEach((item) => {
    const key = Math.round(item.x / 4) * 4;
    buckets.set(key, (buckets.get(key) || 0) + 1);
  });
  const floor = Math.max(5, Math.round(items.length * 0.08));
  const stacks = [...buckets.entries()]
    .filter(([, count]) => count >= floor)
    .map(([x]) => x)
    .sort((left, right) => left - right);
  for (let index = 1; index < stacks.length; index += 1) {
    if (stacks[index] - stacks[index - 1] > estimatedWidth * 0.35) return true;
  }
  return false;
}

interface PdfJsAssets {
  cMapUrl?: string;
  cMapPacked?: boolean;
  standardFontDataUrl?: string;
  workerSrc?: string;
}

type PdfJsLegacyModule = typeof import('pdfjs-dist/legacy/build/pdf.mjs');

let pdfJsPromise: Promise<{ pdfjs: PdfJsLegacyModule; assets: PdfJsAssets }> | null = null;

function ensureNodeBuiltinModule(): void {
  const proc = process as NodeJS.Process & { getBuiltinModule?: (id: string) => unknown };
  if (typeof proc.getBuiltinModule === 'function') return;
  const req = createRequire(import.meta.url);
  proc.getBuiltinModule = (id: string) => {
    try {
      return req(id.startsWith('node:') ? id : `node:${id}`);
    } catch {
      return undefined;
    }
  };
}

function resolvePdfJsAssets(): PdfJsAssets {
  try {
    const req = createRequire(import.meta.url);
    const pkgPath = req.resolve('pdfjs-dist/package.json');
    const pkgDir = dirname(pkgPath);
    return {
      cMapUrl: `${join(pkgDir, 'cmaps')}${sep}`,
      cMapPacked: true,
      standardFontDataUrl: `${join(pkgDir, 'standard_fonts')}${sep}`,
      workerSrc: pathToFileURL(join(pkgDir, 'legacy', 'build', 'pdf.worker.mjs')).href,
    };
  } catch {
    return {};
  }
}

function loadPdfJsLegacy(): Promise<{ pdfjs: PdfJsLegacyModule; assets: PdfJsAssets }> {
  if (!pdfJsPromise) {
    pdfJsPromise = (async () => {
      ensureNodeBuiltinModule();
      const assets = resolvePdfJsAssets();
      const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
      if (assets.workerSrc && pdfjs.GlobalWorkerOptions) {
        pdfjs.GlobalWorkerOptions.workerSrc = assets.workerSrc;
      }
      return { pdfjs, assets };
    })().catch((error) => {
      pdfJsPromise = null;
      throw error;
    });
  }
  return pdfJsPromise;
}

async function readPdfGeometry(
  buffer: Uint8Array,
  warnings: string[],
  locale: AppLocale,
): Promise<PdfGeometry | null> {
  let loadingTask: ReturnType<PdfJsLegacyModule['getDocument']> | null = null;
  try {
    const { pdfjs, assets } = await loadPdfJsLegacy();
    // Copy the bytes so PDF.js cannot detach the caller's Uint8Array (sizeBytes is read later).
    const dataCopy = new Uint8Array(buffer.byteLength);
    dataCopy.set(buffer);
    loadingTask = pdfjs.getDocument({
      data: dataCopy,
      useSystemFonts: false,
      isEvalSupported: false,
      disableFontFace: true,
      verbosity: 0,
      ...(assets.cMapUrl ? { cMapUrl: assets.cMapUrl, cMapPacked: true } : {}),
      ...(assets.standardFontDataUrl ? { standardFontDataUrl: assets.standardFontDataUrl } : {}),
    });
    const pdf = await loadingTask.promise;
    const totalPages = pdf.numPages;
    let chars = 0;
    let pagesWithText = 0;
    let multiColumn = false;
    let tableRows = 0;
    let lineCount = 0;

    for (let pageNumber = 1; pageNumber <= totalPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      try {
        const content = await page.getTextContent();
        let pageChars = 0;
        const geometry: Array<{ x: number; y: number; width: number }> = [];
        for (const rawItem of content.items) {
          if (!rawItem || typeof rawItem !== 'object' || !('str' in rawItem) || typeof rawItem.str !== 'string') {
            continue;
          }
          pageChars += rawItem.str.length;
          if (!rawItem.str.trim()) continue;
          const transform = Array.isArray(rawItem.transform) ? rawItem.transform : [];
          geometry.push({
            x: Number(transform[4]) || 0,
            y: Number(transform[5]) || 0,
            width: Number(rawItem.width) || 0,
          });
        }
        chars += pageChars;
        if (pageChars > 20) pagesWithText += 1;
        if (detectMultiColumn(geometry)) multiColumn = true;
        tableRows += bucketRows(geometry);
        lineCount += new Set(geometry.map((item) => Math.round(item.y / 3))).size;
      } finally {
        page.cleanup();
      }
    }

    return { pages: totalPages, chars, pagesWithText, multiColumn, tableRows, lineCount };
  } catch (error) {
    const errSlice = (error as Error).message.slice(0, 80);
    warnings.push(pickLocale(locale, {
      en: `Original PDF could not be read by the parser (${errSlice}); format checks degraded to extracted text`,
      'zh-TW': `原始 PDF 無法被現代解析器讀取（${errSlice}），格式檢查按已解析文字降級判定`,
      'zh-CN': `原始 PDF 无法被现代解析器读取（${errSlice}），格式检查按已解析文本降级判定`,
    }));
    return null;
  } finally {
    if (loadingTask) {
      try {
        await loadingTask.destroy();
      } catch {
        // Ignore cleanup errors after a failed parse.
      }
    }
  }
}

function statusOf(condition: 'pass' | 'warn' | 'fail'): FormatCheck['status'] {
  return condition;
}

function pageExpectation(
  careerStage: string | null | undefined,
  locale: AppLocale,
): { pass: number; warn: number; note: string } {
  if (careerStage === 'experienced') {
    return {
      pass: 2,
      warn: 3,
      note: pickLocale(locale, {
        en: '1–2 pages is typical for experienced roles',
        'zh-TW': '社招常見 1–2 頁',
        'zh-CN': '社招常见 1–2 页',
      }),
    };
  }
  return {
    pass: 1,
    warn: 2,
    note: pickLocale(locale, {
      en: '1 page recommended for internships & new grads',
      'zh-TW': '校招 / 實習建議 1 頁',
      'zh-CN': '校招 / 实习建议 1 页',
    }),
  };
}

export async function analyzeFormat(input: FormatInput): Promise<FormatReport> {
  const locale: AppLocale = input.locale ?? 'en';
  const warnings = input.warnings || [];
  const type = detectFileType(input.fileName, input.buffer);
  const checks: FormatCheck[] = [];
  const text = input.parsedText || '';
  const cjk = CJK.test(text);
  let pages: number | null = null;

  let pdf: PdfGeometry | null = null;
  let docx: DocxContent | null = null;
  if (input.buffer && type === 'pdf') {
    pdf = await readPdfGeometry(input.buffer, warnings, locale);
    pages = pdf ? pdf.pages : null;
  } else if (input.buffer && type === 'docx') {
    docx = readDocxContent(input.buffer);
    if (!docx) {
      warnings.push(pickLocale(locale, {
        en: 'Original DOCX could not be parsed (possibly a legacy .doc file); format checks degraded to extracted text',
        'zh-TW': '原始 DOCX 無法被解析（可能是舊版 .doc），格式檢查按已解析文字降級判定',
        'zh-CN': '原始 DOCX 无法被解析（可能是旧版 .doc），格式检查按已解析文本降级判定',
      }));
    }
  } else if (!input.buffer) {
    warnings.push(pickLocale(locale, {
      en: 'Original resume file is unavailable; format checks degraded to extracted text',
      'zh-TW': '原始履歷檔案不可讀（儲存空間中找不到或非本人檔案），格式檢查按已解析文字降級判定',
      'zh-CN': '原始简历文件不可读（存储中找不到或不是本人文件），格式检查按已解析文本降级判定',
    }));
  }

  const labelExtractable = pickLocale(locale, {
    en: 'Text extractability',
    'zh-TW': '文字可提取率',
    'zh-CN': '文字可提取率',
  });
  const labelLayout = pickLocale(locale, {
    en: 'Columns & tables',
    'zh-TW': '多欄 / 表格',
    'zh-CN': '多栏 / 表格',
  });
  const labelHeadings = pickLocale(locale, {
    en: 'Section headings',
    'zh-TW': '段落層級',
    'zh-CN': '段落层级',
  });
  const labelContact = pickLocale(locale, {
    en: 'Contact details',
    'zh-TW': '聯絡方式',
    'zh-CN': '联系方式',
  });
  const labelPages = pickLocale(locale, {
    en: 'Page length',
    'zh-TW': '篇幅',
    'zh-CN': '篇幅',
  });

  // 1) Text extractability — the single check that decides whether an ATS sees anything at all.
  if (pdf) {
    const ratio = pdf.pages ? Math.round((pdf.pagesWithText / pdf.pages) * 100) : 0;
    const charsPerPage = pdf.pages ? Math.round(pdf.chars / pdf.pages) : 0;
    const charsText = pdf.chars.toLocaleString('en-US');
    const cppText = charsPerPage.toLocaleString('en-US');
    checks.push({
      key: 'text_extractable',
      label: labelExtractable,
      status: statusOf(ratio >= 95 ? 'pass' : ratio >= 60 ? 'warn' : 'fail'),
      detail: pickLocale(locale, {
        en: `${ratio}% (${pdf.pages} ${pdf.pages === 1 ? 'page' : 'pages'} / ${charsText} chars, ~${cppText} chars/page)`,
        'zh-TW': `${ratio}%（${pdf.pages} 頁 / ${charsText} 字元，約 ${cppText} 字元每頁）`,
        'zh-CN': `${ratio}%（${pdf.pages} 页 / ${charsText} 字符，约 ${cppText} 字符每页）`,
      }),
    });
  } else if (docx) {
    const length = docx.text.trim().length || text.trim().length;
    const lenText = length.toLocaleString('en-US');
    checks.push({
      key: 'text_extractable',
      label: labelExtractable,
      status: statusOf(length > 600 ? 'pass' : length > 200 ? 'warn' : 'fail'),
      detail: pickLocale(locale, {
        en: `Full DOCX text readable (${lenText} chars, ${docx.paragraphs.length} paragraphs)`,
        'zh-TW': `DOCX 可直接讀取全文（${lenText} 字元，${docx.paragraphs.length} 個段落）`,
        'zh-CN': `DOCX 可直接读取全文（${lenText} 字符，${docx.paragraphs.length} 个段落）`,
      }),
    });
  } else if (type === 'txt') {
    const lenText = text.length.toLocaleString('en-US');
    checks.push({
      key: 'text_extractable',
      label: labelExtractable,
      status: statusOf(text.length > 300 ? 'pass' : 'warn'),
      detail: pickLocale(locale, {
        en: `Plain-text resume, ${lenText} chars`,
        'zh-TW': `純文字履歷，${lenText} 字元`,
        'zh-CN': `纯文本简历，${lenText} 字符`,
      }),
    });
  } else {
    checks.push({
      key: 'text_extractable',
      label: labelExtractable,
      status: 'warn',
      detail: pickLocale(locale, {
        en: 'Original file unreadable; evaluated from extracted text only (re-uploading a PDF or DOCX is recommended)',
        'zh-TW': '原始檔案不可讀，僅能按解析後的文字判定（建議重新上傳 PDF / DOCX）',
        'zh-CN': '原始文件不可读，仅能按解析后的文本判定（建议重新上传 PDF / DOCX）',
      }),
    });
  }

  // 2) Layout — multi-column and table rows are the two structures parsers most often garble.
  if (pdf) {
    const bad: string[] = [];
    if (pdf.multiColumn) {
      bad.push(pickLocale(locale, {
        en: 'multi-column layout detected',
        'zh-TW': '偵測到多欄排版',
        'zh-CN': '检测到多栏排版',
      }));
    }
    if (pdf.tableRows >= 4) {
      bad.push(pickLocale(locale, {
        en: `${pdf.tableRows} table-like rows detected`,
        'zh-TW': `偵測到 ${pdf.tableRows} 行表格樣式文字`,
        'zh-CN': `检测到 ${pdf.tableRows} 行表格样式文本`,
      }));
    }
    checks.push({
      key: 'layout_columns',
      label: labelLayout,
      status: statusOf(bad.length ? 'warn' : 'pass'),
      detail: bad.length
        ? pickLocale(locale, {
          en: `${bad.join(', ')}; ATS parsers may read rows out of order`,
          'zh-TW': `${bad.join('、')}，ATS 可能按行讀取導致順序錯亂`,
          'zh-CN': `${bad.join('、')}，ATS 可能按行读取导致顺序错乱`,
        })
        : pickLocale(locale, {
          en: 'Single column, no tables — reading order is stable',
          'zh-TW': '單欄、無表格，讀取順序穩定',
          'zh-CN': '单栏、无表格，读取顺序稳定',
        }),
    });
  } else if (docx) {
    checks.push({
      key: 'layout_columns',
      label: labelLayout,
      status: statusOf(docx.tables ? 'warn' : 'pass'),
      detail: docx.tables
        ? pickLocale(locale, {
          en: `Contains ${docx.tables} ${docx.tables === 1 ? 'table' : 'tables'}; some ATS systems scramble table cells`,
          'zh-TW': `含 ${docx.tables} 個表格，部分 ATS 會把儲存格拆散`,
          'zh-CN': `含 ${docx.tables} 个表格，部分 ATS 会把单元格拆散`,
        })
        : docx.hasImages
          ? pickLocale(locale, {
            en: 'No tables; contains image objects whose text some ATS parsers cannot read',
            'zh-TW': '無表格；含圖片物件，部分 ATS 讀不到圖片裡的文字',
            'zh-CN': '无表格；含图片对象，部分 ATS 读不到图片里的文字',
          })
          : pickLocale(locale, {
            en: 'No table layout',
            'zh-TW': '無表格結構',
            'zh-CN': '无表格结构',
          }),
    });
  } else {
    checks.push({
      key: 'layout_columns',
      label: labelLayout,
      status: 'warn',
      detail: pickLocale(locale, {
        en: 'Original file unreadable; unable to inspect columns and tables',
        'zh-TW': '原始檔案不可讀，無法檢查多欄與表格',
        'zh-CN': '原始文件不可读，无法检查多栏与表格',
      }),
    });
  }

  // 3) Heading hierarchy — lets a parser split sections instead of guessing.
  const headings = input.headingCount;
  checks.push({
    key: 'heading_hierarchy',
    label: labelHeadings,
    status: statusOf(headings >= 4 ? 'pass' : headings >= 2 ? 'warn' : 'fail'),
    detail: headings >= 2
      ? pickLocale(locale, {
        en: `Detected ${headings} standard section headings`,
        'zh-TW': `識別到 ${headings} 個標準小節標題`,
        'zh-CN': `识别到 ${headings} 个标准小节标题`,
      })
      : pickLocale(locale, {
        en: 'No standard section headings detected (e.g. EXPERIENCE / PROJECTS / SKILLS)',
        'zh-TW': '沒有識別到標準小節標題（如 EXPERIENCE / PROJECTS / SKILLS）',
        'zh-CN': '没有识别到标准小节标题（如 EXPERIENCE / PROJECTS / SKILLS）',
      }),
  });

  // 4) Contact block — an ATS that cannot find email/phone drops the candidate record.
  const hasEmail = EMAIL.test(text);
  const hasPhone = PHONE.test(text);
  checks.push({
    key: 'contact_block',
    label: labelContact,
    status: statusOf(hasEmail && hasPhone ? 'pass' : hasEmail || hasPhone ? 'warn' : 'fail'),
    detail: hasEmail && hasPhone
      ? pickLocale(locale, {
        en: 'Both email and phone are present in the text layer',
        'zh-TW': '信箱與電話都在正文文字層',
        'zh-CN': '邮箱与电话都在正文文本层',
      })
      : pickLocale(locale, {
        en: `Missing ${[!hasEmail ? 'email' : '', !hasPhone ? 'phone number' : ''].filter(Boolean).join(' and ')}`,
        'zh-TW': `缺少${hasEmail ? '' : '信箱'}${!hasEmail && !hasPhone ? '和' : ''}${hasPhone ? '' : '電話'}`,
        'zh-CN': `缺少${hasEmail ? '' : '邮箱'}${!hasEmail && !hasPhone ? '和' : ''}${hasPhone ? '' : '电话'}`,
      }),
  });

  // 5) Length — one page is a convention, not a law, so this is the only check allowed to say "warn" by default.
  const expected = pageExpectation(input.careerStage, locale);
  if (pages !== null) {
    checks.push({
      key: 'file_pages',
      label: labelPages,
      status: statusOf(pages <= expected.pass ? 'pass' : pages <= expected.warn ? 'warn' : 'fail'),
      detail: pickLocale(locale, {
        en: `${pages} ${pages === 1 ? 'page' : 'pages'} (${expected.note})`,
        'zh-TW': `${pages} 頁（${expected.note}）`,
        'zh-CN': `${pages} 页（${expected.note}）`,
      }),
    });
  } else {
    checks.push({
      key: 'file_pages',
      label: labelPages,
      status: 'warn',
      detail: pickLocale(locale, {
        en: 'Page count unknown (original file unreadable)',
        'zh-TW': '頁數未知（原始檔案不可讀）',
        'zh-CN': '页数未知（原始文件不可读）',
      }),
    });
  }

  const possible = checks.reduce((sum, check) => sum + (CHECK_WEIGHT[check.key] ?? 0), 0);
  const earned = checks.reduce(
    (sum, check) => sum + (CHECK_WEIGHT[check.key] ?? 0) * STATUS_VALUE[check.status],
    0,
  );
  const score = possible ? Math.round(earned / possible) : 0;

  return {
    score,
    checks,
    file: input.fileName
      ? {
        name: input.fileName,
        type,
        sizeBytes: input.buffer ? input.buffer.byteLength : 0,
        pages,
      }
      : null,
  };
}

export function formatPasses(report: FormatReport): boolean {
  return report.checks.every((check) => check.status !== 'fail');
}

export { CJK as hasCjk };
