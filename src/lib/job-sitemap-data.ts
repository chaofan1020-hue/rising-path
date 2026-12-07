import { getSupabaseClient } from '@/storage/database/supabase-client';
import { jobReadTable } from '@/lib/job-read-source';
import {
  SITEMAP_SHARD_SIZE,
  buildUrlsetXml,
  shardCount,
  type SitemapUrlEntry,
} from '@/lib/sitemap';

/**
 * sitemap 取数：PostgREST 单次最多 1000 行，所以一片 2.5 万条要翻 25 页。
 * 结果按片缓存在进程内存里（1 小时），避免爬虫每次来都打 525 次数据库。
 */
const CACHE_TTL_MS = 60 * 60 * 1000;
const PAGE_SIZE = 1000;
/** 25 页串行要 40 秒，4 页并发能压到十几秒，又不至于把连接池打满。 */
const PAGE_CONCURRENCY = 4;

const xmlCache = new Map<number, { expiresAt: number; xml: string }>();
const inflight = new Map<number, Promise<string>>();

interface SitemapRow {
  id: number;
  updated_at: string | null;
}

export async function activeJobCount(): Promise<number> {
  const client = getSupabaseClient();
  const { count, error } = await client
    .from(jobReadTable())
    .select('id', { count: 'exact', head: true })
    .eq('is_active', true);
  if (error || typeof count !== 'number') throw new Error('count failed');
  return count;
}

async function fetchPage(client: ReturnType<typeof getSupabaseClient>, from: number, to: number): Promise<SitemapRow[]> {
  const { data, error } = await client
    .from(jobReadTable())
    .select('id,updated_at')
    .eq('is_active', true)
    .order('id', { ascending: true })
    .range(from, to);
  if (error) throw new Error('shard query failed');
  return (data ?? []) as SitemapRow[];
}

async function fetchShardEntries(shard: number): Promise<SitemapUrlEntry[]> {
  const client = getSupabaseClient();
  const entries: SitemapUrlEntry[] = [];
  const start = shard * SITEMAP_SHARD_SIZE;

  for (let first = 0; first < SITEMAP_SHARD_SIZE; first += PAGE_SIZE * PAGE_CONCURRENCY) {
    const pages = Array.from({ length: PAGE_CONCURRENCY }, (_, index) => first + index * PAGE_SIZE)
      .filter((offset) => offset < SITEMAP_SHARD_SIZE);
    const results = await Promise.all(
      pages.map((offset) => fetchPage(client, start + offset, start + offset + PAGE_SIZE - 1)),
    );

    let sawShortPage = false;
    for (const rows of results) {
      for (const row of rows) {
        entries.push({ id: row.id, lastModified: row.updated_at });
      }
      if (rows.length < PAGE_SIZE) sawShortPage = true;
    }
    if (sawShortPage) break;
  }

  return entries;
}

/** 片号越界（含负数、非整数）返回 null，由路由转 404。 */
export async function loadJobSitemapShardXml(shard: number): Promise<string | null> {
  if (!Number.isInteger(shard) || shard < 0) return null;
  const total = await activeJobCount();
  if (shard >= shardCount(total)) return null;

  const cached = xmlCache.get(shard);
  if (cached && cached.expiresAt > Date.now()) return cached.xml;

  const running = inflight.get(shard);
  if (running) return running;

  const task = (async () => {
    const entries = await fetchShardEntries(shard);
    const xml = buildUrlsetXml(entries);
    xmlCache.set(shard, { expiresAt: Date.now() + CACHE_TTL_MS, xml });
    return xml;
  })().finally(() => {
    inflight.delete(shard);
  });

  inflight.set(shard, task);
  return task;
}
