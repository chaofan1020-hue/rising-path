/**
 * 网络层小工具：限速器 + 带退避的 JSON 请求。
 *
 * 所有官方源都有访问频率要求（Wikidata/Wikipedia 5 req/s，SEC 8 req/s），
 * 而批量补数是并发跑的，所以限速必须做成**全局**（同一个 limiter 实例在
 * 整个进程里共享），而不是每次请求新建。
 */

export interface RateLimiter {
  acquire(): Promise<void>;
}

/**
 * 串行令牌桶：把请求按 1000/maxPerSecond 毫秒的间隔排开。
 * 并发调用会各自预约一个未来时间点，不会同时打满。
 */
export function createRateLimiter(maxPerSecond: number): RateLimiter {
  const interval = 1000 / Math.max(1, maxPerSecond);
  let nextAt = 0;
  return {
    async acquire(): Promise<void> {
      const now = Date.now();
      const at = Math.max(now, nextAt);
      nextAt = at + interval;
      const wait = at - now;
      if (wait > 1) await new Promise((resolve) => setTimeout(resolve, wait));
    },
  };
}

export interface HttpDeps {
  fetchImpl: typeof fetch;
  userAgent: string;
  limiter?: RateLimiter;
  timeoutMs?: number;
  /** 失败后的额外重试次数（429/5xx/网络错误）。 */
  retries?: number;
  /** 重试退避基数，毫秒。 */
  backoffMs?: number;
}

export type JsonResult<T> =
  | { ok: true; data: T; url: string }
  | { ok: false; status: number | null; error: string };

const RETRYABLE = new Set([408, 425, 429, 500, 502, 503, 504]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error ?? 'unknown error');
}

/**
 * GET 一个 JSON 文档。永不抛异常，失败用 `{ ok: false }` 表达，
 * 让编排层可以"单源失败只影响该源"。
 */
export async function fetchJson<T>(url: string, deps: HttpDeps): Promise<JsonResult<T>> {
  const retries = deps.retries ?? 2;
  const backoff = deps.backoffMs ?? 500;
  const timeoutMs = deps.timeoutMs ?? 10_000;
  let lastStatus: number | null = null;
  let lastError = 'not attempted';

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (deps.limiter) await deps.limiter.acquire();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await deps.fetchImpl(url, {
        signal: controller.signal,
        redirect: 'follow',
        headers: {
          'user-agent': deps.userAgent,
          accept: 'application/json',
        },
      });
      lastStatus = res.status;
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        lastError = `HTTP ${res.status}${body ? `: ${body.slice(0, 160)}` : ''}`;
        if (RETRYABLE.has(res.status) && attempt < retries) {
          await sleep(backoff * 2 ** attempt);
          continue;
        }
        return { ok: false, status: res.status, error: lastError };
      }
      return { ok: true, data: (await res.json()) as T, url };
    } catch (error) {
      lastError = errorMessage(error);
      if (attempt < retries) {
        await sleep(backoff * 2 ** attempt);
        continue;
      }
      return { ok: false, status: lastStatus, error: lastError };
    } finally {
      clearTimeout(timer);
    }
  }

  return { ok: false, status: lastStatus, error: lastError };
}
