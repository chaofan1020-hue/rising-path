import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import dotenv from 'dotenv';
import { Client } from 'pg';

dotenv.config({ path: process.env.DOTENV_CONFIG_PATH || '.env.local', quiet: true });

const MIGRATION_TABLE = 'public.liorvix_migration_history';
const MIGRATION_PATTERN = /^(\d{4})_(.+)\.sql$/u;

type Options = {
  from: number;
  to: number | null;
  only: string | null;
  check: boolean;
  dryRun: boolean;
  baseline: boolean;
  // 会话级 GUC：有些迁移用 current_setting('liorvix.xxx') 做人工确认闸门
  // （例如 0164 的 C6 归档需要 liorvix.c6_confirm=yes）。--set=name=value 显式打开。
  settings: Record<string, string>;
};

function getQueryTimeoutMs(): number {
  const rawValue = process.env.DB_MIGRATION_QUERY_TIMEOUT_MS?.trim();
  if (!rawValue) return 120_000;
  const timeoutMs = Number(rawValue);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 5_000 || timeoutMs > 900_000) {
    throw new Error('DB_MIGRATION_QUERY_TIMEOUT_MS 必须是 5000 到 900000 之间的整数（毫秒）');
  }
  return timeoutMs;
}

function parseOptions(): Options {
  const args = process.argv.slice(2);
  const value = (name: string) => args.find((arg) => arg.startsWith(`${name}=`))?.split('=', 2)[1];
  const from = Number(value('--from') || '0');
  const toValue = value('--to');
  const to = toValue ? Number(toValue) : null;
  const only = value('--only') || null;
  const settings: Record<string, string> = {};
  for (const arg of args) {
    const setting = /^--set=([A-Za-z_][A-Za-z0-9_.]*)=([\s\S]*)$/u.exec(arg);
    if (setting) settings[setting[1]] = setting[2];
  }
  if (!Number.isInteger(from) || from < 0 || (to !== null && (!Number.isInteger(to) || to < from))) {
    throw new Error('迁移范围无效，请使用 --from=0017 [--to=0034]');
  }
  if (only && !MIGRATION_PATTERN.test(only)) {
    throw new Error('--only 必须是完整迁移文件名，例如 0082_job_standard_fields.sql');
  }
  return {
    from,
    to,
    only,
    check: args.includes('--check'),
    dryRun: args.includes('--dry-run'),
    baseline: args.includes('--baseline'),
    settings,
  };
}

function migrationNumber(file: string): number {
  const match = MIGRATION_PATTERN.exec(file);
  if (!match) throw new Error(`无效迁移文件名：${file}`);
  return Number(match[1]);
}

async function getMigrationFiles(options: Options): Promise<string[]> {
  const directory = path.join(process.cwd(), 'supabase', 'migrations');
  const allFiles = (await fs.readdir(directory))
    .filter((file) => MIGRATION_PATTERN.test(file))
    .sort((a, b) => a.localeCompare(b));
  const files = (options.only ? allFiles.filter((file) => file === options.only) : allFiles)
    .filter((file) => migrationNumber(file) >= options.from)
    .filter((file) => options.to === null || migrationNumber(file) <= options.to)
    .sort((a, b) => a.localeCompare(b));
  if (files.length === 0) throw new Error('没有匹配的迁移文件');
  return files;
}

async function verifyAdminSchema(client: Client): Promise<void> {
  const requiredTables = ['ai_usage_events', 'ai_model_prices', 'admin_audit_logs', 'admin_roles'];
  const requiredFunctions = [
    'get_admin_analytics',
    'get_ai_usage_student_summary_v4',
    'get_admin_prefill_quality',
    'get_admin_service_health',
    'get_admin_student_directory',
  ];
  const tableResult = await client.query<{ object_name: string; present: boolean }>(
    `select object_name, to_regclass('public.' || object_name) is not null as present
     from unnest($1::text[]) as object_name`,
    [requiredTables],
  );
  const functionResult = await client.query<{ routine_name: string }>(
    `select routine_name from information_schema.routines
     where routine_schema = 'public' and routine_name = any($1::text[])`,
    [requiredFunctions],
  );
  const missingTables = tableResult.rows.filter((row) => !row.present).map((row) => row.object_name);
  const presentFunctions = new Set(functionResult.rows.map((row) => row.routine_name));
  const missingFunctions = requiredFunctions.filter((name) => !presentFunctions.has(name));
  if (missingTables.length || missingFunctions.length) {
    throw new Error(`结构验证失败：缺少表 ${missingTables.join('、') || '无'}；缺少函数 ${missingFunctions.join('、') || '无'}`);
  }
  console.log('结构验证通过：关键表和函数均已存在。');
}

function redactConnection(value: string): string {
  try {
    const url = new URL(value);
    return `${url.protocol}//${url.hostname}${url.port ? `:${url.port}` : ''}${url.pathname}`;
  } catch {
    return '<invalid connection string>';
  }
}

/**
 * 把迁移文件切成单条语句，按 `psql -f` 的语义逐条执行（自动提交）。
 *
 * 为什么不能整段 client.query(sql)：多语句字符串会被 PostgreSQL 放进一个隐式事务，
 * 于是 0184 的 `create index concurrently` 直接报
 * "CREATE INDEX CONCURRENTLY cannot run inside a transaction block"。
 * psql -f 是逐条发送的，这里必须一致；带显式 begin/commit 的文件（0163）也照原样生效。
 *
 * 需要正确跳过：行注释、可嵌套块注释、单引号（'' 转义与 E'' 反斜杠转义）、双引号标识符、
 * $tag$ / $$ 美元引用（函数体里到处是分号）。
 */
export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let buffer = '';
  let index = 0;
  const length = sql.length;
  const flush = () => {
    const trimmed = buffer.trim();
    if (trimmed) statements.push(trimmed);
    buffer = '';
  };

  while (index < length) {
    const ch = sql[index];
    const next = sql[index + 1];

    if (ch === '-' && next === '-') {
      const end = sql.indexOf('\n', index);
      const stop = end === -1 ? length : end + 1;
      buffer += sql.slice(index, stop);
      index = stop;
      continue;
    }

    if (ch === '/' && next === '*') {
      let depth = 1;
      let cursor = index + 2;
      while (cursor < length && depth > 0) {
        if (sql[cursor] === '/' && sql[cursor + 1] === '*') { depth += 1; cursor += 2; continue; }
        if (sql[cursor] === '*' && sql[cursor + 1] === '/') { depth -= 1; cursor += 2; continue; }
        cursor += 1;
      }
      buffer += sql.slice(index, cursor);
      index = cursor;
      continue;
    }

    if (ch === "'") {
      // E'...' 里反斜杠是转义符；普通 '...' 里反斜杠是字面量（standard_conforming_strings）
      const escapeString = /(^|[^A-Za-z0-9_])[Ee]$/u.test(buffer);
      let cursor = index + 1;
      while (cursor < length) {
        const current = sql[cursor];
        if (escapeString && current === '\\') { cursor += 2; continue; }
        if (current === "'") {
          if (sql[cursor + 1] === "'") { cursor += 2; continue; }
          cursor += 1;
          break;
        }
        cursor += 1;
      }
      buffer += sql.slice(index, cursor);
      index = cursor;
      continue;
    }

    if (ch === '"') {
      let cursor = index + 1;
      while (cursor < length) {
        if (sql[cursor] === '"') {
          if (sql[cursor + 1] === '"') { cursor += 2; continue; }
          cursor += 1;
          break;
        }
        cursor += 1;
      }
      buffer += sql.slice(index, cursor);
      index = cursor;
      continue;
    }

    if (ch === '$') {
      const opener = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/u.exec(sql.slice(index));
      if (opener) {
        const tag = opener[0];
        const end = sql.indexOf(tag, index + tag.length);
        const stop = end === -1 ? length : end + tag.length;
        buffer += sql.slice(index, stop);
        index = stop;
        continue;
      }
    }

    if (ch === ';') {
      flush();
      index += 1;
      continue;
    }

    buffer += ch;
    index += 1;
  }

  flush();
  return statements;
}

function isLoopbackDatabase(connectionString: string): boolean {
  try {
    return ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(new URL(connectionString).hostname);
  } catch {
    return false;
  }
}

async function main() {
  const options = parseOptions();
  const connectionString = process.env.SUPABASE_DB_URL;
  if (!connectionString) {
    throw new Error('缺少 SUPABASE_DB_URL。它必须是 Supabase Dashboard 的 PostgreSQL connection string，不能只填 Supabase URL 或 anon key。');
  }

  const files = await getMigrationFiles(options);
  console.log(`数据库：${redactConnection(connectionString)}`);
  console.log(`迁移范围：${files[0]} -> ${files[files.length - 1]}，共 ${files.length} 个文件`);

  if (options.dryRun) {
    files.forEach((file) => console.log(`待处理：${file}`));
    return;
  }

  const client = new Client({
    connectionString,
    // 本地测试栈（deploy/supabase-test）没有 TLS：pg 在服务端回复「不支持 SSL」时会直接断开连接
    ssl: isLoopbackDatabase(connectionString) ? false : { rejectUnauthorized: false },
    connectionTimeoutMillis: 15000,
    query_timeout: getQueryTimeoutMs(),
  });

  try {
    await client.connect();
    await client.query('select 1');
    for (const [key, val] of Object.entries(options.settings)) {
      // set_config 支持参数绑定；SET 语句不能，直接拼字符串会有注入面
      await client.query('select set_config($1, $2, false)', [key, val]);
    }
    if (Object.keys(options.settings).length > 0) {
      console.log(`会话参数：${Object.keys(options.settings).join('、')}（值不打印）`);
    }
    await client.query(`
      create table if not exists ${MIGRATION_TABLE} (
        migration_key text primary key,
        applied_at timestamptz not null default now()
      )
    `);

    const appliedResult = await client.query<{ migration_key: string }>(
      `select migration_key from ${MIGRATION_TABLE} where migration_key = any($1::text[])`,
      [files],
    );
    const applied = new Set(appliedResult.rows.map((row) => row.migration_key));
    const pending = files.filter((file) => !applied.has(file));

    if (options.check) {
      await verifyAdminSchema(client);
      console.log(`已登记：${files.length - pending.length}，待执行：${pending.length}`);
      pending.forEach((file) => console.log(`待执行：${file}`));
      return;
    }

    if (options.baseline) {
      await verifyAdminSchema(client);
      for (const file of pending) {
        await client.query(`insert into ${MIGRATION_TABLE} (migration_key) values ($1) on conflict do nothing`, [file]);
      }
      console.log(`已登记基线：${pending.length} 个文件。基线模式不会执行 SQL。`);
      return;
    }

    for (const file of pending) {
      console.log(`执行：${file}`);
      const sql = await fs.readFile(path.join(process.cwd(), 'supabase', 'migrations', file), 'utf8');
      const statements = splitSqlStatements(sql);
      for (const [position, statement] of statements.entries()) {
        try {
          await client.query(statement);
        } catch (error) {
          const summary = statement.replace(/\s+/gu, ' ').slice(0, 180);
          throw new Error(
            `${file} 第 ${position + 1}/${statements.length} 条语句失败：${(error as Error).message}\n语句：${summary}`,
          );
        }
      }
      await client.query(`insert into ${MIGRATION_TABLE} (migration_key) values ($1) on conflict do nothing`, [file]);
      console.log(`完成：${file}`);
    }
    await verifyAdminSchema(client);
    console.log(pending.length === 0 ? '数据库已是最新，没有需要执行的迁移。' : `迁移完成：${pending.length} 个文件。`);
  } finally {
    await client.end().catch(() => undefined);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : '迁移失败');
  process.exitCode = 1;
});
