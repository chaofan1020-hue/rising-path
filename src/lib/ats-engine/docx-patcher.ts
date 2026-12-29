// In-place OOXML (.docx) patcher.
//
// When the candidate originally uploaded a `.docx` file, patching `word/document.xml` directly
// inside the original ZIP archive preserves 100% of their original Word formatting — fonts,
// margins, tab stops, borders, numbering styles, headers/footers, colors, and section layout —
// while swapping ONLY the text of accepted rewrites inside matching paragraphs.
//
// Zero external ZIP/XML dependencies: uses `node:zlib` (`inflateRawSync`/`deflateRawSync`) +
// IEEE CRC32 so it is immune to the `mammoth`/`@xmldom` mismatch in this workspace.

import { deflateRawSync, inflateRawSync } from 'node:zlib';

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const MAX_XML_BYTES = 20 * 1024 * 1024;

export interface DocxTextReplacement {
  before: string;
  after: string;
}

export interface DocxPatchResult {
  buffer: Buffer;
  appliedCount: number;
  totalTargets: number;
}

interface RawZipEntry {
  name: string;
  nameBuf: Buffer;
  extraBuf: Buffer;
  commentBuf: Buffer;
  versionMadeBy: number;
  versionNeeded: number;
  flags: number;
  method: number;
  modTime: number;
  modDate: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  diskNumberStart: number;
  internalAttrs: number;
  externalAttrs: number;
  compressedData: Buffer;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function findEocd(buffer: Buffer): number {
  const start = Math.max(0, buffer.length - 66_000);
  for (let offset = buffer.length - 22; offset >= start; offset -= 1) {
    if (buffer.readUInt32LE(offset) === EOCD_SIGNATURE) return offset;
  }
  return -1;
}

function parseZipEntries(buffer: Buffer): RawZipEntry[] | null {
  const eocd = findEocd(buffer);
  if (eocd < 0) return null;
  const total = buffer.readUInt16LE(eocd + 10);
  const size = buffer.readUInt32LE(eocd + 12);
  const offset = buffer.readUInt32LE(eocd + 16);
  if (!total || offset + size > buffer.length) return null;

  const entries: RawZipEntry[] = [];
  let cursor = offset;
  for (let i = 0; i < total; i += 1) {
    if (cursor + 46 > buffer.length) return null;
    if (buffer.readUInt32LE(cursor) !== CENTRAL_SIGNATURE) return null;
    const versionMadeBy = buffer.readUInt16LE(cursor + 4);
    const versionNeeded = buffer.readUInt16LE(cursor + 6);
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const modTime = buffer.readUInt16LE(cursor + 12);
    const modDate = buffer.readUInt16LE(cursor + 14);
    const entryCrc = buffer.readUInt32LE(cursor + 16);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const diskNumberStart = buffer.readUInt16LE(cursor + 34);
    const internalAttrs = buffer.readUInt16LE(cursor + 36);
    const externalAttrs = buffer.readUInt32LE(cursor + 38);
    const localOffset = buffer.readUInt32LE(cursor + 42);

    const nameBuf = Buffer.from(buffer.subarray(cursor + 46, cursor + 46 + nameLen));
    const extraBuf = Buffer.from(buffer.subarray(cursor + 46 + nameLen, cursor + 46 + nameLen + extraLen));
    const commentBuf = Buffer.from(
      buffer.subarray(cursor + 46 + nameLen + extraLen, cursor + 46 + nameLen + extraLen + commentLen),
    );
    cursor += 46 + nameLen + extraLen + commentLen;

    if (localOffset + 30 > buffer.length) return null;
    if (buffer.readUInt32LE(localOffset) !== LOCAL_SIGNATURE) return null;
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buffer.length) return null;

    entries.push({
      name: nameBuf.toString('utf8'),
      nameBuf,
      extraBuf,
      commentBuf,
      versionMadeBy,
      versionNeeded,
      flags,
      method,
      modTime,
      modDate,
      crc32: entryCrc,
      compressedSize,
      uncompressedSize,
      diskNumberStart,
      internalAttrs,
      externalAttrs,
      compressedData: Buffer.from(buffer.subarray(dataStart, dataEnd)),
    });
  }
  return entries;
}

function writeZipArchive(entries: RawZipEntry[]): Buffer {
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    // Strip data-descriptor bit (bit 3) since we write exact CRC & sizes in the local header.
    const cleanFlags = entry.flags & ~0x0008;
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(LOCAL_SIGNATURE, 0);
    localHeader.writeUInt16LE(entry.versionNeeded || 20, 4);
    localHeader.writeUInt16LE(cleanFlags, 6);
    localHeader.writeUInt16LE(entry.method, 8);
    localHeader.writeUInt16LE(entry.modTime, 10);
    localHeader.writeUInt16LE(entry.modDate, 12);
    localHeader.writeUInt32LE(entry.crc32 >>> 0, 14);
    localHeader.writeUInt32LE(entry.compressedSize, 18);
    localHeader.writeUInt32LE(entry.uncompressedSize, 22);
    localHeader.writeUInt16LE(entry.nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(CENTRAL_SIGNATURE, 0);
    centralHeader.writeUInt16LE(entry.versionMadeBy || 20, 4);
    centralHeader.writeUInt16LE(entry.versionNeeded || 20, 6);
    centralHeader.writeUInt16LE(cleanFlags, 8);
    centralHeader.writeUInt16LE(entry.method, 10);
    centralHeader.writeUInt16LE(entry.modTime, 12);
    centralHeader.writeUInt16LE(entry.modDate, 14);
    centralHeader.writeUInt32LE(entry.crc32 >>> 0, 16);
    centralHeader.writeUInt32LE(entry.compressedSize, 20);
    centralHeader.writeUInt32LE(entry.uncompressedSize, 24);
    centralHeader.writeUInt16LE(entry.nameBuf.length, 28);
    centralHeader.writeUInt16LE(entry.extraBuf.length, 30);
    centralHeader.writeUInt16LE(entry.commentBuf.length, 32);
    centralHeader.writeUInt16LE(entry.diskNumberStart, 34);
    centralHeader.writeUInt16LE(entry.internalAttrs, 36);
    centralHeader.writeUInt32LE(entry.externalAttrs, 38);
    centralHeader.writeUInt32LE(offset, 42);

    localChunks.push(localHeader, entry.nameBuf, entry.compressedData);
    offset += localHeader.length + entry.nameBuf.length + entry.compressedData.length;

    centralChunks.push(centralHeader, entry.nameBuf, entry.extraBuf, entry.commentBuf);
  }

  const centralDirSize = centralChunks.reduce((sum, buf) => sum + buf.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIGNATURE, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, ...centralChunks, eocd]);
}

const ENTITIES: Record<string, string> = {
  '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'",
};

function decodeXml(value: string): string {
  return value
    .replace(/&(?:amp|lt|gt|quot|apos);/g, (m) => ENTITIES[m] ?? m)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)));
}

function encodeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function normMatch(value: string): string {
  return String(value || '')
    .replace(/^[\s•\-*·▪◦‣●]+/, '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

interface TextNodeSpan {
  openStart: number;
  openEnd: number;
  contentStart: number;
  contentEnd: number;
  closeEnd: number;
  decoded: string;
  charStart: number;
  charEnd: number;
}

function collectParagraphTextSpans(paragraphXml: string): { spans: TextNodeSpan[]; fullText: string } {
  const spans: TextNodeSpan[] = [];
  const re = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g;
  let fullText = '';
  let match = re.exec(paragraphXml);
  while (match) {
    const openMatch = match[0].match(/^<w:t(?:\s[^>]*)?>/);
    const openLen = openMatch ? openMatch[0].length : 5;
    const decoded = decodeXml(match[1] || '');
    const charStart = fullText.length;
    fullText += decoded;
    spans.push({
      openStart: match.index,
      openEnd: match.index + openLen,
      contentStart: match.index + openLen,
      contentEnd: match.index + match[0].length - 6, // '</w:t>'.length === 6
      closeEnd: match.index + match[0].length,
      decoded,
      charStart,
      charEnd: fullText.length,
    });
    match = re.exec(paragraphXml);
  }
  return { spans, fullText };
}

function rewriteSpanRange(
  paragraphXml: string,
  spans: TextNodeSpan[],
  startChar: number,
  endChar: number,
  replacement: string,
): string {
  const touched = spans.filter((s) => s.charEnd > startChar && s.charStart < endChar);
  if (!touched.length) return paragraphXml;

  // Rebuild paragraphXml from right to left so string offsets remain valid.
  let out = paragraphXml;
  for (let i = touched.length - 1; i >= 0; i -= 1) {
    const span = touched[i];
    const keepPrefix = startChar > span.charStart
      ? span.decoded.slice(0, startChar - span.charStart)
      : '';
    const keepSuffix = endChar < span.charEnd
      ? span.decoded.slice(endChar - span.charStart)
      : '';
    const newDecoded = i === 0
      ? `${keepPrefix}${replacement}${keepSuffix}`
      : `${keepPrefix}${keepSuffix}`;
    const replacementTag = newDecoded
      ? `<w:t xml:space="preserve">${encodeXml(newDecoded)}</w:t>`
      : '<w:t></w:t>';
    out = out.slice(0, span.openStart) + replacementTag + out.slice(span.closeEnd);
  }
  return out;
}

/**
 * Find leaf `<w:p>...</w:p>` elements (skipping outer containers that wrap nested paragraphs,
 * such as text boxes) so each text paragraph can be patched safely without corrupting XML.
 */
function findLeafParagraphRanges(xml: string): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  const tokenRe = /<w:p(?:\s[^>]*)?(?:\/>|>)|<\/w:p>/g;
  const stack: Array<{ start: number; hasChild: boolean }> = [];
  let match = tokenRe.exec(xml);
  while (match) {
    const tag = match[0];
    if (tag === '</w:p>') {
      const top = stack.pop();
      if (top && !top.hasChild) {
        ranges.push({ start: top.start, end: match.index + tag.length });
      }
    } else if (!tag.endsWith('/>')) {
      if (stack.length > 0) stack[stack.length - 1].hasChild = true;
      stack.push({ start: match.index, hasChild: false });
    }
    match = tokenRe.exec(xml);
  }
  return ranges;
}

function expandReplacements(replacements: ReadonlyArray<DocxTextReplacement>): DocxTextReplacement[] {
  const expanded: DocxTextReplacement[] = [];
  const seen = new Set<string>();
  const push = (before: string, after: string) => {
    const b = before.trim();
    const a = after.trim();
    if (!b || !a || normMatch(b) === normMatch(a)) return;
    const key = `${normMatch(b)} => ${normMatch(a)}`;
    if (seen.has(key)) return;
    seen.add(key);
    expanded.push({ before: b, after: a });
  };

  for (const item of replacements) {
    const bLines = String(item.before || '').split(/\r?\n/).map((l) => l.replace(/^[\s•\-*·▪◦‣●]+/, '').trim()).filter(Boolean);
    const aLines = String(item.after || '').split(/\r?\n/).map((l) => l.replace(/^[\s•\-*·▪◦‣●]+/, '').trim()).filter(Boolean);
    if (bLines.length > 1 && bLines.length === aLines.length) {
      for (let i = 0; i < bLines.length; i += 1) {
        push(bLines[i], aLines[i]);
      }
    } else {
      push(item.before, item.after);
    }
  }
  return expanded;
}

function tryPatchParagraph(
  paragraphXml: string,
  replacements: DocxTextReplacement[],
  usedIndices: Set<number>,
): { xml: string; applied: number } {
  const { spans, fullText } = collectParagraphTextSpans(paragraphXml);
  if (!spans.length || !fullText.trim()) return { xml: paragraphXml, applied: 0 };

  const paraNorm = normMatch(fullText);
  if (!paraNorm) return { xml: paragraphXml, applied: 0 };

  // 1. Exact full-paragraph match (ignoring leading bullet glyphs & whitespace differences).
  for (let i = 0; i < replacements.length; i += 1) {
    if (usedIndices.has(i)) continue;
    const target = replacements[i];
    const beforeNorm = normMatch(target.before);
    if (!beforeNorm) continue;
    if (paraNorm === beforeNorm) {
      const leadingGlyph = fullText.match(/^(\s*[•\-*·▪◦‣●]\s+)/);
      const leadingWs = fullText.match(/^(\s*)/)?.[1] || '';
      const cleanAfter = target.after.replace(/^[\s•\-*·▪◦‣●]+/, '').trim();
      const nextText = leadingGlyph ? `${leadingGlyph[1]}${cleanAfter}` : `${leadingWs}${cleanAfter}`;
      usedIndices.add(i);
      return {
        xml: rewriteSpanRange(paragraphXml, spans, 0, fullText.length, nextText),
        applied: 1,
      };
    }
  }

  // 2. Substring match inside a paragraph (e.g. a grouped skills line `Languages: Python, SQL`
  //    where the bold label `Languages: ` lives in its own run and stays untouched).
  for (let i = 0; i < replacements.length; i += 1) {
    if (usedIndices.has(i)) continue;
    const target = replacements[i];
    const cleanBefore = target.before.replace(/^[\s•\-*·▪◦‣●]+/, '').trim();
    if (cleanBefore.length < 10) continue;
    const idx = fullText.toLowerCase().indexOf(cleanBefore.toLowerCase());
    if (idx >= 0) {
      const cleanAfter = target.after.replace(/^[\s•\-*·▪◦‣●]+/, '').trim();
      usedIndices.add(i);
      return {
        xml: rewriteSpanRange(paragraphXml, spans, idx, idx + cleanBefore.length, cleanAfter),
        applied: 1,
      };
    }
  }

  return { xml: paragraphXml, applied: 0 };
}

/**
 * Patch an original `.docx` file in place by replacing matching paragraph text while preserving
 * all original Word styles, margins, fonts, tab stops, borders, and XML assets.
 *
 * Returns `null` if the input buffer is not a valid `.docx` archive.
 */
export function patchDocxInPlace(
  originalDocx: Uint8Array,
  replacements: ReadonlyArray<DocxTextReplacement>,
): DocxPatchResult | null {
  const source = Buffer.isBuffer(originalDocx) ? originalDocx : Buffer.from(originalDocx);
  if (source.length < 22) return null;
  const entries = parseZipEntries(source);
  if (!entries) return null;

  const docEntry = entries.find((e) => e.name === 'word/document.xml');
  if (!docEntry || docEntry.uncompressedSize > MAX_XML_BYTES) return null;

  let xmlBuffer: Buffer;
  try {
    xmlBuffer = docEntry.method === 0
      ? docEntry.compressedData
      : docEntry.method === 8
        ? inflateRawSync(docEntry.compressedData)
        : Buffer.alloc(0);
  } catch {
    return null;
  }
  if (!xmlBuffer.length) return null;

  const targets = expandReplacements(replacements);
  if (!targets.length) {
    return { buffer: Buffer.from(source), appliedCount: 0, totalTargets: 0 };
  }

  const xml = xmlBuffer.toString('utf8');
  const paraRanges = findLeafParagraphRanges(xml);
  const usedIndices = new Set<number>();
  let appliedCount = 0;

  // Rebuild XML in forward order using slice chunks for O(n) memory efficiency.
  const chunks: string[] = [];
  let cursor = 0;
  for (const range of paraRanges) {
    if (range.start < cursor) continue;
    const paraXml = xml.slice(range.start, range.end);
    const patched = tryPatchParagraph(paraXml, targets, usedIndices);
    if (patched.applied > 0) {
      chunks.push(xml.slice(cursor, range.start), patched.xml);
      cursor = range.end;
      appliedCount += patched.applied;
    }
  }
  if (appliedCount === 0) {
    return { buffer: Buffer.from(source), appliedCount: 0, totalTargets: targets.length };
  }
  chunks.push(xml.slice(cursor));
  const nextXmlBuf = Buffer.from(chunks.join(''), 'utf8');
  const nextCompressed = deflateRawSync(nextXmlBuf);

  docEntry.method = 8;
  docEntry.crc32 = crc32(nextXmlBuf);
  docEntry.uncompressedSize = nextXmlBuf.length;
  docEntry.compressedSize = nextCompressed.length;
  docEntry.compressedData = nextCompressed;

  return {
    buffer: writeZipArchive(entries),
    appliedCount,
    totalTargets: targets.length,
  };
}
