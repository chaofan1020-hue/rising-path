/**
 * Wikipedia 适配层：只对 Wikidata 命中的 enwiki sitelink 取一段简介。
 *
 * 用 REST summary 而不是 action=query：
 *   - 一次请求拿到 extract + 规范 URL，省调用；
 *   - 保留 2–3 句（900 字上限）百科导语，支撑详情页的公司展示卡。
 */

import type { FetchResult, WikipediaProfile } from './types';
import { textOrNull } from './normalize';
import { fetchJson, type HttpDeps, type RateLimiter } from './http';

export const WIKIPEDIA_USER_AGENT = 'LiorvixBot/1.0 (+https://liorvix.com; company profile)';

export interface WikipediaDeps extends HttpDeps {
  limiter: RateLimiter;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/**
 * summary JSON → 画像。disambiguation 页直接拒绝（"Apple may refer to…"）。
 * extract 里带口音标注/换行的一律折叠成单行，超长按句边界截到 900 字。
 */
export function mapSummary(raw: unknown): WikipediaProfile | null {
  const root = asRecord(raw);
  if (!root) return null;
  if (root.type === 'disambiguation') return null;
  const title = textOrNull(typeof root.title === 'string' ? root.title : null);
  if (!title) return null;

  const content = asRecord(root.content_urls);
  const desktop = asRecord(content?.desktop);
  const url = textOrNull(typeof desktop?.page === 'string' ? desktop.page : null);
  if (!url) return null;

  let extract = textOrNull(typeof root.extract === 'string' ? root.extract : null);
  if (extract) {
    // 去掉行内多余空白，保留 2–3 句（最多 900 字）并在句末自然断开
    extract = extract.replace(/\s+/g, ' ').trim();
    if (extract.length > 900) {
      const slice = extract.slice(0, 900);
      const cut = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('! '), slice.lastIndexOf('? '));
      extract = cut >= 120 ? slice.slice(0, cut + 1) : `${slice.trimEnd()}…`;
    }
  }
  if (!extract || extract.length < 20) return null;

  return { title, extract, url };
}

/** 只应传入 Wikidata 命中的 enwiki title。 */
export async function loadWikipediaProfile(title: string, deps: WikipediaDeps): Promise<FetchResult<WikipediaProfile>> {
  const clean = title.replace(/^File:/i, '').trim();
  if (!clean) return { data: null, error: null };
  const url = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(clean.replace(/ /g, '_'))}`;
  const res = await fetchJson<unknown>(url, deps);
  if (!res.ok) {
    // 404 是正常漏配（标题对不上），不算故障
    return { data: null, error: res.status === 404 ? null : `wikipedia summary: ${res.error}` };
  }
  return { data: mapSummary(res.data), error: null };
}
