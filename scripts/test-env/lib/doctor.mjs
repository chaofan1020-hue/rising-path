// 自检：逐项验证测试栈「可用、迁移完整、确实只在本机」，全部通过才返回 true。
// 只读不写：可以随时运行，不会改动容器或数据。
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import dotenv from 'dotenv';
import { ENV_MARKER_VALUE, PRODUCTION_ONLY_KEYS, appEnvPath, migrationsDir, stackEnvPath } from './paths.mjs';
import { docker, requireDocker } from './docker.mjs';
import { dbUrl, withDb } from './db.mjs';
import { PRIVILEGE_MATRIX_SQL } from './sql.mjs';

const MIGRATION_FILE = /^(\d{4})_(.+)\.sql$/u;
// 服务 → 期望状态。没有 healthcheck 的服务只要求 running。
// rest（PostgREST）镜像没有 shell，定义不了 healthcheck，只能按 running 验收；
// 它是否真的能连库/回数据由后面的「网关 → PostgREST」HTTP 检查覆盖。
const EXPECTED_SERVICES = {
  db: 'healthy',
  auth: 'healthy',
  rest: 'running',
  storage: 'healthy',
  gateway: 'healthy',
  imgproxy: 'running',
  mailpit: 'running',
};
// 两个 bucket 都由迁移创建；名字与应用默认值一致
const EXPECTED_BUCKETS = { 'risingpath-assets': true, 'risingpath-resumes': false };

const readEnvFile = (file) => (existsSync(file) ? dotenv.parse(readFileSync(file)) : {});

async function httpText(url, init = {}) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
  return { status: response.status, text: await response.text() };
}

const supabaseHeaders = (key) => ({ apikey: key, authorization: `Bearer ${key}` });
const fingerprint = (value) => createHash('sha256').update(value ?? '').digest('hex').slice(0, 12);

export async function runDoctor({ verbose = false } = {}) {
  const outcomes = [];
  const record = (name, ok, detail = '') => {
    outcomes.push(Boolean(ok));
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
  };
  // 某一步可能整段失败（连不上、表不存在）；用 safe 包住，失败只记一项，不影响后面的检查
  const safe = async (name, fn) => {
    try {
      await fn();
    } catch (error) {
      record(name, false, error instanceof Error ? error.message : String(error));
    }
  };

  try {
    requireDocker();
    record('Docker 引擎在运行', true);
  } catch (error) {
    record('Docker 引擎在运行', false, error.message);
    return false;
  }

  const stackEnv = readEnvFile(stackEnvPath);
  const gateway = stackEnv.API_EXTERNAL_URL || 'http://127.0.0.1:5440';
  const mailpit = `http://127.0.0.1:${stackEnv.MAILPIT_UI_PORT || '8025'}`;

  // 直接 inspect 固定容器名：不依赖 `compose ps` 在不同版本里的字段差异
  await safe('读取容器状态', async () => {
    const names = Object.keys(EXPECTED_SERVICES).map((service) => `liorvix-test-${service}`);
    const format = '{{.Name}}|{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{end}}';
    const output = docker(['inspect', '--format', format, ...names], { allowFail: true }).stdout;
    const states = new Map(
      output.split(/\r?\n/).filter(Boolean).map((line) => {
        const [name, state, health] = line.trim().split('|');
        return [name.replace(/^\/liorvix-test-/, ''), { state, health }];
      }),
    );
    for (const [service, expected] of Object.entries(EXPECTED_SERVICES)) {
      const current = states.get(service);
      const ok = current?.state === 'running' && (expected === 'running' || current.health === expected);
      record(`容器 ${service}`, ok, current ? `${current.state}${current.health ? ` / ${current.health}` : ''}` : '不存在');
    }
  });

  await safe('网关 → GoTrue', async () => {
    const result = await httpText(`${gateway}/healthz`);
    const body = JSON.parse(result.text);
    record('网关 → GoTrue 健康', result.status === 200 && Boolean(body.version), `GoTrue ${body.version ?? '?'}`);
  });
  await safe('网关 → PostgREST', async () => {
    const result = await httpText(`${gateway}/rest/v1/`, { headers: supabaseHeaders(stackEnv.ANON_KEY) });
    record('PostgREST 接受 anon key', result.status === 200, `HTTP ${result.status}`);
  });
  await safe('网关 → Storage', async () => {
    const result = await httpText(`${gateway}/storage/v1/status`, { headers: supabaseHeaders(stackEnv.SERVICE_ROLE_KEY) });
    record('Storage 接受 service key', result.status === 200, `HTTP ${result.status}`);
  });
  await safe('邮件模板', async () => {
    const result = await httpText(`${gateway}/auth-templates/magic_link.html`);
    record('邮件模板由网关提供且保留验证码变量', result.status === 200 && result.text.includes('{{ .Token }}'));
  });
  await safe('Mailpit', async () => {
    const result = await httpText(`${mailpit}/api/v1/info`);
    record('Mailpit 收件箱可访问', result.status === 200, `HTTP ${result.status}`);
  });

  await safe('数据库（postgres 角色）', async () => {
    await withDb(dbUrl(stackEnv, 'postgres'), async (client) => {
      const rows = async (sql, params) => (await client.query(sql, params)).rows;
      const marker = (await rows('select env from public.liorvix_environment where id = true'))[0]?.env;
      record('环境标记 = test', marker === ENV_MARKER_VALUE, marker ?? '表或行不存在');

      const files = readdirSync(migrationsDir).filter((file) => MIGRATION_FILE.test(file)).sort();
      const applied = new Set((await rows('select migration_key from public.liorvix_migration_history')).map((row) => row.migration_key));
      const pending = files.filter((file) => !applied.has(file));
      record(`迁移全部登记（${files.length} 个文件）`, pending.length === 0,
        pending.length ? `待执行：${pending.slice(0, 5).join('、')}${pending.length > 5 ? '…' : ''}` : '');

      const buckets = await rows('select id, public from storage.buckets order by id');
      for (const [id, isPublic] of Object.entries(EXPECTED_BUCKETS)) {
        const bucket = buckets.find((item) => item.id === id);
        record(`bucket ${id}（${isPublic ? '公开' : '私有'}）`, Boolean(bucket) && bucket.public === isPublic,
          bucket ? `public=${bucket.public}` : '不存在');
      }

      const policies = (await rows(
        `select count(*)::int as n from pg_policies where schemaname = 'storage' and policyname like 'risingpath_resumes_%'`,
      ))[0].n;
      record('简历桶 RLS 策略（4 条）', policies === 4, `${policies} 条`);

      const allowed = (role, obj, privilege) =>
        rows('select has_table_privilege($1, $2, $3) as ok', [role, obj, privilege]).then((result) => result[0].ok);
      record('service_role 可读写 resumes', (await allowed('service_role', 'public.resumes', 'INSERT')) && (await allowed('service_role', 'public.resumes', 'SELECT')));
      record('anon 可读 jobs_v3', await allowed('anon', 'public.jobs_v3', 'SELECT'));
      // auth.users 不经过 PostgREST：读它的是 SECURITY DEFINER 函数（属主 postgres），
      // 例如 find_auth_user_id_by_email / list_admin_accounts；应用侧走 GoTrue admin API。
      // 所以这里验的是「函数属主能读」+「storage.objects 对 service_role 可读」，而不是给
      // service_role 直接开 auth schema 的表权限（那会比生产多一层暴露面）。
      record('postgres 可读 auth.users（SECURITY DEFINER 依赖）', await allowed('postgres', 'auth.users', 'SELECT'));
      record('service_role 可读 storage.objects', await allowed('service_role', 'storage.objects', 'SELECT'));

      if (verbose) {
        console.log('\n权限矩阵（sel / ins / upd / del）：');
        console.table((await rows(PRIVILEGE_MATRIX_SQL)).map((row) => ({ 对象: row.obj, 角色: row.role, sel: row.sel, ins: row.ins, upd: row.upd, del: row.del })));
      }
    });
  });

  if (!existsSync(appEnvPath)) {
    record('.env.test.local 存在', false, '运行 node scripts/test-env/test-env.mjs setup');
  } else {
    record('.env.test.local 存在', true);
    const appEnv = readEnvFile(appEnvPath);
    record('.env.test.local 的 SUPABASE_URL 指向测试栈网关', appEnv.SUPABASE_URL === gateway, appEnv.SUPABASE_URL ?? '未设置');
    record('.env.test.local 的密钥与测试栈一致',
      fingerprint(appEnv.SUPABASE_ANON_KEY) === fingerprint(stackEnv.ANON_KEY)
        && fingerprint(appEnv.SUPABASE_SERVICE_ROLE_KEY) === fingerprint(stackEnv.SERVICE_ROLE_KEY));
    const productionOnly = PRODUCTION_ONLY_KEYS.filter((key) => (appEnv[key] ?? '').trim() !== '');
    record('.env.test.local 不含生产专用变量', productionOnly.length === 0, productionOnly.join('、'));
    let dbHost = '（无法解析）';
    try {
      dbHost = new URL(appEnv.SUPABASE_DB_URL).hostname;
    } catch {
      // 保持占位文案
    }
    record('.env.test.local 的数据库连接指向本机', ['127.0.0.1', 'localhost'].includes(dbHost), dbHost);
  }

  try {
    const response = await fetch('http://127.0.0.1:5200/api/auth/config', { signal: AbortSignal.timeout(4_000) });
    console.log(`INFO  后端 :5200 — ${response.ok ? '已在运行' : `HTTP ${response.status}`}`);
  } catch {
    console.log('INFO  后端 :5200 未运行 — 启动：pwsh -File scripts/dev-test.ps1');
  }

  const failed = outcomes.filter((ok) => !ok).length;
  console.log(`\n${failed === 0 ? `自检通过（${outcomes.length} 项）` : `自检未通过：${outcomes.length} 项里 ${failed} 项失败`}`);
  return failed === 0;
}
