// Minimal DOCX reader: zip container → `word/document.xml` → paragraphs and tables.
//
// Why not mammoth? It is still used by `src/lib/resume-parser.ts`, but in this repo mammoth
// 1.12 is paired with `@xmldom/xmldom@0.9` (pinned through a workspace override), and 0.9 made
// `DOMParser.parseFromString(source, mimeType)` require the mime type — mammoth calls it with
// one argument and throws, so every DOCX read fails. For the ATS engine we only need paragraph
// and table structure, which the OOXML body exposes directly; reading the zip ourselves keeps
// the engine dependency-free and immune to that mismatch.

import { inflateRawSync } from 'node:zlib';

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;

export interface DocxContent {
  paragraphs: string[];
  text: string;
  tables: number;
  /** True when the body contains drawing/picture anchors — an ATS cannot read those. */
  hasImages: boolean;
}

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
}

function findEndOfCentralDirectory(buffer: Buffer): number {
  const start = Math.max(0, buffer.length - 66_000);
  for (let offset = buffer.length - 22; offset >= start; offset -= 1) {
    if (buffer.readUInt32LE(offset) === EOCD_SIGNATURE) return offset;
  }
  return -1;
}

function readCentralDirectory(buffer: Buffer): ZipEntry[] | null {
  const eocd = findEndOfCentralDirectory(buffer);
  if (eocd < 0) return null;
  const total = buffer.readUInt16LE(eocd + 10);
  const size = buffer.readUInt32LE(eocd + 12);
  const offset = buffer.readUInt32LE(eocd + 16);
  if (!total || offset + size > buffer.length) return null;
  const entries: ZipEntry[] = [];
  let cursor = offset;
  for (let index = 0; index < total; index += 1) {
    if (cursor + 46 > buffer.length) break;
    if (buffer.readUInt32LE(cursor) !== CENTRAL_SIGNATURE) break;
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.toString('utf8', cursor + 46, cursor + 46 + nameLength);
    entries.push({ name, method, compressedSize, uncompressedSize, localOffset });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function extractEntry(buffer: Buffer, entry: ZipEntry): Buffer | null {
  const offset = entry.localOffset;
  if (offset + 30 > buffer.length) return null;
  if (buffer.readUInt32LE(offset) !== LOCAL_SIGNATURE) return null;
  const nameLength = buffer.readUInt16LE(offset + 26);
  const extraLength = buffer.readUInt16LE(offset + 28);
  const dataStart = offset + 30 + nameLength + extraLength;
  if (entry.uncompressedSize > MAX_DOCUMENT_BYTES) return null;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > buffer.length) return null;
  const raw = buffer.subarray(dataStart, dataEnd);
  if (entry.method === 0) return raw;
  if (entry.method !== 8) return null;
  try {
    return inflateRawSync(raw);
  } catch {
    return null;
  }
}

const ENTITIES: Record<string, string> = {
  '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'",
};

function decodeXml(value: string): string {
  return value
    .replace(/&(?:amp|lt|gt|quot|apos);/g, (match) => ENTITIES[match] ?? match)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)));
}

function paragraphText(xml: string): string {
  const parts: string[] = [];
  const pattern = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:br\s*\/>/g;
  let match = pattern.exec(xml);
  while (match) {
    if (match[0] === '<w:tab/>' || match[0] === '<w:tab />') parts.push('\t');
    else if (match[0].startsWith('<w:br')) parts.push(' ');
    else parts.push(decodeXml(match[1] || ''));
    match = pattern.exec(xml);
  }
  return parts.join('').replace(/[ \t]+/g, ' ').trim();
}

/** Read paragraphs, text and table count from a DOCX buffer. Returns null when it is not a DOCX. */
export function readDocxContent(buffer: Uint8Array): DocxContent | null {
  const source = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (source.length < 22) return null;
  const entries = readCentralDirectory(source);
  if (!entries) return null;
  const documentEntry = entries.find((entry) => entry.name === 'word/document.xml');
  if (!documentEntry) return null;
  const xml = extractEntry(source, documentEntry);
  if (!xml) return null;
  const body = xml.toString('utf8');

  const paragraphs: string[] = [];
  const paragraphPattern = /<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/g;
  let match = paragraphPattern.exec(body);
  while (match) {
    const value = paragraphText(match[1]);
    if (value) paragraphs.push(value);
    match = paragraphPattern.exec(body);
  }

  const tables = (body.match(/<w:tbl>/g) || []).length + (body.match(/<w:tbl\s[^>]*>/g) || []).length;
  const hasImages = /<w:drawing>|<w:pict>|<w:object>/.test(body);
  return {
    paragraphs,
    text: paragraphs.join('\n'),
    tables,
    hasImages,
  };
}
