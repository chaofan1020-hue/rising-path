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

/**
 * 正文与要求都为空的岗位不进 sitemap（当前约 7.5 万条、占在招 14.6%）。
 * 这些页面只有一行「暂无解析正文，去官网看」，属薄内容；提交给搜索引擎
 * 只会拉低整站质量。页面本身仍可访问，feed 回填后下一轮 sitemap 自动收录。
 * 计数与分页必须用同一个过滤条件，否则片号会错位。
 */
const HAS_CONTENT = 'description.not.is.null,requirements.not.is.null';

interface SitemapRow {
  id: number;
  updated_at: string | null;
}

export async function activeJobCount(): Promise<number> {
  const client = getSupabaseClient();
  const { count, error } = await client
    .from(jobReadTable())
    .select('id', { count: 'exact', head: true })
    .eq('is_active', true)
    .or(HAS_CONTENT);
  if (error || typeof count !== 'number') throw new Error('count failed');
  return count;
}

async function fetchPage(client: ReturnType<typeof getSupabaseClient>, from: number, to: number): Promise<SitemapRow[]> {
  const { data, error } = await client
    .from(jobReadTable())
    .select('id,updated_at')
    .eq('is_active', true)
    .or(HAS_CONTENT)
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
