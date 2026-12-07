# workspace-app 部署手册（nginx / systemd / Docker）

把 `workspace-app/` 作为独立站点上线（示例域名 `app.liorvix.com`），旧 Next 站继续
提供 `/api`、`/login`。架构取舍、缓存与登录态分析见
[`docs/workspace-app-deploy.md`](../../docs/workspace-app-deploy.md)。

**生产必须同域反代。** 工作台的 Supabase 会话存在
`localStorage['liorvix.auth.session.v1']`，按 origin 隔离；把静态站放 CDN/对象存储、
让浏览器跨域直连 API（`Access-Control-Allow-Origin`）会导致「登录了但工作台还是 401」。
同域时不需要 CORS，也不需要 token 交接。

## 0. 产物清单

| 文件 | 用途 |
| --- | --- |
| [`nginx.conf`](./nginx.conf) | 站点 server 块：静态白名单 + `/api/`、`/login`、`/_next/` 反代；SSE、12m 上传、安全头、缓存、gzip、HTTPS 注释 |
| [`liorvix-workspace.service`](./liorvix-workspace.service) | systemd unit：`node server.mjs`，`Restart=always` + 加固 |
| [`../Dockerfile`](../Dockerfile) | `node:22-alpine` 镜像，非 root、`EXPOSE 5300`、`HEALTHCHECK /` |
| [`../.dockerignore`](../.dockerignore) | 构建上下文排除 `.env` / `.git` / `tmp` / `deploy` |
| [`../server.mjs`](../server.mjs) | 被部署的服务本体（零依赖，Node ≥ 20） |

## 1. 先选形态（二选一）

| | A. 单进程 node + nginx 反代 | B. nginx 直出静态（nginx.conf 默认） |
| --- | --- | --- |
| 静态文件 | `node server.mjs`（5300）读 `workspace-app`，自带白名单与缓存头 | nginx 直接读 `workspace-app`，白名单写在 nginx 里 |
| nginx 需要 | `location /` 反代到 5300（配置见 `nginx.conf` 末尾注释） | 默认形态，不需要 5300 |
| systemd / Docker | 需要 | 不需要（只跑旧 Next） |
| 适用 | 想用一套 Node 逻辑兜住白名单、不依赖 nginx 细节 | 不想多一个 Node 进程，静态交给 nginx |

两种形态都是同域；`/api`、`/login`、`/_next/` 都反代到旧 Next。切换方式见
`nginx.conf` 文件末尾的「备选：交给 server.mjs」注释块。

> `nginx.conf` 的 upstream 默认写 **5200（本地 dev）**；systemd unit 与
> `/etc/liorvix/workspace.env` 的 `API_ORIGIN` 默认写 **5000（生产 Next）**。
> 上线前把 nginx.conf 里那一行也改成 5000，三处保持同一个上游。

## 2. 前置

- Ubuntu 22.04+ / Debian 12+，有 `sudo`
- 域名 A/AAAA 记录指向本机
- 端口 80/443 可访问（证书签发要用 80）
- Node.js ≥ 20（建议 22 LTS）
- nginx ≥ 1.18（`http2 on;` 需要 ≥ 1.25.1；老版本见 `nginx.conf` 注释）
- 旧 Next 已在跑（`liorvix.service`，默认 `:5000`），否则 `/api` 会返回 502

## 3. 安装 Node 20+

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl gnupg
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
node -v        # v22.x
```

离线/不便加源时，用发行版自带的 `nodejs`（≥ 20 即可）或 nvm 装到 `/usr/local/bin`，
再把 unit 里的 `ExecStart` 改成 `command -v node` 的输出。

## 4. 放置目录

工作台和旧站同仓，目录约定 `/opt/liorvix`（与旧站 unit 一致），`workspace-app` 在仓库根下。

```bash
sudo mkdir -p /opt/liorvix
sudo chown "$USER" /opt/liorvix
git clone <仓库地址> /opt/liorvix
# 已有部署（旧站在此目录）则只需：
# cd /opt/liorvix && git pull --ff-only
sudo chown -R www-data:www-data /opt/liorvix/workspace-app
```

`workspace-app` 零依赖，**不需要 `pnpm install`、没有构建步骤**。Docker 方式见 §11。

## 5. 环境变量

```bash
sudo install -d -m 0755 /etc/liorvix
sudo tee /etc/liorvix/workspace.env >/dev/null <<'EOF'
NODE_ENV=production
HOST=127.0.0.1
PORT=5300
# 生产 Next：5000（liorvix.service）；本地 dev 是 5200
API_ORIGIN=http://127.0.0.1:5000
EOF
sudo chown root:root /etc/liorvix/workspace.env
sudo chmod 600 /etc/liorvix/workspace.env
```

- 该文件不会进 git（`.gitignore` 已忽略 `.env*`，且路径在 `/etc`）。
- `HOST` 保持 `127.0.0.1`：5300 只给 nginx 用。临时局域网调试才用 `0.0.0.0`。
- unit 里已内置同名默认值，环境文件只用来覆盖，不写也能启动。

## 6. systemd 启动（形态 A）

```bash
sudo install -m 0644 /opt/liorvix/workspace-app/deploy/liorvix-workspace.service \
  /etc/systemd/system/liorvix-workspace.service
sudo systemctl daemon-reload
sudo systemctl enable --now liorvix-workspace.service
sudo systemctl status liorvix-workspace.service --no-pager
```

直连验证（绕开 nginx）：

```bash
curl -fsS -o /dev/null -w 'workspace %{http_code}\n' http://127.0.0.1:5300/
journalctl -u liorvix-workspace.service -n 30 --no-pager   # 起不来时看这里
```

起不来时手工跑一次，报错会直接打印：

```bash
cd /opt/liorvix/workspace-app
sudo -u www-data sh -c 'set -a; . /etc/liorvix/workspace.env; exec node server.mjs'
```

> 端口被占（`EADDRINUSE`）通常是 systemd、Docker 和手工进程同时在跑 5300，只留一个。

## 7. nginx 配置

```bash
sudo cp /opt/liorvix/workspace-app/deploy/nginx.conf \
  /etc/nginx/sites-available/liorvix-app.conf
sudo ln -sf /etc/nginx/sites-available/liorvix-app.conf \
  /etc/nginx/sites-enabled/liorvix-app.conf
sudo cp /etc/nginx/sites-available/liorvix-app.conf \
  /etc/nginx/sites-available/liorvix-app.conf.bak     # 回滚用
sudoedit /etc/nginx/sites-available/liorvix-app.conf  # server_name、root、上游端口
sudo nginx -t && sudo systemctl reload nginx
```

必须按环境改的三处：

1. `server_name app.liorvix.com;` → 实际域名
2. `root /opt/liorvix/workspace-app;` → 实际目录
3. `upstream liorvix_next { server 127.0.0.1:5200; }` → 生产 Next 的 `5000`

证书（可选，签发后按 `nginx.conf` 里注释的 443 段放开）：

```bash
sudo apt-get install -y certbot python3-certbot-nginx
sudo certbot --nginx -d app.liorvix.com
sudo nginx -t && sudo systemctl reload nginx
```

> 形态 A（交给 5300）要按 `nginx.conf` 末尾注释：删掉 `root` 与静态白名单/兜底
> `location`，换成反代 `location /`；`/api`、`/login`、`/_next/` 三段保持不变。

## 8. 验证（5 条，可整段复制）

```bash
APP=https://app.liorvix.com     # 生产域名；形态 A 未配 nginx 时可先用 http://127.0.0.1:5300（形态 B 没有 5300）
```

```bash
# 1) 静态首页 200
curl -fsS -o /dev/null -w 'GET / -> %{http_code}\n' "$APP/"

# 2) HTML 不缓存（no-store）
curl -fsSI "$APP/" | grep -qi '^cache-control: no-store' && echo 'html no-store ok'

# 3) assets 缓存 1h
curl -fsSI "$APP/assets/favicon.svg" | grep -qi '^cache-control: public, max-age=3600' \
  && echo 'assets max-age=3600 ok'

# 4) API 反代通（旧 Next 在跑才有 200；502 说明上游/端口没对上）
curl -fsS -o /dev/null -w 'GET /api/jobs?limit=1 -> %{http_code}\n' "$APP/api/jobs?limit=1"

# 5) 登录页 + 服务状态
curl -fsS -o /dev/null -w 'GET /login -> %{http_code}\n' "$APP/login"
systemctl is-active liorvix-workspace.service
```

期望：`/`、`/api/jobs?limit=1`、`/login` 都是 200；两条 `grep` 都打印 ok；服务 `active`。
任一失败先看第 12 节排查。

## 9. 更新

```bash
cd /opt/liorvix
sudo git pull --ff-only
sudo chown -R www-data:www-data /opt/liorvix/workspace-app
sudo systemctl restart liorvix-workspace.service      # 形态 A 必须重启
sudo nginx -t && sudo systemctl reload nginx          # 只有 nginx.conf 改了才需要
```

静态文件原地替换、没有构建产物；5300 对 html/js/css 发 `no-store`，用户刷新即生效，
不存在「旧 HTML 配新 JS」的缓存问题。

## 10. 回滚

新站与旧站并列部署，回滚不动数据：

```bash
# 1) nginx 切回上一版（秒级）
sudo cp /etc/nginx/sites-available/liorvix-app.conf.bak \
        /etc/nginx/sites-available/liorvix-app.conf
sudo nginx -t && sudo systemctl reload nginx

# 2) 或直接摘掉新站点（访问回落旧站/404）
sudo rm -f /etc/nginx/sites-enabled/liorvix-app.conf
sudo nginx -t && sudo systemctl reload nginx

# 3) 停掉工作台服务（可选；形态 B 不需要）
sudo systemctl disable --now liorvix-workspace.service

# 4) 代码回滚（workspace-app 与旧站同仓，无构建步骤）
cd /opt/liorvix
sudo git checkout <上一个可用 sha> -- workspace-app
sudo chown -R www-data:www-data /opt/liorvix/workspace-app
sudo systemctl restart liorvix-workspace.service
```

回滚后确认旧站正常：`curl -fsS -o /dev/null -w '%{http_code}\n' https://liorvix.com/`。

## 11. Docker（可选，与 systemd 二选一）

构建上下文是 `workspace-app/` 本身（`Dockerfile` 就在里面）：

```bash
cd /opt/liorvix/workspace-app
docker build -t liorvix-workspace:local .
docker run -d --name liorvix-workspace \
  -p 127.0.0.1:5300:5300 \
  -e API_ORIGIN=http://host.docker.internal:5000 \
  --add-host=host.docker.internal:host-gateway \
  --restart unless-stopped \
  liorvix-workspace:local
curl -fsS -o /dev/null -w 'workspace %{http_code}\n' http://127.0.0.1:5300/
docker inspect --format '{{.State.Health.Status}}' liorvix-workspace   # healthy
```

- 容器里的 `127.0.0.1` 是容器自己，不能指向宿主上的 Next；Linux 用
  `--add-host=host.docker.internal:host-gateway`（上面已给），Next 也在 Docker 同一网络时
  直接写服务名，如 `-e API_ORIGIN=http://liorvix:5000`。
- 镜像以非 root 用户 `node` 运行，只读静态文件，不需要 volume。
- `-p 127.0.0.1:5300:5300` 表示只绑回环，对外仍由 nginx 负责。
- Docker 和 systemd 都占 5300，只能留一个。

## 12. 故障排查

| 现象 | 常见原因 | 处理 |
| --- | --- | --- |
| `/api` 返回 502 `api_unavailable` | `API_ORIGIN`/upstream 端口错，或旧 Next 没起 | `curl -sI http://127.0.0.1:5000/api/health`；对照 `systemctl status liorvix.service` |
| `/login` 白屏、Console 里 `/_next/*` 404 | 没反代 `/_next/` | 检查 `location ^~ /_next/` 是否被注释 |
| 面试回答最后一次性整段出现 | 中间层开了缓冲/压缩 | 确认 `/api/` 命中 `proxy_buffering off;`，且 `gzip_proxied off` |
| `502 upstream_timeout`（登录资源） | Next 无响应/很慢 | 看 Next 日志；这是 10s 空闲超时，不是总时长 |
| 5300 启动失败 `EADDRINUSE` | 多个进程抢端口 | `ss -ltnp '( sport = :5300 )'` 后只留一个 |
| 静态 403/404 | `root` 路径错，或访问白名单外文件 | 这是预期保护；检查 `root` 指向 `workspace-app` 目录 |
| 登录成功后仍 401 | 登录页与工作台不同域 | 必须同域反代；见 `docs/workspace-app-deploy.md` §4 |
| nginx `unknown directive "http2"` | nginx < 1.25.1 | 改成 `listen 443 ssl http2;` |

更完整的验收清单（登录回跳、OAuth、SSE、回滚）见
[`docs/workspace-app-deploy.md` §8](../../docs/workspace-app-deploy.md)。
