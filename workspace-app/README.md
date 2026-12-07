# Liorvix 工作台（独立前端）

这个目录是 Liorvix 的「新前端」工作台原型，已经从旧 Next 站的 `public/workspace/`
抽出来，作为**独立可运行项目**存在。它自己的根路径就是站点根：

- `/` → `index.html`
- `/app.js`、`/bridge.js`、`/config.js`、`/style.css`
- `/assets/**` → 图片与字体

数据接口不在这里实现：`/api/*` 和 `/login*` 由 `server.mjs` 反向代理到旧 Next 站
（默认 `http://127.0.0.1:5200`）。旧站继续提供它的 API 与老页面，新工作台只负责界面。

## 本地启动

```bash
# 1) 先起旧 Next 站（API 来源），另开一个终端
pnpm dev            # 或 pnpm start，默认 5200

# 2) 再起工作台
cd workspace-app
pnpm start          # 等价于 node server.mjs
```

浏览器打开 <http://127.0.0.1:5300/>。

本项目零依赖：不需要 `pnpm install`，`node server.mjs` 就能跑（Node >= 20）。
`package.json` 里的 `dev` 和 `start` 是同一个命令 —— 这里没有构建步骤，
改完文件刷新页面即可。

## 配置

全部通过环境变量，没有配置文件需要维护：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `5300` | 监听端口 |
| `HOST` | `127.0.0.1` | 监听地址；要让同一局域网访问就设 `0.0.0.0` |
| `API_ORIGIN` | `http://127.0.0.1:5200` | 旧 Next 站的 origin，`/api/*`、`/login*` 转发目标 |

```bash
# 例：API 在另一台机器上
PORT=5300 API_ORIGIN=https://app.example.com node server.mjs
```

PowerShell 里等价写法：

```powershell
$env:PORT=5300; $env:API_ORIGIN='https://app.example.com'; node server.mjs
```

如果 API 和登录页确实不在同一个 origin，还可以改 `config.js` 里的
`window.WORKSPACE_CONFIG = { apiBase, loginBase }`：`apiBase` 会拼在所有接口路径前，
`loginBase` 会拼在 401 跳转的 `/login?next=...` 前。默认两个都是空串，也就是
「同源 + 由 server.mjs 代理」，不需要动。

## 行为约定

- `index.html` / `*.js` / `*.css` 一律 `Cache-Control: no-store`；图片字体 `max-age=3600`。
- 支持 `HEAD`；未知路径返回 `text/plain` 的 404，不做 SPA fallback。
- 代理保留 method / headers / body，双向流式转发，`/api/interview/chat`、
  `/api/interview/summary` 的 SSE 不会被缓冲（流式请求强制 `accept-encoding: identity`）。
- 上游连不上时返回 `502` + JSON：`{ "error": "api_unavailable", ... }`。
- 统一带安全头：`X-Content-Type-Options`、`X-Frame-Options: SAMEORIGIN`、
  `Referrer-Policy`、`Permissions-Policy`、`Cross-Origin-Opener-Policy`。
- 不提供目录列表；**静态层是白名单**，只有 `index.html`、`app.js`、`bridge.js`、
  `config.js`、`style.css` 和 `assets/**` 会被服务。`server.mjs`、`package.json`、
  `README.md`、`.env`、`.gitignore` 一律 404（`assets/../server.mjs` 这类路径同样被挡）。

## 生产部署建议

推荐**同域**部署，让反向代理把两条路径分开，而不是让浏览器跨域：

```nginx
server {
  listen 443 ssl;
  server_name app.example.com;

  # 新工作台
  location / {
    proxy_pass http://127.0.0.1:5300;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    # SSE 不要缓冲
    proxy_buffering off;
    proxy_read_timeout 3600s;
  }

  # 旧 Next 站的 API 与登录（由 5300 再转发，也可以直接指到 Next）
  location /api/ {
    proxy_pass http://127.0.0.1:5200;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_buffering off;
    proxy_read_timeout 3600s;
  }
  location /login {
    proxy_pass http://127.0.0.1:5200;
  }
}
```

要点：`proxy_buffering off` 是 SSE 的前提；`proxy_read_timeout` 要够长，
否则面试对话跑到一半会被网关掐断。同域之后 `config.js` 保持默认空值即可。

## 与旧站的关系

迁移前的状态：工作台是 `public/workspace/` 里的静态文件，由 `next.config.ts` 的
rewrite 挂在 `/workspace/` 下，页面内资源路径全是 `/workspace/xxx`。

迁移后：

- 目录改成 `workspace-app/`，资源路径去掉 `/workspace` 前缀，由本项目自己服务。
- `next.config.ts` 删掉了 `/workspace` 的 rewrite 和它对应的 `Cache-Control` 条目；
  旧站其它路由、redirect、安全头都没动。
- 旧站现在只承担「API + 老页面」，不再托管工作台。

也就是说旧站的 `/workspace` 已经不再提供页面（访问会 404）。想回到旧入口，把
`next.config.ts` 里的 rewrite 加回去并把静态文件放回 `public/workspace/` 即可。

## 迁移遗留

- **登录跳转**：401 会跳 `/login?next=...`，该地址目前代理回 Next 站，登录后
  Next 会在它自己的 origin 上跳回 `next`。若两边不同域，需要在 Next 的登录页
  加上「回跳到 5300」的白名单校验，否则 `next` 会被当作外部地址拒绝或拼错。
- **登录页资源**：`/login` 返回的 HTML 引用了 `/_next/static/...`，这些路径不由
  `server.mjs` 代理。真正把登录页放进独立前端之前，要么补 `/_next` 代理，
  要么把登录页也搬过来。
- **CSP**：仍未启用。工作台依赖内联脚本（主题初始化）与 `style.css` 里的内联样式，
  CSP 需要配合 nonce/hash 才能不打断渲染，属于单独一轮的工作。
- **OAuth 回调**：Google 登录的回调域名仍然是 Next 站，跨域场景下要一并调整。
