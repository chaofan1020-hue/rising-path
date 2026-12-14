// 直连测试库（Postgres）的最小封装。pg 是 CommonJS 包，这里用 createRequire 加载。
import { createRequire } from 'node:module';
import { ENV_MARKER_TABLE, ENV_MARKER_VALUE } from './paths.mjs';

const require = createRequire(import.meta.url);
const { Client } = require('pg');

/** 以指定角色连到测试库的连接串。密码是 base64url，仍做一次编码以防万一。 */
export function dbUrl(stackEnv, user) {
  const password = encodeURIComponent(stackEnv.POSTGRES_PASSWORD);
  const port = stackEnv.DB_PORT || '5432';
  return `postgresql://${user}:${password}@127.0.0.1:${port}/postgres`;
}

/** 打开一个连接执行 fn，无论成败都关闭。 */
export async function withDb(connectionString, fn) {
  const client = new Client({ connectionString, connectionTimeoutMillis: 10_000 });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** 轮询直到 predicate 返回真；超时抛错并带上每一步的最后一条错误。 */
export async function waitUntil(label, { timeoutMs, intervalMs, predicate }) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      if (await predicate()) return true;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  const reason = lastError ? `（最后一次错误：${lastError.message}）` : '';
  throw new Error(`等待「${label}」超时（${Math.round(timeoutMs / 1000)} 秒）${reason}`);
}

/** 读环境标记；表不存在或连不上时返回 null。 */
export async function readEnvMarker(connectionString) {
  try {
    return await withDb(connectionString, async (client) => {
      const result = await client.query(`select env from ${ENV_MARKER_TABLE} where id = true`);
      return result.rows[0]?.env ?? null;
    });
  } catch {
    return null;
  }
}

/** 只有标记正好等于 'test' 才算测试库。任何写库动作前都可以调它做一次确认。 */
export async function assertTestDatabase(connectionString) {
  const marker = await readEnvMarker(connectionString);
  if (marker !== ENV_MARKER_VALUE) {
    throw new Error('目标库没有 test 环境标记，拒绝写入。请先运行 node scripts/test-env/test-env.mjs up 完成引导。');
  }
}
