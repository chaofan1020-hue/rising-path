# 本地开发环境（2026-11-26 配置完成）

> 目标：在本地把整站跑起来，**用真实数据**看页面、看我（AI）做的改动，再决定要不要上线。
> 结论：已可用。打开 **http://localhost:5200** 即可，登录态是自动注入的开发用户。

---

## 1. 现在是怎么跑的

```
浏览器 http://localhost:5200
        │
        ▼
Next dev + 自定义 server（src/server.ts，PORT=5200）
        │  SUPABASE_URL=http://127.0.0.1:5439
        ▼
scripts/dev-supabase-proxy.mjs（只读代理，127.0.0.1:5439）
        │  只放行 GET/HEAD/OPTIONS + 只读 RPC
        ▼
https://supabase.liorvix.com（VPS 上自托管的 Supabase，真实生产库，34.4 万条岗位）
```

为什么需要代理：本地代码在 `feat/bulk-p0` 分支（jobs v3 schema），而
`.env.production.local` 里的 `weqvdtdjdzmqflhwobec.supabase.co` 是**迁移前的 Cloud 回滚副本**（v2 schema，
没有 `display_status` 等列），直连会 500。真正在跑的是 VPS 自托管库
（`deploy/supabase/`，`https://supabase.liorvix.com`），schema 与本地代码一致。

---

## 2. 一键启动

```powershell
pwsh -File scripts/dev-local.ps1
```

它会：拉起只读代理（5439）→ 启动 `pnpm dev`（5200）→ 你 Ctrl+C 退出时自动关掉代理。

打开 **http://localhost:5200**。

> ⚠️ 用 `localhost` 或 `127.0.0.1` 都可以（`next.config.ts` 已加 `allowedDevOrigins`），
> 但**不要用 IP/主机名以外的写法**（如局域网 IP 未列时会被 Next 16 当跨域 dev 资源拦掉，页面白屏）。

### 手工两步启动（等价）

```powershell
# 终端 1：只读代理
node scripts/dev-supabase-proxy.mjs

# 终端 2：应用（PORT 必须显式给，src/server.ts 在 Next 载入 .env 之前读它）
$env:PORT='5200'; $env:JOBS_AUTO_WORKER='false'; $env:APPLICATION_PROFILE_AUTO_WORKER='false'; pnpm dev
```

端口占用：应用 **5200**、代理 **5439**。改端口：`pwsh -File scripts/dev-local.ps1 -Port 5210`。

---

## 3. 登录态与数据

| 项 | 现状 |
| --- | --- |
| 登录 | **无需密码**。`NODE_ENV!=='production'` 时 `dev-auth` 自动注入开发用户（`local-dev@localhost`），AuthGuard 的页面（/jobs、/dashboard、/resume、/ai-match、/optimize、/mock-interview、/applications、/pricing …）直接可看 |
| 岗位数据 | 真实生产库，34.4 万条，`/api/jobs` 正常返回；列表、筛选、详情、公司 logo 都是线上那一套 |
| 我的简历 / 对话 / 网申记录 | 开发用户的 user_id 在库里没有数据 → 这些页面是"空态"。想看有数据的样子，登录真实账号（见 §5） |
| 语言 | 默认英文（`language-context` 挂载时写死 en，这是已知缺陷，见审计报告） |
| 主题 | 只有浅色（`.dark` 永不激活，已知缺陷） |

---

## 4. 只读限制（重要，属预期行为）

代理会拦掉所有写操作并在终端打印 `[readonly] 拦截写操作 …`。所以本地**不能**：

- 收藏岗位、加入待投递、改网申状态
- 上传/删除简历、确认分层
- 消耗积分 / AI 扣费结算（`CREDITS_ENFORCED=false`，AI 调用本身仍会真的消耗 DashScope 配额）
- 支付下单、退款
- 管理台登录（`admin_sessions` 写入被拦）
- GitHub OAuth（回调地址也没配 localhost）

这些在页面上表现为：按钮点了报错 / toast 失败 / 或接口 500（日志里能看到 `LOCAL_DEV_READ_ONLY`）。
**看 UI、看布局、看交互反馈够用；要测写入流程需要独立开发库（见 §6）。**

`/api/dashboard` 会调 `rpc/get_dashboard_overview`（POST，但只读），代理已按命名白名单放行
`get_* / list_* / search_* / find_*` 这四类 RPC；写类 RPC（`grant_* / settle_* / claim_* / commit_*` 等）仍然拦截。

---

## 5. 想看真实账号的数据（可选）

本地 dev-auth 会优先使用固定开发用户。若要看某位真实用户的驾驶舱/简历，需要：
1. 把 `src/lib/auth-server.ts` 里 dev-auth 分支的用户解析改为真实账号（不建议为一次查看改代码）；
2. 或让 `dev-auth` 走真实 Supabase 会话：用真实账号密码登录（`/login`），但本地没配 `localhost` 的 OAuth 回调、
   且密码登录需要关闭 Turnstile（`NEXT_PUBLIC_TURNSTILE_SITE_KEY` 置空）——会写入 `auth.*`，被代理拦截。

结论：本地适合"以开发用户看 UI"，不适合"复现某位学员的账号状态"。后者建议在 VPS 上用只读 SQL / 或临时开一个 dev 库。

---

## 6. 想要可写的独立开发库（下一步，未做）

需要一个新的 Supabase 项目（本地没有 Docker，也不建议把生产库写到可写模式）。两条路：

**A. 新建一个 Supabase Cloud 免费项目**（最快）
1. 你提供 4 个值：`SUPABASE_URL` / `ANON_KEY` / `SERVICE_ROLE_KEY` / `SUPABASE_DB_URL`；
2. 我改 `.env.local` 指向它（并把 `SUPABASE_URL` 换回直连、去掉代理）；
3. 跑迁移：`DOTENV_CONFIG_PATH=.env.local pnpm exec tsx scripts/migrate-supabase.ts --from=0`（脚本按 `supabase/migrations/` 顺序执行，记录在 `liorvix_migration_history`）；
4. 灌数据：`pnpm sync:jobs`（用 `JOBS_FEED_URL` 的正式 feed）；或从生产库 `pg_dump` 只导 `jobs/companies` 等公共表。

**B. 在 VPS 上再起一套 self-hosted Supabase**（隔离最彻底，复用 `deploy/supabase/`，换端口 + 换库名 + 换 JWT secret，nginx 加一个 `dev-supabase.liorvix.com`）。
需要动生产服务器，建议单独开一次任务再做。

---

## 7. 这次改了哪些本地文件

| 文件 | 改动 | 性质 |
| --- | --- | --- |
| `.env.local` | 重写：数据源改为 `http://127.0.0.1:5439`（只读代理）+ 生产自托管库凭据；`AUTH_SITE_URL=http://localhost:5200`；关 worker/job sync；`CREDITS_ENFORCED=false` | gitignore 内，不入库 |
| `.env.local.bak-deadproject-<时间戳>` | 原 `.env.local` 备份（指向已删除的 `bonvalewfehgarshxkyl` 项目） | 备份 |
| `scripts/dev-supabase-proxy.mjs` | 新增：只读代理 | 新增文件 |
| `scripts/dev-local.ps1` | 新增：一键启动脚本 | 新增文件 |
| `next.config.ts` | 新增 `allowedDevOrigins: ['localhost','127.0.0.1']`，否则 `127.0.0.1:5200` 打开会因 HMR 跨域被拦而**整页白屏** | 产品文件（dev 专用配置，不影响生产行为） |

> `tmp/prod-live.env`（从 VPS 抄下来的生产凭据片段）已在使用后删除，不入库。

---

## 8. 排障

| 现象 | 原因 / 处理 |
| --- | --- |
| 整页白屏（只有空白） | 用了非 `allowedDevOrigins` 的地址；改用 `http://localhost:5200`。若非此原因，看终端是否有 `Blocked cross-origin request to Next.js dev resource /_next/webpack-hmr` |
| `/api/jobs` 500 `column jobs.display_status does not exist` | 连到了 Cloud 回滚库（`weqvdtdjdzmqflhwobec`），检查 `.env.local` 的 `UPSTREAM_SUPABASE_URL` 是否为 `https://supabase.liorvix.com` |
| 页面一直转圈 | 代理没起（5439 未监听）；`node scripts/dev-supabase-proxy.mjs` 看输出 |
| 所有写按钮报错 | 预期，见 §4 |
| 代理退出 | 它跟着 `dev-local.ps1` 一起退出；单独运行时需要自己留着终端 |
| HMR 不生效 / 改代码不刷新 | 自定义 server 接管了 upgrade，HMR WebSocket 握手会失败；改完刷新页面即可（不影响编译） |