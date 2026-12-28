export type InterviewSpeechLanguage = 'zh' | 'en';

function normalize(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

// Isolated vocal hesitation / interjection characters that bilingual ASR
// commonly emits when an English speaker pauses ("um", "uh", "mm", "ah", "oh").
const ISOLATED_CJK_FILLER_RE =
  /(?<![\u4e00-\u9fff])(?:嗯哼|嗯呐|呃嗯|啊哈|唔嗯|嗯+|呃+|额+|啊+|哦+|噢+|唔+|唉+|哎+|诶+|欸+|喔+|呀+|哇+|嘛+|呢+|吧+|呐+|哼+|呵+|嘶+|哟+|呦+)[，。、！？；：…]*(?![\u4e00-\u9fff])/gu;

const FULLWIDTH_TO_ASCII_PUNC: Record<string, string> = {
  '，': ', ',
  '、': ', ',
  '。': '. ',
  '？': '? ',
  '！': '! ',
  '；': '; ',
  '：': ': ',
};

/**
 * Cleans stray cross-language ASR artifacts (e.g., bilingual Seed-ASR decoding
 * an English hesitation sound "um/mm" as Chinese "嗯" or emitting full-width
 * Chinese punctuation mid-English sentence) while preserving genuine Chinese
 * utterances intact.
 */
export function sanitizeRecognizedTranscript(
  text: string,
  language: InterviewSpeechLanguage,
): string {
  const value = normalize(text);
  if (!value || language !== 'en') return value;
  if (!/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(value)) return value;

  const withoutFillers = value.replace(ISOLATED_CJK_FILLER_RE, ' ');
  const nonFillerCjkCount = withoutFillers.match(/[\u4e00-\u9fff]/g)?.length || 0;
  const latinWordCount = withoutFillers.match(/[A-Za-z][A-Za-z0-9+#'.-]*/g)?.length || 0;

  // Preserve deliberate Chinese sentences spoken during an English session.
  if (nonFillerCjkCount >= 3 && nonFillerCjkCount >= latinWordCount) {
    return value;
  }

  let cleaned = withoutFillers;
  if (nonFillerCjkCount === 0) {
    cleaned = cleaned.replace(/[，、。？！；：]/g, (ch) => FULLWIDTH_TO_ASCII_PUNC[ch] || ' ');
  }

  cleaned = cleaned
    .replace(/\s+([,.;:?!])/g, '$1')
    .replace(/([,.;:?!])(?=[A-Za-z0-9])/g, '$1 ')
    .replace(/([.?!])\s*,+/g, '$1')
    .replace(/,\s*([.?!])/g, '$1')
    .replace(/,\s*,+/g, ',')
    .replace(/\.{2,}/g, '.')
    .replace(/\s+/g, ' ')
    .replace(/^[,;:\s]+/, '')
    .trim();

  if (/^[,.;:?!\s]+$/.test(cleaned)) return '';
  return cleaned;
}

/**
 * Realtime ASR final events are segment results, not always disjoint chunks.
 * Merge them with a bounded suffix/prefix overlap to avoid repeated or garbled
 * text when the provider revises a VAD boundary.
 */
export function mergeRecognizedTranscript(existing: string, incoming: string): string {
  const previous = normalize(existing);
  const next = normalize(incoming);
  if (!previous) return next;
  if (!next || previous.includes(next)) return previous;
  if (next.includes(previous)) return next;

  const previousComparable = previous.toLocaleLowerCase();
  const nextComparable = next.toLocaleLowerCase();
  const limit = Math.min(previous.length, next.length, 120);
  for (let overlap = limit; overlap >= 3; overlap -= 1) {
    if (previousComparable.slice(-overlap) === nextComparable.slice(0, overlap)) {
      return `${previous}${next.slice(overlap)}`.trim();
    }
  }
  return `${previous} ${next}`.trim();
}

export function isTranscriptLanguageUnexpected(text: string, expected: InterviewSpeechLanguage): boolean {
  const value = normalize(text);
  const chinese = value.match(/[\u4e00-\u9fff]/g)?.length || 0;
  const latinWords = value.match(/[A-Za-z][A-Za-z0-9+#.-]*/g)?.length || 0;
  if (expected === 'en') return chinese >= 3 && chinese > latinWords * 2;
  return chinese === 0 && latinWords >= 4;
}
