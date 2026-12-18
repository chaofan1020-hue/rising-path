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

async function readPdfGeometry(buffer: Uint8Array, warnings: string[]): Promise<PdfGeometry | null> {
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
    warnings.push(`原始 PDF 无法被现代解析器读取（${(error as Error).message.slice(0, 80)}），格式检查按已解析文本降级判定`);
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

function pageExpectation(careerStage?: string | null): { pass: number; warn: number; note: string } {
  if (careerStage === 'experienced') return { pass: 2, warn: 3, note: '社招常见 1–2 页' };
  return { pass: 1, warn: 2, note: '校招 / 实习建议 1 页' };
}

export async function analyzeFormat(input: FormatInput): Promise<FormatReport> {
  const warnings = input.warnings || [];
  const type = detectFileType(input.fileName, input.buffer);
  const checks: FormatCheck[] = [];
  const text = input.parsedText || '';
  const cjk = CJK.test(text);
  let pages: number | null = null;

  let pdf: PdfGeometry | null = null;
  let docx: DocxContent | null = null;
  if (input.buffer && type === 'pdf') {
    pdf = await readPdfGeometry(input.buffer, warnings);
    pages = pdf ? pdf.pages : null;
  } else if (input.buffer && type === 'docx') {
    docx = readDocxContent(input.buffer);
    if (!docx) warnings.push('原始 DOCX 无法被解析（可能是旧版 .doc），格式检查按已解析文本降级判定');
  } else if (!input.buffer) {
    warnings.push('原始简历文件不可读（存储中找不到或不是本人文件），格式检查按已解析文本降级判定');
  }

  // 1) Text extractability — the single check that decides whether an ATS sees anything at all.
  if (pdf) {
    const ratio = pdf.pages ? Math.round((pdf.pagesWithText / pdf.pages) * 100) : 0;
    const charsPerPage = pdf.pages ? Math.round(pdf.chars / pdf.pages) : 0;
    checks.push({
      key: 'text_extractable',
      label: '文字可提取率',
      status: statusOf(ratio >= 95 ? 'pass' : ratio >= 60 ? 'warn' : 'fail'),
      detail: `${ratio}%（${pdf.pages} 页 / ${pdf.chars.toLocaleString('en-US')} 字符，约 ${charsPerPage.toLocaleString('en-US')} 字符每页）`,
    });
  } else if (docx) {
    const length = docx.text.trim().length || text.trim().length;
    checks.push({
      key: 'text_extractable',
      label: '文字可提取率',
      status: statusOf(length > 600 ? 'pass' : length > 200 ? 'warn' : 'fail'),
      detail: `DOCX 可直接读取全文（${length.toLocaleString('en-US')} 字符，${docx.paragraphs.length} 个段落）`,
    });
  } else if (type === 'txt') {
    checks.push({
      key: 'text_extractable',
      label: '文字可提取率',
      status: statusOf(text.length > 300 ? 'pass' : 'warn'),
      detail: `纯文本简历，${text.length.toLocaleString('en-US')} 字符`,
    });
  } else {
    checks.push({
      key: 'text_extractable',
      label: '文字可提取率',
      status: 'warn',
      detail: '原始文件不可读，仅能按解析后的文本判定（建议重新上传 PDF / DOCX）',
    });
  }

  // 2) Layout — multi-column and table rows are the two structures parsers most often garble.
  if (pdf) {
    const bad: string[] = [];
    if (pdf.multiColumn) bad.push('检测到多栏排版');
    if (pdf.tableRows >= 4) bad.push(`检测到 ${pdf.tableRows} 行表格样式文本`);
    checks.push({
      key: 'layout_columns',
      label: '多栏 / 表格',
      status: statusOf(bad.length ? 'warn' : 'pass'),
      detail: bad.length ? `${bad.join('、')}，ATS 可能按行读取导致顺序错乱` : '单栏、无表格，读取顺序稳定',
    });
  } else if (docx) {
    checks.push({
      key: 'layout_columns',
      label: '多栏 / 表格',
      status: statusOf(docx.tables ? 'warn' : 'pass'),
      detail: docx.tables
        ? `含 ${docx.tables} 个表格，部分 ATS 会把单元格拆散`
        : docx.hasImages ? '无表格；含图片对象，部分 ATS 读不到图片里的文字' : '无表格结构',
    });
  } else {
    checks.push({
      key: 'layout_columns',
      label: '多栏 / 表格',
      status: 'warn',
      detail: '原始文件不可读，无法检查多栏与表格',
    });
  }

  // 3) Heading hierarchy — lets a parser split sections instead of guessing.
  const headings = input.headingCount;
  checks.push({
    key: 'heading_hierarchy',
    label: '段落层级',
    status: statusOf(headings >= 4 ? 'pass' : headings >= 2 ? 'warn' : 'fail'),
    detail: headings >= 2
      ? `识别到 ${headings} 个标准小节标题`
      : '没有识别到标准小节标题（如 EXPERIENCE / PROJECTS / SKILLS）',
  });

  // 4) Contact block — an ATS that cannot find email/phone drops the candidate record.
  const hasEmail = EMAIL.test(text);
  const hasPhone = PHONE.test(text);
  checks.push({
    key: 'contact_block',
    label: '联系方式',
    status: statusOf(hasEmail && hasPhone ? 'pass' : hasEmail || hasPhone ? 'warn' : 'fail'),
    detail: hasEmail && hasPhone
      ? '邮箱与电话都在正文文本层'
      : `缺少${hasEmail ? '' : '邮箱'}${!hasEmail && !hasPhone ? '和' : ''}${hasPhone ? '' : '电话'}`,
  });

  // 5) Length — one page is a convention, not a law, so this is the only check allowed to say "warn" by default.
  const expected = pageExpectation(input.careerStage);
  if (pages !== null) {
    checks.push({
      key: 'file_pages',
      label: '篇幅',
      status: statusOf(pages <= expected.pass ? 'pass' : pages <= expected.warn ? 'warn' : 'fail'),
      detail: `${pages} 页（${expected.note}）`,
    });
  } else {
    checks.push({
      key: 'file_pages',
      label: '篇幅',
      status: 'warn',
      detail: '页数未知（原始文件不可读）',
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
