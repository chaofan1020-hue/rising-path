// 测试环境工具的公共路径与常量。所有脚本都从这里取路径，避免各写一份。
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const root = path.resolve(here, '../../..');

// 测试栈（Docker）与它的配置
export const stackDir = path.join(root, 'deploy', 'supabase-test');
export const stackEnvPath = path.join(stackDir, '.env');
export const stackEnvTemplatePath = path.join(stackDir, '.env.example');

// 应用侧的测试环境配置
export const appEnvPath = path.join(root, '.env.test.local');
export const appEnvTemplatePath = path.join(root, '.env.test.example');
export const localEnvPath = path.join(root, '.env.local');

// 复用生产的引导脚本与迁移目录（单一事实源）
export const rolesBootstrapPath = path.join(root, 'deploy', 'supabase', 'bootstrap', '10-liorvix-roles.sh');
export const migrationsDir = path.join(root, 'supabase', 'migrations');

// 写进测试库的环境标记：doctor、dev-server 启动前的自检都靠它确认「这确实是测试库」
export const ENV_MARKER_TABLE = 'public.liorvix_environment';
export const ENV_MARKER_VALUE = 'test';

// 这些变量一旦从 .env.local 泄漏进测试进程，就可能把写操作发到生产，启动前一律清空
export const PRODUCTION_ONLY_KEYS = [
  'UPSTREAM_SUPABASE_URL',
  'PROXY_PORT',
  'SUPABASE_JWKS_URL',
];
