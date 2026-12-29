// Line-preserving geometric PDF text extraction via `pdfjs-dist/legacy`.
//
// Unlike `pdf2json` (which joins every fragment on a page with spaces and flattens all line
// breaks), grouping text runs by their Y baseline restores real visual lines, section headings,
// bullet boundaries, and skill categories from uploaded PDF resumes.

import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

interface PdfJsAssets {
  cMapUrl?: string;
  cMapPacked?: boolean;
  standardFontDataUrl?: string;
  workerSrc?: string;
}

type PdfJsLegacyModule = typeof import('pdfjs-dist/legacy/build/pdf.mjs');

let pdfJsPromise: Promise<{ pdfjs: PdfJsLegacyModule; assets: PdfJsAssets }> | null = null;

function makeNodeRequire() {
  return createRequire(join(process.cwd(), 'package.json'));
}

function ensureNodeBuiltinModule(): void {
  const proc = process as NodeJS.Process & { getBuiltinModule?: (id: string) => unknown };
  if (typeof proc.getBuiltinModule === 'function') return;
  const req = makeNodeRequire();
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
    const req = makeNodeRequire();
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

export function loadPdfJsLegacyShared(): Promise<{ pdfjs: PdfJsLegacyModule; assets: PdfJsAssets }> {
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

interface PositionedRun {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

function joinLineRuns(runs: PositionedRun[]): string {
  runs.sort((a, b) => a.x - b.x);
  let out = '';
  let prevEnd: number | null = null;
  for (const run of runs) {
    const piece = run.str;
    if (!piece) continue;
    if (prevEnd !== null) {
      const gap = run.x - prevEnd;
      const needsSpace = gap > Math.max(1.5, run.height * 0.16)
        && !out.endsWith(' ')
        && !piece.startsWith(' ')
        && !/^[,.;:!?)\]}]/.test(piece)
        && !/[(\[{]$/.test(out);
      if (needsSpace) out += ' ';
    }
    out += piece;
    prevEnd = run.x + Math.max(run.width, 0);
  }
  return out.replace(/[ \t\u00a0]+/g, ' ').trim();
}

function clusterLines(runs: PositionedRun[]): string[] {
  if (!runs.length) return [];
  // PDF coordinates have Y increasing upward, so top of page has largest Y.
  const sorted = [...runs].sort((a, b) => b.y - a.y || a.x - b.x);
  const clusters: Array<{ y: number; tol: number; runs: PositionedRun[] }> = [];

  for (const run of sorted) {
    const tol = Math.max(2.5, Math.min(6, run.height * 0.45 || 3.5));
    let placed = false;
    for (let i = clusters.length - 1; i >= Math.max(0, clusters.length - 6); i -= 1) {
      if (Math.abs(clusters[i].y - run.y) <= Math.max(clusters[i].tol, tol)) {
        clusters[i].runs.push(run);
        placed = true;
        break;
      }
    }
    if (!placed) {
      clusters.push({ y: run.y, tol, runs: [run] });
    }
  }

  clusters.sort((a, b) => b.y - a.y);
  return clusters.map((c) => joinLineRuns(c.runs)).filter(Boolean);
}

/**
 * Extract visually accurate line-by-line text from a PDF buffer.
 * Returns null if the PDF cannot be parsed by `pdfjs-dist`.
 */
export async function extractPdfVisualText(
  buffer: Uint8Array,
): Promise<{ text: string; pages: number } | null> {
  let loadingTask: ReturnType<PdfJsLegacyModule['getDocument']> | null = null;
  try {
    const { pdfjs, assets } = await loadPdfJsLegacyShared();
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
    const pageTexts: string[] = [];

    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum += 1) {
      const page = await pdf.getPage(pageNum);
      try {
        const content = await page.getTextContent();
        const runs: PositionedRun[] = [];
        for (const rawItem of content.items) {
          if (!rawItem || typeof rawItem !== 'object' || !('str' in rawItem) || typeof rawItem.str !== 'string') {
            continue;
          }
          if (!rawItem.str.trim()) continue;
          const tr = Array.isArray(rawItem.transform) ? rawItem.transform : [];
          runs.push({
            str: rawItem.str,
            x: Number(tr[4]) || 0,
            y: Number(tr[5]) || 0,
            width: Number(rawItem.width) || 0,
            height: Math.abs(Number(rawItem.height) || Number(tr[3]) || Number(tr[0]) || 10),
          });
        }
        const lines = clusterLines(runs);
        if (lines.length) pageTexts.push(lines.join('\n'));
      } finally {
        page.cleanup();
      }
    }

    return {
      text: pageTexts.join('\n\n').trim(),
      pages: pdf.numPages || 1,
    };
  } catch {
    return null;
  } finally {
    if (loadingTask) {
      try {
        await loadingTask.destroy();
      } catch {
        // Ignore cleanup errors
      }
    }
  }
}
