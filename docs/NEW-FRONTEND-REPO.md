# 新前端已拆分：`liorvix-web` 独立仓库

> 拆分时间：2026-12-08 · 旧仓库提交：见 `git log --oneline` 里
> `chore: 新前端拆分为独立仓库 liorvix-web`。

## 1. 两个仓库

| 角色 | 绝对路径 | 端口 | 内容 |
| --- | --- | --- | --- |
| 旧站 / 后端 | `D:\UserFiles\Desktop\rising path项目`（本仓库） | 本地约定 **5200**，`src/server.ts` 默认 5000 | Next.js 16 旧站页面 + 全部 `/api/*` |
| 新前端 | `D:\UserFiles\Desktop\liorvix-web` | **5300** | 原生 HTML/CSS/JS 工作台、零依赖 `server.mjs`、`deploy/`、`docs/` |

- 新仓库是**独立 git 仓库**：独立提交历史（由 `git subtree split` 带出 `workspace-app/`
  的 305 个提交）、**无 remote**（默认不 push）。
- 本仓库的 `workspace-app/` 目录已删除（`git rm -r`），历史仍可通过
  `git log -- workspace-app` / 拆分分支 `liorvix-web-split` 查到。

## 2. 职责边界

**新仓库负责**：所有界面（9 个视图）、`bridge.js` 数据层、静态服务器与反代、部署模板、
上线前预检 `scripts/preflight.mjs`。

**本仓库负责**：全部业务接口、鉴权、数据库与第三方服务、旧站页面、管理后台。

**硬边界**：

- 新前端**不改**本仓库 `src/`、不加数据库迁移、不碰 `next.config.ts` 的路由。
- 本仓库**不再托管**工作台：`/workspace` 已下线（访问 404），不要再把 rewrite 挂回去。
- 界面改动只落新仓库；接口/字段改动只落本仓库。需要新接口时，按本仓库
  `docs/MASTER-PLAN.md` 的规矩登记任务卡（验收 + 回滚），合并上线后再去新仓库接。
- 新仓库的接口契约清单：`D:\UserFiles\Desktop\liorvix-web\docs\API-CONTRACT.md`
  （已按本仓库 `src/app/api/**` 的 route 实现逐个核对）。

## 3. 部署关系

浏览器只访问一个 origin（工作台域名 / 本地 `http://127.0.0.1:5300`）：

```text
浏览器 ──▶ 5300 新前端（server.mjs）
              ├─ /、/app.js、/style.css、/assets/**   ← 新前端自己的静态文件
              └─ /api/*、/login*、/_next/*           ← 反代到 5200 旧站（Next）
```

生产同域：nginx 把 `/` 给 5300；`/api/`、`/login`、`/_next/` 给旧站。
`/api/` 段必须 `proxy_buffering off`（面试/匹配是 SSE）+ 足够长的 `proxy_read_timeout`。
完整方案见 `docs/workspace-app-deploy.md`（本仓库），可复制模板在新仓库 `deploy/`。

登录白名单 `WORKSPACE_ALLOWED_ORIGINS` 由**旧站进程**读取，配的是工作台的 origin；
改域名时两边都要动。

## 4. 常用命令

```powershell
# 起后端（本仓库）
cd 'D:\UserFiles\Desktop\rising path项目'
$env:PORT = '5200'; pnpm dev

# 起新前端
cd 'D:\UserFiles\Desktop\liorvix-web'
$env:API_ORIGIN = 'http://127.0.0.1:5200'; node server.mjs    # 5300

# 新前端上线前预检（8 项只读检查）
node scripts/preflight.mjs
```

## 5. 回滚（把工作台放回本仓库）

拆分保留了完整历史，回滚不需要重写文件：

```powershell
# 方式 A：把拆分分支的树检出到 workspace-app/
git checkout liorvix-web-split -- workspace-app

# 方式 B：从删除前的提交恢复
git checkout 81a1aa7 -- workspace-app
```

然后恢复 `eslint.config.mjs` 里的 `'workspace-app/**'` 忽略项（拆仓库时随目录一起删了），
再把 `next.config.ts` 的 `/workspace` rewrite 与静态目录按历史提交加回。
新仓库那边停止部署即可，两边不要同时对外。

## 6. 相关文档

- 新仓库入口：`D:\UserFiles\Desktop\liorvix-web\README.md`、`AGENTS.md`
- 接口契约：`D:\UserFiles\Desktop\liorvix-web\docs\API-CONTRACT.md`
- 功能对照（旧站页面 → 新前端文件/状态）：`D:\UserFiles\Desktop\liorvix-web\docs\FEATURES.md`
- 运行手册（5300/5200、preflight、提需求流程）：`D:\UserFiles\Desktop\liorvix-web\docs\RUNBOOK.md`
- 部署细节：本仓库 `docs/workspace-app-deploy.md`
