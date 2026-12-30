# 性能优化、按量带宽治理与运维防踩坑手册

> 对应任务卡：`docs/MASTER-PLAN.md` §4 **Stage P1（P1-1 ~ P1-3）** 与 **Stage P2（P2-1 ~ P2-3）**。
> 适用范围：生产主机 `43.172.117.125`（腾讯云美西按量计费）、Nginx 站点配置、自托管 Supabase 与前端 `liorvix-web`。

---

## 1. 架构与缓存策略总览

| 资源类型 | 典型路径 | `Cache-Control` | 压缩 / 代理规则 |
| --- | --- | --- | --- |
| **HTML 文档** | `/`、`/app`、`/login`、`/about`、`/*.html` | `no-store, no-cache, must-revalidate` | Nginx 直出 + gzip |
| **运行时配置** | `/config.js`、`/api/auth/config` | `no-store`（绝不可缓存） | `/api/auth/config` 反代 Next `:5000` |
| **带 `?v=` 的代码资源** | `/style.css?v=...`、`/js/*.js?v=...`、`/assets/fonts/fonts.css?v=...` | `public, max-age=31536000, immutable` | Nginx 直出 + gzip（通过 `map $arg_v` 判定） |
| **无 `?v=` 的代码资源** | 遗漏版本戳的 `.js` / `.css` | `public, max-age=0, must-revalidate` | ETag 协商 `304`（0 响应体，防旧代码残留） |
| **字体与品牌静态资源** | `/assets/fonts/*.woff2`、`/assets/*` | `public, max-age=2592000`（字体附 `immutable`） | Nginx 直出（`font/woff2`） |
| **AI Mock VAD 模型（41 MB）** | `/vad/*.wasm`、`/vad/*.onnx` | `public, max-age=2592000, immutable` | 反代 Next `:5000` + **`application/wasm` gzip** |
| **公司 Logo（同域反代）** | `/media/logos/*` | `public, max-age=2592000, immutable` | Nginx 反代 `127.0.0.1:5100/.../company-logos/` |
| **公司 Logo（Supabase 直链）** | `supabase.liorvix.com/storage/v1/object/public/risingpath-assets/company-logos/*` | `public, max-age=2592000` | 仅限 `company-logos/`，不触碰头像与私有简历桶 |
| **普通 JSON API** | `/api/jobs*`、`/api/account/*` 等 | 由上游决定（`proxy_cache off`） | `proxy_buffering on` + gzip（level 6） |
| **流式 SSE / 实时语音 WS** | `/api/interview/chat|summary`、`/api/ai/optimize`、`/ws/interview/*` | 不缓存 | **`gzip off; proxy_buffering off;`** |

---

## 2. 八大高频易踩坑（上线 / 改代码 / 运维必读）

### 坑 1：改了前端 JS / CSS 却忘了改 `?v=` 版本号（最高频！）

- **现象**：线上代码已部署，自己无痕窗口看是新的，但老用户浏览器里还是旧逻辑或样式错乱。
- **根因**：带 `?v=` 的代码资源已开启 **1 年 `immutable` 强缓存**，浏览器在 1 年内不会再询问服务器该 URL 是否更新；只有 HTML（`no-store`）里的 `?v=` 变了才会拉新文件。
- **正确做法**：
  1. 改了任意 `liorvix-web/js/*.js`、`style.css`、`about.css`、`about.js`、`bridge.js` 或 `assets/fonts/fonts.css`，**必须同步更新对应 `?v=` 版本戳**（如 `?v=20261226-1`）。
  2. 在 `liorvix-web/index.html` 中，同一个 JS 文件可能同时出现在 **`<script type="importmap">`**、**`<link rel="modulepreload">`** 和 **`<script type="module">`** 三处，**必须全部同步修改**，否则浏览器会下载两份或命中旧缓存！
  3. **新增任意 `js/*.js` 模块**时，必须把它登记进 `index.html` 的 `importmap`（带 `?v=`），否则虽然能走无 `?v=` 的 `304` 协商不出错，但每次刷新都会多一次跨洋 RTT。
  4. 懒加载词典（`locales/ats.js`、`locales/mock.js`）的版本戳定义在 `liorvix-web/js/lazy-modules.js` 的 `LOCALE_URLS`，改了这两个词典也要顺手改那里和 `lazy-modules.js` 本身在 `index.html` 的 `?v=`。
- **验证**：部署后浏览器或 `curl` 检查新 `?v=` 返回 `200` + `immutable`，旧版本不再出现在 HTML 源码中。

---

### 坑 2：未来把 Supabase 拆到独立服务器时，忘了删 `/etc/hosts` 本机回环

- **现象**：把自托管 Supabase 迁到新机器、改完 DNS 后，用户浏览器正常，但 `liorvix.service`（Next.js）和后台 Python 同步脚本全部报 502 / 连接拒绝 / 数据停更。
- **根因**：为彻底消除服务器自访自公网 EIP 回环流量（原先每天白烧 ~3.5 GB / 占总流量 95%+），生产机 `/etc/hosts` 写入了：
  ```text
  127.0.0.1 supabase.liorvix.com liorvix.com www.liorvix.com
  ```
  该配置只影响本机出站，不影响外部访客和 Certbot 证书续期；但只要 Supabase 迁走，本机还会死连 `127.0.0.1`。
- **正确做法**：拆库/迁机切换 DNS 之前，务必先从生产机 `/etc/hosts` 删除 `supabase.liorvix.com` 映射，并用 `getent hosts supabase.liorvix.com` 确认已指向新机器 IP。

---

### 坑 3：Nginx 配置三大“静默失效”暗坑

1. **`add_header` 整层覆盖坑**：
   - 在 `location` 块中只要写了任意一条 `add_header`（如单独加 `Cache-Control`），该 `location` 就**不再继承** `server` 块里的所有 `add_header`（安全头会全部丢失，导致 `preflight.mjs` 或安全扫描失败）。
   - **铁律**：凡在 `location` 里写 `add_header`，必须把 6 条安全头（`X-Content-Type-Options`、`X-Frame-Options`、`Referrer-Policy`、`Permissions-Policy`、`Cross-Origin-Opener-Policy`、`Strict-Transport-Security`）一并补全。
2. **`proxy_hide_header` 整层覆盖坑**：
   - 同样，在反代 `location`（如 `/vad/`、`/api/auth/config`、`/media/logos/`）中只要写了 `proxy_hide_header Cache-Control;`，该 `location` 就**不再继承** `server` 块里的 5 条 `proxy_hide_header`（上游安全头会被重复放出来，导致响应里出现两条 `X-Content-Type-Options` / `X-Frame-Options`）。
   - **铁律**：凡在反代 `location` 里写 `proxy_hide_header`，必须把 5 条安全头的 `proxy_hide_header` 一起写上。
3. **`gzip on;` 重复声明 & 异步 reload 坑**：
   - `/etc/nginx/nginx.conf` 第 46 行已有 `gzip on;`，`/etc/nginx/conf.d/liorvix-gzip.conf` **禁止再写 `gzip on;`**，否则 `nginx -t` 直接失败。
   - `sudo systemctl reload nginx` 是异步切换 worker；自动化脚本里 `reload` 后至少 `sleep 1` 再用 `curl` 验证响应头，避免命中正在排空的旧 worker 误判配置未生效。

---

### 坑 4：严禁错误扩大缓存或压缩范围的 4 条红线

- **SSE 路由**（`/api/interview/chat`、`/api/interview/summary`、`/api/ai/optimize`）：必须维持 `gzip off; proxy_buffering off; proxy_cache off;`，否则打字机流式输出会被攒成一大块甚至超时。
- **鉴权配置**（`/api/auth/config`、`/config.js`）：必须 `no-store`，切环境或轮换 key 必须立即生效。
- **HTML 页面**（`/`、`/app`、`/login`、`/about`）：必须 `no-store`，它是所有 `?v=` 静态资源即时生效的总开关。
- **Supabase 对象存储**：30 天强缓存**只允许**作用于 `risingpath-assets/company-logos/`，**严禁**扩到整个 `/storage/v1/object/public/`（避免用户头像更新不生效）或 `/storage/v1/object/authenticated|sign/`（私有简历桶绝不能 `public` 缓存）。

---

### 坑 5：同域 `/media/logos/` 反代严禁修改数据库原始 `logo_url`

- **设计原则**：数据库 `companies.logo_url` 始终保留权威地址 `https://supabase.liorvix.com/storage/v1/object/public/risingpath-assets/company-logos/...`；仅在前端展示层（`ui.js` 的 `sameOriginLogoUrl` 与 `home.html` 的 `sameOriginLogo`）判断当前域名为 `liorvix.com` / `www.liorvix.com` 时重写为 `/media/logos/...`，并把原 Supabase URL 自动放入 `data-fb` 作为 `onerror` 兜底。
- **为什么不能改库**：
  1. 本地开发（`127.0.0.1:5300` / Playwright Mock）没有 Nginx `/media/logos/`，不改库可保证本地零 404。
  2. 后台 `/admin` 与外部数据导出仍拿到完整可用 URL。
  3. 未来迁移公司 Logo 到腾讯云 COS / Cloudflare R2 + CDN 时，只需删掉前端重写函数和 Nginx 这一段，零数据迁移。

---

### 坑 6：工作台按需懒加载（`lazy-modules.js`）的 3 条接线纪律

1. **核心看岗文件禁止静态 import 高阶模块**：
   - `main.js`、`events.js`、`ui.js`、`jobs.js`、`detail.js`、`company-page.js`、`me.js`、`me-upload.js`、`jobs-recommend.js`、`queue.js` 等核心启动文件**禁止出现** `import ... from './ats*.js'`、`./mock*.js` 或 `./resume*.js'`（哪怕只引一个小工具函数，也会把整棵 20+ 文件依赖树拖回冷启动！）。
   - 全部统一通过 `js/lazy-modules.js` 的 `loadAts()` / `loadMock()` / `loadResume()`（异步按需）或 `peekAts()` / `peekMock()` / `peekResume()`（已加载时零开销同步调用）访问。
2. **三语词典归属边界**：
   - `js/locales/ats.js`（473 键）与 `js/locales/mock.js`（482 键）由 `lazy-modules.js` 按需加载。**新增 key 时，不要把 `#jobs`/`#me`/顶栏/侧栏用的公共文案塞进 `ats.js` 或 `mock.js`**，应放到 `common.js` 或 `jobs.js`。
   - `js/locales/resume.js` 包含 `#me` 个人中心词条（手机端也使用），**必须保留在 `index.html` 首屏加载**。
   - `js/i18n.js` 的 `applyDom()` 必须保留 `hasKey(key)` 检查，否则懒加载词典未到达前会把隐藏 DOM 覆写成裸 key。
3. **手机端禁止静默预加载**：
   - 手机端（`≤ 900px`）已定位纯看岗，关闭 ATS / Diag / Mock / Resume，严禁在手机端预拉高阶模块或调用 `ensureAtsHistory` / `ensureMockHistory`；桌面端仅通过侧栏 `pointerenter` / `focusin` 轻预热，不浪费只看岗用户的带宽。

---

### 坑 7：字体与静态资源体积红线

- 全站字体已统一为 `.woff2`（`assets/fonts/*.woff2`，总计 208 KB），Nginx `/etc/nginx/mime.types` 原生返回 `font/woff2`。
- 禁止再引入未压缩 `.ttf` / `.otf` 或在 `/app` 首屏静态挂第三方大脚本（如 `altcha.min.js` 已在 `/app` 改为打开 `#authMask` 且 `captchaEnabled=true` 时由 `auth-modal.js` 动态加载；`/login` 保持预加载）。

---

### 坑 8：按量计费带宽日常巡检与应急回滚

#### 日常巡检命令（在生产机 `43.172.117.125` 执行）

```bash
# 1. 核验是否 0 公网自访回环（期望 43.172.117.125 为 0）
sudo awk '{ip[$1]+=$10; cnt[$1]++} END {for (i in ip) printf "%-18s %8d reqs  %8.2f MB\n", i, cnt[i], ip[i]/1048576}' /var/log/nginx/supabase.access.log | sort -k4 -rn | head -n 10

# 2. 核验当日公网访问 Top 消耗路径与高频单 IP（及时发现爬虫）
sudo awk '{p=$7; sub(/\?.*/,"",p); b[p]+=$10; c[p]++} END {for (k in b) printf "%8.2f MB  %7d reqs  %s\n", b[k]/1048576, c[k], k}' /var/log/nginx/access.log | sort -rn | head -n 15
sudo awk '{b[$1]+=$10; c[$1]++} END {for (k in b) printf "%8.2f MB  %7d reqs  %s\n", b[k]/1048576, c[k], k}' /var/log/nginx/access.log | sort -rn | head -n 10

# 3. 核验 TCP BBR 与关键缓存头
sysctl net.core.default_qdisc net.ipv4.tcp_congestion_control
for u in "https://liorvix.com/" "https://liorvix.com/style.css?v=test" "https://liorvix.com/vad/ort-wasm-simd-threaded.wasm" "https://liorvix.com/media/logos/everpure-1686.png"; do
  echo "--- $u ---"
  curl -sSI -H "Accept-Encoding: gzip" "$u" | grep -iE '^(HTTP/|cache-control:|content-encoding:|content-type:|x-content-type-options:)'
done
```

#### 一键回滚清单（按模块独立回滚，互不影响）

| 模块 | 备份位置 / 回滚命令 |
| --- | --- |
| **Nginx 主站配置** | `sudo cp -a /etc/nginx/sites-available/liorvix.bak-20261225 /etc/nginx/sites-available/liorvix && sudo nginx -t && sudo systemctl reload nginx`（仅回退 P2 `/media/logos/` 用 `.bak-p2-20261225`） |
| **Nginx Supabase 配置** | `sudo cp -a /etc/nginx/sites-available/supabase.liorvix.com.conf.bak-20261225 /etc/nginx/sites-available/supabase.liorvix.com.conf && sudo nginx -t && sudo systemctl reload nginx` |
| **Nginx gzip 配置** | `sudo cp -a /etc/nginx/conf.d/liorvix-gzip.conf.bak-20261225 /etc/nginx/conf.d/liorvix-gzip.conf && sudo nginx -t && sudo systemctl reload nginx` |
| **Cloudflare 真实 IP 还原** | `sudo rm -f /etc/nginx/conf.d/cloudflare-realip.conf && sudo nginx -t && sudo systemctl reload nginx`（源文件留档在 `deploy/nginx/cloudflare-realip.conf`） |
| **Cloudflare 源站防绕过锁死** | `sudo cp -a /etc/nginx/sites-available/liorvix.bak-p3-2-20261230 /etc/nginx/sites-available/liorvix && sudo rm -f /etc/nginx/conf.d/cloudflare-origin-allow.conf /etc/nginx/snippets/liorvix-cf-only.conf && sudo nginx -t && sudo systemctl reload nginx` |
| **`/etc/hosts` 回环** | `sudo cp -a /etc/hosts.bak-20261225 /etc/hosts` |
| **TCP BBR** | `sudo rm -f /etc/sysctl.d/99-liorvix-bbr.conf /etc/modules-load.d/bbr.conf && sudo sysctl -w net.core.default_qdisc=fq_codel net.ipv4.tcp_congestion_control=cubic` |
| **前端 `/opt/liorvix-web`** | `sudo git -c safe.directory=/opt/liorvix-web -C /opt/liorvix-web reset --hard <commit> && sudo chown -R www-data:www-data /opt/liorvix-web` |
