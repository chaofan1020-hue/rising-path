# Liorvix 工作台（独立前端）

这个目录是 Liorvix 的「新前端」工作台原型，已经从旧 Next 站的 `public/workspace/`
抽出来，作为**独立可运行项目**存在。它自己的根路径就是站点根：

- `/` → `index.html`
- `/app.js`、`/bridge.js`、`/config.js`、`/style.css`
- `/assets/**` → 图片与字体

数据接口不在这里实现：`/api/*` 和 `/login*` 由 `server.mjs` 反向代理到旧 Next 站
（默认 `http://127.0.0.1:5200`）；登录页引用的 `/_next/*` 构建产物也一并代理，
否则 `/login` 只能看到没样式、没交互的壳。旧站继续提供它的 API 与老页面，
新工作台只负责界面。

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
| `API_ORIGIN` | `http://127.0.0.1:5200` | 旧 Next 站的 origin，`/api/*`、`/login*`、`/_next/*` 转发目标 |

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
- `/_next/*`（旧站构建产物）只允许 `GET`/`HEAD`：其它方法返回 `405` + JSON；
  上游 10 秒无响应返回 `502` + JSON（`upstream_timeout`），连不上返回
  `next_assets_unavailable`。它不处理 WebSocket，Next dev 的 HMR 在反代后面不可用，
  页面本身仍能加载。
- 上游连不上时返回 `502` + JSON：`{ "error": "api_unavailable", ... }`。
- 统一带安全头：`X-Content-Type-Options`、`X-Frame-Options: SAMEORIGIN`、
  `Referrer-Policy`、`Permissions-Policy`、`Cross-Origin-Opener-Policy`。
- 不提供目录列表；**静态层是白名单**，只有 `index.html`、`app.js`、`bridge.js`、
  `config.js`、`style.css` 和 `assets/**` 会被服务。`server.mjs`、`package.json`、
  `README.md`、`.env`、`.gitignore` 一律 404（`assets/../server.mjs` 这类路径同样被挡）。

## AI 选岗（`#match`）

`#match` 是唯一展示「匹配分」的视图，数据只来自 `POST /api/ai/match`（`stream: true`）：

- 必须有**已确认画像**的简历（`segmentation_confirmed = true`）；没有就只给上传/确认引导，
  不填演示数据（接口在未确认时返回 `409`，前端同样按引导处理）。
- 筛选栏（地区 / 方向 / 岗位类型 / 赞助）的默认值由 `LXR.resumeItems[].match` 推导
  （segmentation 的地区与阶段、画像的 target roles、签证状态），推导不出来就留空。
- 请求体：`{ resumeId, regions[], directions[], jobTypes[], sponsorship?, locale:'zh', stream:true, reportLimit }`；
  `regions` 是中文地区标签，`directions` 是 `jobs.direction` 取值，`jobTypes` 是 `实习|校招|社招`。
- SSE 没有 `event:` 名，只有 `data: {json}`，按 `payload.type` 分发：
  `stage`（`retrieval|ranking|explaining|complete` + `current/total`）、`ranked`、`explanation`、`done`、`error`。
- 卡片上的分数、`recommendation_type`、`evidence`、`key_gaps`、六维 `score_breakdown`
  全部原样展示；`blocked` 一律不显示「可投」，`explain_status:'pending'` 显示「解释生成中」并可重试。
- 错误按状态码给可读提示：`402/429` 显示余额与「去积分」，`409` 引导确认画像，
  `429` 用 `Retry-After` 倒计时，`504` 保留已出的结果并允许重试；取消（`AbortController`）不残留加载态。
- **列表卡不再有本地匹配分**：`app.js` 里旧的本地评分函数已删除，排序菜单的「匹配度优先」
  置灰并标注「需 AI 选岗」，不会再出现前端自己算的分数。

## 生产部署建议

推荐**同域**部署，让反向代理把路径分开，而不是让浏览器跨域。
完整方案（拓扑对比、可直接复制的 nginx/systemd、SSE、缓存、OAuth、回滚、验收清单）
见 [`../docs/workspace-app-deploy.md`](../docs/workspace-app-deploy.md)。最小骨架：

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
  }

  # 旧 Next 站的 API、登录页与登录页资源
  location /api/ {
    proxy_pass http://127.0.0.1:5200;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_buffering off;           # SSE 前提
    proxy_read_timeout 3600s;
  }
  location /login {
    proxy_pass http://127.0.0.1:5200;
  }
  location /_next/ {
    proxy_pass http://127.0.0.1:5200;
  }
}
```

要点：`proxy_buffering off` 只对 `/api/` 必要（SSE），静态文件不要关；
`proxy_read_timeout` 要够长，否则面试对话跑到一半会被网关掐断；
`/_next/` 必须一起反代，否则登录页只有壳。同域之后 `config.js` 保持默认空值即可。

> 生产 Next 的端口以 `liorvix.service` 为准（当前文档写 5000）；上例的 5200 是本地 dev 端口。

## 上线前预检

上线前一条命令把「站点在跑 / `/api` 反代通 / 5 个安全头没漏 / 旧 `/workspace` 已下线 /
生产匿名接口是否收紧 / `API_ORIGIN` 与登录白名单有没有配歪」全查一遍，
不用再手抄一堆 `curl`：

```bash
cd workspace-app
node scripts/preflight.mjs            # 人读输出
node scripts/preflight.mjs --json     # 给 CI / 部署脚本（有 FAIL 时同样 exit 1）
```

零依赖、只发只读 `GET`、不需要登录态；默认打本地 `http://127.0.0.1:5300`。
查生产就换环境变量（`WORKSPACE_URL` / `API_ORIGIN` / `NODE_ENV` / `WORKSPACE_ALLOWED_ORIGINS`）：

```bash
WORKSPACE_URL=https://app.liorvix.com \
API_ORIGIN=http://127.0.0.1:5000 \
NODE_ENV=production \
WORKSPACE_ALLOWED_ORIGINS=https://app.liorvix.com \
node scripts/preflight.mjs
```

PowerShell 里等价写法：

```powershell
$env:WORKSPACE_URL='https://app.liorvix.com'; $env:NODE_ENV='production'
$env:API_ORIGIN='http://127.0.0.1:5000'; $env:WORKSPACE_ALLOWED_ORIGINS='https://app.liorvix.com'
node scripts/preflight.mjs
```

本地 dev 全绿（旧 Next 在 5200 上跑着）：

```text
Liorvix workspace 上线前预检
  target  http://127.0.0.1:5300
  api     http://127.0.0.1:5200
  env     development
  node    v24.20.0

PASS  首页 HTML          200 · text/html; charset=utf-8 · 21ms
PASS  健康检查           200 · 189ms
PASS  鉴权配置           200 · url=http://127.0.0.1:5439
PASS  安全响应头         5/5 · X-Content-Type-Options=nosniff · X-Frame-Options=SAMEORIGIN · ...
PASS  旧路径 /workspace   404（旧入口已下线）
PASS  匿名读接口         匿名 200 · NODE_ENV=development，非生产不要求 401
PASS  同源 / 反代        反代形态：API_ORIGIN 是内网上游 http://127.0.0.1:5200，浏览器只访问 ...
PASS  登录白名单         未设置，使用默认本地白名单 http://127.0.0.1:5300 / http://localhost:5300

8 PASS / 0 WARN / 0 FAIL — 通过
```

`NODE_ENV=production` 时删掉「匿名读接口」的宽容分支：匿名 `200` 会变成 WARN
（岗位是公共数据，默认就允许游客读，确认即可），白名单没覆盖本站 origin 也会 WARN。
端口写错立刻红，并 `exit 1`：

```text
$ WORKSPACE_URL=http://127.0.0.1:5399 node scripts/preflight.mjs
FAIL  首页 HTML          GET / 无法访问：连接被拒绝（服务未启动，或端口不对）
FAIL  健康检查           GET /api/health 无法访问：连接被拒绝（服务未启动，或端口不对）
...
WARN  同源 / 反代        反代形态：API_ORIGIN 是内网上游 ...；经 .../api/health 的探测未通过，反代可能没配好
1 PASS / 1 WARN / 6 FAIL — 有 6 条失败，先修再上线（exit 1）
```

8 项检查：

| # | 项 | 通过条件 | FAIL 时先看 |
| --- | --- | --- | --- |
| a | 首页 HTML | `GET /` 200 且 `Content-Type: text/html` | 5300 是否在跑、nginx 是否指错 |
| b | 健康检查 | `GET /api/health` 200 | `API_ORIGIN` 与旧 Next（502 = 上游不可达） |
| c | 鉴权配置 | `GET /api/auth/config` 200 且含 `url` | 旧站 env（Supabase URL/anon key） |
| d | 安全响应头 | 首页带齐 5 个安全头 | 是否绕过 5300 直出了静态文件 |
| e | 旧路径 `/workspace` | 返回 404 | `next.config.ts` rewrite、nginx 是否又挂回旧入口 |
| f | 匿名读接口 | 生产期望 401；200 在**生产**只报 WARN | 是否真的需要收紧鉴权（默认公共数据） |
| g | 同源 / 反代 | `API_ORIGIN` 同源，或是内网上游且 `/api/health` 探测通过 | `config.js` 的 `apiBase`、nginx `/api/` 段 |
| h | 登录白名单 | 生产配置里包含本站 origin | 旧 Next 进程的 `WORKSPACE_ALLOWED_ORIGINS` |

读法：`FAIL` 必导致 `exit 1`，必须修；`WARN` 只提示，确认符合预期后可上线。
两点容易踩：

- **登录白名单读的是运行预检这个进程的 env**，而真正消费它的是**旧 Next 进程**
  （`/api/auth/config`、`/login`）。生产上要在 `liorvix.service` 的环境里也配上，
  否则预检这里的 PASS 不代表线上生效。
- 预检查的是**浏览器实际访问的那个 origin**。用 `127.0.0.1:5300` 跑就等于在测
  反代前的直连形态；要验域名、证书、nginx 分流，就把 `WORKSPACE_URL` 写成线上域名。

生产环境变量模板见 [`deploy/production.env.example`](./deploy/production.env.example)。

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

## 已解决 / 仍遗留

**已解决**

- **登录页资源**：`server.mjs` 增加 `/_next/*` 代理（仅 GET/HEAD、10s 超时、失败 502 JSON）。
  `GET /login` 返回的 HTML 所引用的 `/_next/static/*` 现在在 5300 上返回 200，
  登录页的样式与脚本能加载、表单可见（实测见 `docs/workspace-app-deploy.md` §6）。
- **登录页不再只有壳**：Next dev 的 HMR WebSocket 不代理（页面仍可加载，热更新不可用），
  生产是静态产物，没有影响。
- **SSE 不回退**：`/api/*` 的流式行为保持不变，实测 4 个事件间隔约 400ms 逐条到达。

**仍遗留**

- **登录回跳未闭环**：旧站 `/login` 不读取 `next`，登录成功一律
  `router.replace('/home')`；`/auth/callback` 只接受站内相对路径。
  因此 401 → `/login?next=...` 之后，登录会落在旧站自己的 `/home`，不会回到 5300。
  本地 `loginBase=http://127.0.0.1:5399` 探针已复现：
  `5314/ → 5399/login?next=%2F → 5399/home`。
  最小修法（Next 登录页白名单 + 整页跳转，工作台侧 bridge 发绝对 `next`）写在
  `docs/workspace-app-deploy.md` §4.3；**本次未修改 `src/`**，需要旧站任务排期。
- **OAuth / 邮件验证链接仍锚定旧域**：登录页把回调写死为
  `https://liorvix.com/auth/callback`，`AUTH_SITE_URL` 决定邮件链接的 origin。
  新域登录态存在自己 origin 的 `localStorage`，旧域完成的 OAuth 不会被工作台读到。
  迁移方案与代价见 `docs/workspace-app-deploy.md` §4.4。
- **CSP**：仍未启用。工作台依赖内联脚本（主题初始化）与 `style.css` 里的内联样式，
  CSP 需要配合 nonce/hash 才能不打断渲染，属于单独一轮的工作。
