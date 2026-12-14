import { redirect } from 'next/navigation';

/**
 * 过渡桩（2026-12-14）：旧站首页已归档到 `archive/legacy-web/app/home/`。
 *
 * 本目录（`src/app/`）从归档起只承载服务端能力：`api/**`、`admin/**`、`auth/callback`、
 * `login`。用户端界面一律在独立仓库 `./liorvix-web`。
 *
 * 禁止在此文件里加 UI；它只负责把旧站根路径送到新前端。
 * 生产环境没有 `WEB_FRONTEND_ORIGIN` 时回落到本地 5300，便于双进程联调。
 */
// 必须按请求读环境变量：否则 Next 会在构建期把目标地址烤进静态产物。
export const dynamic = 'force-dynamic';

export default function Home() {
  redirect(process.env.WEB_FRONTEND_ORIGIN || 'http://127.0.0.1:5300');
}
