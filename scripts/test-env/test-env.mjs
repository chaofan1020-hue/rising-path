#!/usr/bin/env node
/**
 * Liorvix 本地测试栈（可写）：一键引导 / 重置 / 自检。
 *
 *   node scripts/test-env/test-env.mjs setup [--force]   生成密钥与配置：deploy/supabase-test/.env + .env.test.local
 *   node scripts/test-env/test-env.mjs up [--studio]     起栈 → 角色引导 → 迁移 → 环境标记 → 自检
 *   node scripts/test-env/test-env.mjs doctor [-v]       自检（不改动任何东西；-v 额外打印权限矩阵）
 *   node scripts/test-env/test-env.mjs status            容器状态
 *   node scripts/test-env/test-env.mjs stop              停止容器（保留数据，下次 up 秒起）
 *   node scripts/test-env/test-env.mjs down              删除容器与网络（保留数据卷）
 *   node scripts/test-env/test-env.mjs reset [--yes]     清空数据卷，回到全新空库并重新引导
 *   node scripts/test-env/test-env.mjs seed [--if-empty] 写一批本地岗位种子（只写测试库，可重复执行；--if-empty 只在库里没岗位时写）
 *
 * 与生产的关系：只复用生产的镜像版本、角色引导脚本、迁移文件、邮件模板与 CORS 片段；
 * 不读取、不连接任何生产地址。所有子命令都幂等，失败后重跑会从断点继续。
 * 运行手册：docs/test-environment.md
 */
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline';
import dotenv from 'dotenv';
import {
  appEnvPath,
  appEnvTemplatePath,
  localEnvPath,
  rolesBootstrapPath,
  root,
  stackEnvPath,
  stackEnvTemplatePath,
} from './lib/paths.mjs';
import { compose, requireDocker } from './lib/docker.mjs';
import { assertTestDatabase, dbUrl, waitUntil, withDb } from './lib/db.mjs';
import { CLOUD_DEFAULT_PRIVILEGES, ENV_MARKER_SQL, REASSIGN_PUBLIC_OWNER } from './lib/sql.mjs';
import { runDoctor } from './lib/doctor.mjs';
import { seedJobs } from './seed.mjs';

const require = createRequire(import.meta.url);
const readEnvFile = (file) => (existsSync(file) ? dotenv.parse(readFileSync(file)) : {});
const log = (message) => console.log(message);

// 这些前缀的变量是 AI / 岗位 feed 凭据，setup 时从 .env.local 原样带进测试配置（值不打印）
const PROVIDER_KEY_PREFIXES = ['AI_', 'DASHSCOPE_', 'ALIBABA_', 'DOUBAO_', 'TTS_', 'ASR_', 'RESUME_PROFILE_', 'JOBS_FEED_'];
const STACK_REQUIRED_KEYS = ['JWT_SECRET', 'POSTGRES_PASSWORD', 'ANON_KEY', 'SERVICE_ROLE_KEY', 'IMGPROXY_KEY', 'IMGPROXY_SALT'];
const BOOTSTRAP_ROLES = [
  'anon', 'authenticated', 'service_role', 'authenticator',
  'supabase_auth_admin', 'supabase_storage_admin', 'supabase_admin', 'dashboard_user',
];
// supabase/postgres 镜像自带一套官方初始化：创建 postgres 超级用户、auth / storage schema
// （含 auth.users 与 storage 的授权）。它的入口脚本只在数据目录为空时执行，而本机 compose 把
// POSTGRES_HOST 设成 0.0.0.0（沿用生产配置），psql 用这个地址连不上，官方初始化会被整段跳过。
// 所以这里显式补跑一次，并且用 unix socket 覆盖 PGHOST，让脚本按设计连接。
const IMAGE_INIT_SCRIPT = '/docker-entrypoint-initdb.d/migrate.sh';
const IMAGE_INIT_CHECK = `select to_regrole('postgres') is not null as postgres_role,
  to_regclass('auth.users') is not null as auth_users`;
const AI_BLOCK_PATTERN = /[ \t]*# >>> ai-providers >>>\r?\n[\s\S]*?[ \t]*# <<< ai-providers <<<\r?\n/;

/** 把 .env.local 里的 AI / 岗位 feed 凭据整段带过来（值不打印）。 */
function renderAiBlock(localEnv) {
  const keys = Object.keys(localEnv).filter((key) => PROVIDER_KEY_PREFIXES.some((prefix) => key.startsWith(prefix)));
  if (keys.length === 0) {
    return [
      '# setup 没有在 .env.local 里找到 AI / feed 凭据，请手动填写下面这些变量，否则 AI 功能不可用。',
      'AI_PROVIDER=alibaba',
      'DASHSCOPE_API_KEY=',
      'TTS_PROVIDER=doubao',
      'ASR_PROVIDER=doubao',
      'DOUBAO_SPEECH_API_KEY=',
      'JOBS_FEED_URL=',
      'JOBS_FEED_API_KEY=',
      '',
    ].join('\n');
  }
  return keys.map((key) => `${key}=${localEnv[key]}`).join('\n');
}

/** 用栈配置和随机密钥渲染 .env.test.example；{{X}} 占位符必须全部有值。 */
function renderAppEnv(template, values, localEnv) {
  const withAi = template.replace(AI_BLOCK_PATTERN, `${renderAiBlock(localEnv)}\n`);
  return withAi.replace(/\{\{([A-Z0-9_]+)\}\}/g, (match, key) => {
    if (!(key in values)) throw new Error(`.env.test.example 里的占位符 ${match} 没有对应的值`);
    return values[key];
  });
}

/** 测试栈只允许跑在本机回环地址上；返回对外入口描述。 */
function describeTarget(stackEnv) {
  if (!stackEnv.API_EXTERNAL_URL) {
    throw new Error('deploy/supabase-test/.env 不存在或缺少 API_EXTERNAL_URL，请先运行 setup。');
  }
  const gateway = new URL(stackEnv.API_EXTERNAL_URL);
  const database = new URL(dbUrl(stackEnv, 'postgres'));
  const loopback = (host) => ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(host);
  if (!loopback(gateway.hostname) || !loopback(database.hostname)) {
    throw new Error(`deploy/supabase-test/.env 指向了非本机地址（${gateway.origin}），拒绝继续。`);
  }
  if (gateway.port === '5439' || database.port === '5439') {
    throw new Error('端口 5439 是只读生产代理专用，测试栈请换一个端口。');
  }
  return {
    gateway: gateway.origin,
    database: `${database.hostname}:${database.port}`,
    mailpit: `http://127.0.0.1:${stackEnv.MAILPIT_UI_PORT || '8025'}`,
  };
}

async function setup({ force }) {
  if (!existsSync(stackEnvPath)) {
    copyFileSync(stackEnvTemplatePath, stackEnvPath);
    log('[setup] 已创建 deploy/supabase-test/.env');
  }
  // 密钥由现有脚本生成，只在还没有 JWT_SECRET 时跑（它会拒绝覆盖已有密钥）；
  // 该脚本的输出带密钥前缀，所以不转发到终端
  if (!readEnvFile(stackEnvPath).JWT_SECRET) {
    const generate = spawnSync(
      process.execPath,
      [path.join(root, 'scripts/migrate/generate-selfhost-secrets.mjs'), '--write', stackEnvPath],
      { cwd: root, encoding: 'utf8' },
    );
    if (generate.status !== 0) throw new Error(`生成密钥失败：\n${generate.stderr || generate.stdout}`);
  }
  const stackEnv = readEnvFile(stackEnvPath);
  const missing = STACK_REQUIRED_KEYS.filter((key) => !stackEnv[key]);
  if (missing.length) throw new Error(`deploy/supabase-test/.env 缺少：${missing.join('、')}`);

  if (existsSync(appEnvPath) && !force) {
    log('[setup] .env.test.local 已存在，保留');
    return stackEnv;
  }
  const rendered = renderAppEnv(
    readFileSync(appEnvTemplatePath, 'utf8'),
    {
      ...stackEnv,
      ADMIN_SESSION_SECRET: randomBytes(48).toString('base64url'),
      // 后台初始密码要求 12–256 字符；base64url(15 字节) 恰好 20 个 URL 安全字符
      ADMIN_BOOTSTRAP_PASSWORD: randomBytes(15).toString('base64url'),
    },
    readEnvFile(localEnvPath),
  );
  writeFileSync(appEnvPath, rendered.replace(/\r\n/g, '\n'), { mode: 0o600 });
  log(`[setup] 已${force ? '重新' : ''}生成 ${path.relative(root, appEnvPath)}（后台初始密码见其中的 ADMIN_BOOTSTRAP_PASSWORD）`);
  return stackEnv;
}

async function runMigrations(stackEnv) {
  // 0164 / 0165（C6）用 `liorvix.c6_confirm` / `liorvix.c6_drop_confirm` 做人工确认闸门：
  // 它们会把 public.jobs 挪进 archive schema，再删掉归档表。测试栈是全新空库、没有生产数据，
  // C6 的前提条件（jobs 与 jobs_v3 id 完全一致）成立，所以显式带上确认值；
  // 不写进迁移文件，免得把生产那两道闸门弄松。
  const result = spawnSync(
    process.execPath,
    [
      require.resolve('tsx/cli'),
      'scripts/migrate-supabase.ts',
      '--from=0',
      '--set=liorvix.c6_confirm=yes',
      '--set=liorvix.c6_drop_confirm=yes',
      // 0165 还要求归档表有 ~45 万行（防止误删唯一副本）。全新库的归档表是空的，
      // 这里显式声明「允许空归档」；生产不会设这个开关。
      '--set=liorvix.c6_drop_allow_empty=yes',
    ],
    {
      cwd: root,
      stdio: 'inherit',
      env: { ...process.env, DOTENV_CONFIG_PATH: appEnvPath, SUPABASE_DB_URL: dbUrl(stackEnv, 'supabase_admin') },
    },
  );
  if (result.status !== 0) throw new Error('迁移失败，见上方输出。修复后重新运行 up 会从断点继续。');
}

/**
 * 补跑镜像自带的数据库初始化（只在新库上执行一次）。
 *
 * 为什么需要：官方脚本负责创建 postgres 角色、auth schema 与 auth.users、storage schema 的
 * 授权、以及 supabase_auth_admin / supabase_storage_admin 的 search_path。缺了它，GoTrue 会
 * 把 schema_migrations 建到 public（permission denied），storage-api 会报 role "postgres"
 * does not exist。数据目录非空时跳过，所以已有的库（含生产恢复）不受影响。
 */
async function ensureImageInit(adminUrl) {
  const state = await withDb(adminUrl, async (client) => (await client.query(IMAGE_INIT_CHECK)).rows[0]);
  if (state.postgres_role && state.auth_users) return false;
  compose(['exec', '-T', '-e', 'PGHOST=/var/run/postgresql', 'db', 'sh', IMAGE_INIT_SCRIPT]);
  return true;
}

function confirm(question) {
  if (!process.stdin.isTTY) {
    throw new Error('非交互终端无法确认。确认要清空测试库请加 --yes。');
  }
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim().toLowerCase());
    });
  });
}

async function up({ studio }) {
  requireDocker();
  const stackEnv = await setup({});
  const target = describeTarget(stackEnv);
  const adminUrl = dbUrl(stackEnv, 'supabase_admin');
  const appUrl = dbUrl(stackEnv, 'postgres');
  log(`[up] 测试栈：网关 ${target.gateway}，数据库 ${target.database}，收件箱 ${target.mailpit}`);

  log('\n[up] 1/8 启动数据库（首次会拉取镜像）…');
  compose(['up', '-d', '--wait', '--wait-timeout', '300', 'db']);

  if (await ensureImageInit(adminUrl)) {
    log('[up] 2/8 数据库镜像官方初始化（postgres 角色 / auth schema）已完成');
  } else {
    log('[up] 2/8 数据库镜像官方初始化已存在，跳过');
  }

  // 角色引导复用生产的 bootstrap 脚本：它只认 LF 换行，而本仓库工作区是 CRLF，先归一化再灌进容器。
  //
  // 每次都要执行，不能按「角色是否齐全」跳过：镜像自带的 init 脚本会建出全部角色，但没有密码
  // （migrate.sh 只给 supabase_admin 设密码），而 GoTrue / PostgREST / storage-api 都是用口令
  // 连库的。bootstrap 是幂等的，重复执行只会把口令对齐到 .env 里的 POSTGRES_PASSWORD。
  const roleCount = await withDb(adminUrl, async (client) => (
    await client.query('select count(*)::int as n from pg_roles where rolname = any($1::text[])', [BOOTSTRAP_ROLES])
  ).rows[0].n);
  log(`[up] 3/8 角色引导（已有 ${roleCount}/${BOOTSTRAP_ROLES.length} 个角色，对齐口令与授权）…`);
  const script = readFileSync(rolesBootstrapPath, 'utf8').replace(/\r\n/g, '\n');
  compose(['exec', '-T', '-e', `POSTGRES_PASSWORD=${stackEnv.POSTGRES_PASSWORD}`, 'db', 'bash', '-s'], { input: script });

  // auth 与 storage 第一次启动时会建好自己的 schema（auth.users / storage.buckets）
  log('[up] 4/8 启动 auth / rest / storage / imgproxy / gateway / mailpit…');
  compose(['up', '-d', '--wait', '--wait-timeout', '300', ...(studio ? ['--profile', 'studio'] : [])]);

  // 迁移里有外键指向 auth.users、bucket 建在 storage.buckets 上，必须等它们建好
  await waitUntil('auth.users 与 storage.buckets 就绪', {
    timeoutMs: 180_000,
    intervalMs: 2_000,
    predicate: async () => {
      const row = await withDb(adminUrl, async (client) => (await client.query(
        `select to_regclass('auth.users') is not null as auth, to_regclass('storage.buckets') is not null as storage`,
      )).rows[0]);
      return Boolean(row.auth && row.storage);
    },
  });
  log('[up] 5/8 auth / storage schema 已就绪');

  await withDb(adminUrl, async (client) => {
    await client.query(CLOUD_DEFAULT_PRIVILEGES);
  });
  log('[up] 6/8 已补默认权限');

  log('[up] 7/8 执行迁移（supabase/migrations，已登记的自动跳过）…');
  await runMigrations(stackEnv);

  await withDb(adminUrl, async (client) => {
    await client.query(REASSIGN_PUBLIC_OWNER);
    await client.query(ENV_MARKER_SQL);
  });
  await assertTestDatabase(appUrl);
  log('[up] 8/8 环境标记已写入\n');

  return runDoctor({ verbose: false });
}

async function reset({ yes }) {
  requireDocker();
  describeTarget(readEnvFile(stackEnvPath));
  if (!yes) {
    const answer = await confirm('将删除测试库的全部数据并重新引导，确定？[y/N] ');
    if (!['y', 'yes'].includes(answer)) {
      log('已取消。');
      return;
    }
  }
  compose(['down', '--volumes', '--remove-orphans']);
  log('[reset] 数据卷已清空，开始重新引导…');
  return up({ studio: false });
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const flags = new Set(rest.filter((arg) => arg.startsWith('-')));
  const options = {
    force: flags.has('--force'),
    studio: flags.has('--studio'),
    yes: flags.has('--yes'),
    ifEmpty: flags.has('--if-empty'),
  };
  switch (command) {
    case 'setup':
      await setup(options);
      break;
    case 'up':
      if (!(await up(options))) process.exitCode = 1;
      break;
    case 'doctor':
      if (!(await runDoctor({ verbose: flags.has('-v') || flags.has('--verbose') }))) process.exitCode = 1;
      break;
    case 'status':
      requireDocker();
      compose(['ps', '--all']);
      break;
    case 'stop':
      requireDocker();
      compose(['stop']);
      log('[stop] 容器已停止，数据保留。');
      break;
    case 'down':
      requireDocker();
      compose(['down', '--remove-orphans']);
      log('[down] 容器与网络已删除，数据卷保留（要清空请用 reset）。');
      break;
    case 'reset':
      await reset(options);
      break;
    case 'seed':
      await seedJobs({ ifEmpty: options.ifEmpty });
      break;
    default:
      throw new Error(`未知命令：${command ?? '(空)'}。用法见文件头注释或 docs/test-environment.md。`);
  }
}

main().catch((error) => {
  console.error(`\n[test-env] 失败：${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
});
