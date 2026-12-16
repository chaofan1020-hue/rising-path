# 本地测试环境（可写 · 全真模拟上线后的功能）

> 目标：在本机用 Docker 跑一套**与生产同版本的自托管 Supabase**，把上线后的功能完整走一遍——
> 注册 / 邮箱验证码、上传简历、AI 选岗、ATS 优化与保存、AI Mock 面试、后台写操作——而且**绝不碰生产库**。
> 任务卡：[MASTER-PLAN.md](MASTER-PLAN.md) §4 **S7-2**。只读看数据请用 [local-dev.md](local-dev.md) 的只读模式。

---

## 1. 两种本地模式，互不污染

| | 只读模式（看 UI、看真实数据） | **测试模式（全真写链路）** |
| --- | --- | --- |
| 启动 | `pwsh -File scripts/dev-local.ps1` | `pwsh -File scripts/dev-test.ps1` |
| 配置文件 | `.env.local` | `.env.test.local` |
| 数据源 | 生产库，经 `127.0.0.1:5439` 只读代理 | 本机 Docker 测试栈，`http://127.0.0.1:5440` |
| 写操作 | 全部被代理拦截（403 `LOCAL_DEV_READ_ONLY`） | 全部可写 |
| 邮件 | 不发信 | 全部落到本机 Mailpit 收件箱 |

两套模式靠 `NODE_ENV` 隔离：测试模式用 `NODE_ENV=test` 启动，Next 只加载 `.env.test.local`，
**不会读取 `.env.local`**（那里是经只读代理的生产凭据）。

---

## 2. 测试栈的组成

```text
浏览器 http://127.0.0.1:5300（liorvix-web）
  ├─ /api/*  /admin/*  /_next/*  /ws/interview/*  ──▶ 后端 5200（NODE_ENV=test，读 .env.test.local）
  └─ 登录相关的浏览器直连（刷新 token / OAuth 跳转）──────────────┐
                                                                  ▼
后端 5200 ──▶ http://127.0.0.1:5440  gateway（nginx，复刻 deploy/nginx/supabase.conf）
                 ├─ /auth/v1/*        → GoTrue        v2.197.0     注册 / 验证码 / 会话
                 ├─ /rest/v1/*        → PostgREST     v14.18       业务表与 RPC
                 ├─ /storage/v1/*     → storage-api   v1.89.12 + imgproxy v4.0.21
                 └─ /auth-templates/* → deploy/supabase/templates（只读）
              数据库 supabase/postgres 17.6.1.136 → 127.0.0.1:55433（5432 被本机 PostgreSQL 占用，见 §8）
               Mailpit：SMTP 1025，收件箱界面 127.0.0.1:8025
```

### 与生产保持一致的部分

- **镜像**：`deploy/supabase/docker-compose.yml` 里的 5 个核心服务，版本 pin 完全相同。
  `public.ecr.aws` 上的镜像与 Docker Hub 同名 tag 的 manifest digest 逐个比对一致（2026-12-14），
  国内可直连，所以 `.env.example` 默认用它。
- **环境变量**：GoTrue / PostgREST / storage-api / imgproxy 逐条对齐，语义不变。
- **角色引导**：直接执行生产的 `deploy/supabase/bootstrap/10-liorvix-roles.sh`。
- **迁移**：`supabase/migrations/`（0001–0188）从零重放，用的是 `scripts/migrate-supabase.ts`。
- **邮件模板 / CORS 预检片段**：只读挂载生产的同一份文件。

### 与生产刻意的差异

| 差异 | 原因 |
| --- | --- |
| 容器、网络、数据卷全部带 `test` 字样 | 与生产彻底隔离 |
| 所有端口只绑 `127.0.0.1` | 本机以外访问不到 |
| 数据用 named volume，不绑 `/data` | `reset` 一条命令清空重建 |
| Postgres 内存参数缩小（`shared_buffers` 1GB） | 开发机够用 |
| 新增 `gateway`（nginx）和 `mailpit` | 生产由宿主 nginx 做路径转发、Brevo 发真实邮件 |
| 不配真实 SMTP / OAuth 密钥 | 邮件只进本机收件箱；OAuth 需要时在 `.env` 里填 |

---

## 3. 首次安装（新机器，只做一次）

```powershell
# 1) 下载安装包（国内需要代理），例如：
curl.exe -L -x http://127.0.0.1:7897 -o "$env:TEMP\Docker Desktop Installer.exe" `
  "https://desktop.docker.com/win/main/amd64/247973/Docker%20Desktop%20Installer.exe"

# 2) 启用 WSL2 + 装 WSL 本体 + 静默安装 Docker Desktop（弹 UAC；数据盘默认放 D:\Docker\wsl）
#    -Proxy 用来下载 WSL 的 MSI：wsl --install 的默认下载源在国内经常不通
pwsh -File scripts/test-env/install-docker-desktop.ps1 `
  -InstallerPath "$env:TEMP\Docker Desktop Installer.exe" `
  -ExpectedSha256 2316010b90643b9b762b57bb3b1711994a1b508478513d24cb63d6b24a9e2862 `
  -Proxy http://127.0.0.1:7897

# 3) 重启电脑，然后打开 Docker Desktop，等左下角引擎显示运行中

# 4) 一键启动（首次会拉取镜像并重放全部迁移）
pwsh -File scripts/dev-test.ps1
```

`-ExpectedSha256` 是 winget 清单里的校验值（版本 4.102.0）；版本变了以 `winget show Docker.DockerDesktop` 为准。
脚本会先确认 WSL 本体（Store 应用包或 MSI）真的装上了，没装上就改从 GitHub Releases 下载 MSI，
并校验它的 Microsoft 签名后才安装。只补 WSL 时可加 `-SkipDocker`。

---

## 4. 日常命令

| 命令 | 作用 |
| --- | --- |
| `pwsh -File scripts/dev-test.ps1` | 一键：测试栈就绪 → 后端 5200 → 前端 5300。`-NoUp` 跳过自检，`-NoWeb` 只起后端 |
| `node scripts/test-env/test-env.mjs up` | 起栈 → 角色引导 → 迁移 → 写环境标记 → 自检。幂等，失败后重跑从断点继续 |
| `node scripts/test-env/test-env.mjs doctor` | 自检，只读不写。`-v` 额外打印关键角色的权限矩阵 |
| `node scripts/test-env/test-env.mjs status` | 容器状态 |
| `node scripts/test-env/test-env.mjs stop` | 停容器，保留数据（下次 `up` 秒起） |
| `node scripts/test-env/test-env.mjs down` | 删容器与网络，保留数据卷 |
| `node scripts/test-env/test-env.mjs reset` | 清空数据卷并重新引导（全新空库，需确认） |
| `node scripts/test-env/test-env.mjs seed` | 写入一批本地岗位种子（只写测试库，可重复执行，刷新同一批）。`reset` 之后岗位板是空的，先跑这个 |
| `node scripts/test-env/test-env.mjs setup` | 只生成配置：`deploy/supabase-test/.env` 与 `.env.test.local`。`--force` 重新生成（会换掉后台初始密码） |
| `node scripts/test-env/test-env.mjs up --studio` | 额外启动 Supabase Studio（`127.0.0.1:5102`，可选） |
| `node scripts/test-env/smoke.mjs` | 真实写链路冒烟（10 步，见 §10）。`--skip-ai` 跳过消耗 AI 配额的三步 |
| `node scripts/test-env/verify-ats-route.mjs` | ATS diagnose / score / export / 历史分页的接口级验证（需测试栈后端在 5201） |
| `node scripts/test-env/run-ats-browser-e2e.mjs`（`pnpm test:ats-browser-e2e`） | 真实浏览器 + 真实登录会话的 ATS E2E：自起 5201 / 5301，建一次性用户 + 已确认简历，走真实 `/login` → `#v-ats` → 诊断，结束自动清理；5201 / 5301 需空闲 |

以上命令也可以写成 `pnpm test:env <子命令>`。

**`setup` 做了什么**：用 `scripts/migrate/generate-selfhost-secrets.mjs` 生成 JWT 密钥、数据库口令、
anon / service_role key，再按 `.env.test.example` 渲染出 `.env.test.local`，并把 `.env.local` 里的
AI 与岗位 feed 凭据（`AI_ / DASHSCOPE_ / ALIBABA_ / CARTESIA_ / TTS_ / JOBS_FEED_` 前缀）原样带过来。
两个文件都在 `.gitignore` 里。

---

## 5. 打开哪里、用什么账号

| 入口 | 地址 | 说明 |
| --- | --- | --- |
| 工作台（新前端） | <http://127.0.0.1:5300> | 岗位、简历、AI 选岗、ATS、AI Mock |
| 登录 / 注册 | <http://127.0.0.1:5300/login> | 新前端自建登录页，直接走 `/api/auth/*`，不再反代旧站 `/login` |
| 管理后台 | <http://127.0.0.1:5300/admin> | 新后台，经前端同域反代到后端的 `/admin` |
| 收件箱 | <http://127.0.0.1:8025> | 注册验证码、登录验证码、后台登录验证码都在这里 |
| 后端 API | <http://127.0.0.1:5200> | 只提供 `/api/*`、`/admin/*`、`/auth/callback`；**不要直接打开 5200 的旧页面** |

- **普通用户**：工作台里用任意邮箱注册，验证码去收件箱取。没有真实邮件发出。
  注册邮件只发 6 位验证码、不带确认链接（2026-12-14 起）；OAuth 回跳仍指向 5300
  （`AUTH_SITE_URL` 与 GoTrue `SITE_URL`），不会落回旧站。
- **管理员**：首次用共享密码登录，密码在 `.env.test.local` 的 `ADMIN_BOOTSTRAP_PASSWORD`。
  登录后在「账号管理」添加管理员邮箱（第一个自动成为超管），之后用邮箱验证码登录——
  这一步会真实写入 `admin_users` 与 `admin_sessions`。建好超管后共享密码入口自动失效（与线上一致）。

---

## 6. 岗位数据

**测试库刚从迁移回放出来时没有任何岗位**——迁移只建表、写分类与国家表，不带岗位数据。
所以刚 `up` / `reset` 完打开工作台，岗位板、AI 选岗看到的都是空列表，这是数据问题，不是前端坏了。

### 6.1 本地种子（默认做法）

```powershell
node scripts/test-env/test-env.mjs seed     # 或 pnpm test:env seed
```

写入 27 条可筛选的岗位 + 10 家公司，覆盖美国 / 英国 / 加拿大 / 新加坡 / 香港 / 澳大利亚，
三种招聘类型（实习 / 校招 / 社招）与常见方向（SDE / ML/AI / Data / PM / Quant / Finance / Risk / Consulting / MKT / IBD）。
所有行都带 `source_system = 'local_seed'`，重复执行只删写这一批，不影响冒烟或同步回来的数据；
脚本写库前会校验环境标记 `liorvix_environment = 'test'`，不会写到生产库。岗位链接指向 `example.com`，
岗位内容是为了把界面和筛选跑起来，不是真实招聘信息。

`scripts/dev-test.ps1` 启动时会自动跑一次 `seed --if-empty`：库里一条在架岗位都没有才写种子，
已有岗位则跳过——所以 `reset` 之后直接启动也能看到岗位板，不需要记命令。

### 6.2 从正式 feed 同步（需要真实数据时）

来源是正式的采集 feed（只读），写入只发生在测试库：

```powershell
# 同步 1 页（页大小取 .env.test.local 的 JOBS_FEED_PAGE_SIZE）
$env:DOTENV_CONFIG_PATH='.env.test.local'
pnpm exec tsx scripts/sync-jobs-feed.ts --mode=incremental --max-pages=1
```

要完整库就重复执行（游标会接着上次的位置），或在 `.env.test.local` 里把 `JOBS_AUTO_WORKER` 打开。
注意：worker 打开后会持续拉取并调用上游接口 / LLM 抽取（计费），默认是关的。

---

## 7. 与生产的边界（重要）

测试模式做了三层防护，任何一层不过都不会启动：

1. **框架层**：`NODE_ENV=test` 时 Next 不加载 `.env.local`，生产凭据进不了测试进程。
2. **启动器层**：`scripts/dev-test.ps1` 读取 `.env.test.local`，`SUPABASE_URL` 或 `SUPABASE_DB_URL`
   不是本机回环地址、或指向只读代理端口 5439、或缺必填项，直接拒绝启动。
3. **数据库层**：引导完成时在测试库里写入环境标记 `public.liorvix_environment.env = 'test'`。
   `scripts/test-env/lib/db.mjs` 的 `assertTestDatabase()` 可以给任何写库脚本调用。

另外三条必须知道的限制：

- **有些运维脚本永远指向生产**，不要在测试流程里运行：写死读取 `.env.production.local` 且 `override: true` 的
  （`backfill-feed-posted-at`、`backfill-linkedin-location-source`、`audit-all-company-feed-gaps`、`close-jpmorgan-confirmed-history` 等），
  以及无视 `SUPABASE_URL`、直接写 `UPSTREAM_SUPABASE_URL` 的（`close-confirmed-dead-jobs`、`replay-job-close-events`、
  `jd-grounded-extraction`、`company-logos`、`company-profiles`、`company-profile-enrich`）。
- **回填类脚本默认拒写 loopback 目标**（当初为了防止误写只读代理）。它们在测试栈上会被自己的保护拦下，
  需要时用脚本自带的 `--allow-local` / `--allow-loopback`，或后续单独立卡改成识别环境标记。
- **AI 调用是真实计费的**：`.env.test.local` 带的是真实 DashScope / Cartesia 凭据。只想跑通流程不看效果时，
  把 `AI_PROVIDER` 相关 key 留空即可（AI 功能会报错，其余不受影响）。

---

## 8. 与线上的已知差异

| 差异 | 影响 |
| --- | --- |
| `NODE_ENV=test` | `/login` 页上那个仅开发环境显示的按钮不出现；其余行为与 dev 一致 |
| 积分扣费 | 库里 `platform_settings.credits_enforced` 优先于环境变量，迁移 0071 默认写 `false`。要演练扣费 / 402，先在后台「系统设置」打开 |
| 限流 | dev / test 模式默认不限流。要演练限流把 `AUTH_DEV_RATE_LIMITS` 设为 `true` |
| OAuth | 默认关闭。要联调：在 GitHub / Google 建测试用 OAuth App，回调填 `http://127.0.0.1:5440/auth/v1/callback`，填进 `deploy/supabase-test/.env` 并把 `*_ENABLED` 改成 `true`，然后 `test-env.mjs up` |
| HTTPS 与外网 | 本地是 http，麦克风 / 摄像头只在 `localhost` 下可用，手机测不了。需要外网 HTTPS 的预发环境要另立卡（VPS） |
| 迁移重放 | 187 个迁移（0001–0188，含 0148 兼容补列）从零重放已实测全绿；编号重复（0008、0021、0025、0034、0038、0039 各两个）与空缺按文件名排序，不造成问题 |
| 数据库端口 | 本机 5432 已被 `postgresql-x64-17`（项目本地库）占用，测试栈默认改到 **55433**（`deploy/supabase-test/.env` 的 `DB_PORT`）。这一项是本机覆盖，模板里仍是 5432 |

---

## 9. 排障

| 现象 | 处理 |
| --- | --- |
| `Docker 引擎没有在运行` | 打开 Docker Desktop，等引擎启动完成；首次启动若弹出协议 / 登录页，同意协议即可跳过登录 |
| `找不到 docker 命令` | 新开的终端才会刷新 PATH；或直接用 `C:\Program Files\Docker\Docker\resources\bin\docker.exe` |
| 拉镜像超时 | Docker Hub 在国内直连不通。`deploy/supabase-test/.env` 里 supabase / nginx 已指向可直连的 `public.ecr.aws`；`postgrest` 与 `imgproxy` 仍在 Docker Hub，需要在 Docker Desktop → Settings → Resources → Proxies 里让 Docker 走本机代理，或把 `IMAGE_REST` / `IMAGE_IMGPROXY` 换成可用的镜像源 |
| `port is already allocated` | 5432 / 5440 / 8025 被占用。改 `deploy/supabase-test/.env` 的 `DB_PORT` / `GATEWAY_PORT` / `MAILPIT_UI_PORT`，然后 `setup --force` 同步到 `.env.test.local` |
| 迁移中途失败 | 看报错停在哪个文件。修复后重跑 `test-env.mjs up`，已登记的会跳过 |
| 写操作 403 / `LOCAL_DEV_READ_ONLY` | 你连的是只读代理。检查是否误用了 `dev-local.ps1`，或 `.env.test.local` 的 `SUPABASE_URL` 是否指向 5439 |
| 页面报 `permission denied for table …` | 全新库的授权与生产（Cloud dump）不一致。运行 `test-env.mjs doctor -v` 看权限矩阵，把缺的部分补进 `scripts/test-env/lib/sql.mjs` |
| 想彻底重来 | `node scripts/test-env/test-env.mjs reset` |

---

## 10. 验证状态

截至 2026-12-14，**测试栈已在真机上完整跑通**（Docker Desktop 4.102.0 / Engine 29.10.1 / Compose v5.8.1，WSL 3.0.5.0）：

| 验收项 | 结果 |
| --- | --- |
| 镜像 | 7 个核心镜像（postgres / auth / storage / nginx / postgrest / imgproxy / mailpit）全部拉取成功；Docker Hub 直连不通，Docker Desktop 走系统代理（127.0.0.1:7897）可正常拉取 |
| 从零重放 | `reset --yes` 全新数据卷 → 187 个迁移全部登记、`结构验证通过`、环境标记 = `test` |
| `doctor` | **27 项全 PASS**（7 个容器、网关三个上游、邮件模板、Mailpit、迁移 187、两个 bucket、简历桶 4 条策略、关键角色权限、`.env.test.local` 五项隔离检查） |
| 真实写链路 | `smoke.mjs` **10/10 通过**：注册（6 位验证码）→ 验证码登录 → 上传简历 → 后台解析（AI，18s）→ 分层确认 → 岗位种子 + 收藏 → ATS 优化并保存（AI，75–120s）→ AI Mock 开场 + 作答（`interview_sessions` 3 条消息）→ 后台共享密码建超管 → 后台验证码登录再写一个管理员账号 |
| 一键启动 | `scripts/dev-test.ps1` 起 5200 + 5300；`/api/auth/config` 经 5200 与 5300 同域代理都返回 200，5300 首页 200 |
| 入口收敛 | 5300 工作台 / `5300/login` / `5300/admin` 均 200；5200 只提供 API，不再作为页面入口 |
| 岗位种子 | `test-env.mjs seed` 写入 27 条岗位 + 10 家公司；headless Chromium 打开 `5300/app` 实测渲染 27 张卡片、筛选项与「今日新增」正常，无 console 错误 |
| 静态检查 | `pnpm run validate`（`tsc` + `eslint . --quiet`）通过 |

### 10.1 实测中发现并修掉的问题（都是「只在全新库/全新环境才暴露」的）

1. **镜像自带的数据库初始化被跳过**：`supabase/postgres` 的入口脚本只在数据目录为空时执行 `migrate.sh`，
   而它用 `POSTGRES_HOST`（生产配的是 `0.0.0.0`）连库，连不上 → postgres 角色、`auth.users`、`supabase_auth_admin`
   的 `search_path` 全都没建。现在 `test-env.mjs up` 会显式用 unix socket 补跑一次（`ensureImageInit`）。
2. **角色口令没对齐**：官方初始化建出全部角色但不带口令，而旧逻辑「角色齐全就跳过 bootstrap」，
   导致 GoTrue / PostgREST / storage 全部 SASL 认证失败。现在每次 `up` 都执行生产的
   `10-liorvix-roles.sh`（幂等，只对齐口令与授权），并顺手修掉它 `select rolsuper` 的 SQL 笔误。
3. **网关 DNS 缓存**：nginx 只在启动时解析 `proxy_pass` 的主机名，auth 容器重建换 IP 后就 502。
   现在 `gateway/default.conf` 用 Docker 内嵌 DNS（`resolver 127.0.0.11 valid=10s`）+ 变量形式 `proxy_pass`。
4. **健康检查缺失**：auth / storage 镜像没有 HEALTHCHECK，`compose --wait` 与 `depends_on: service_healthy`
   都用不了。已补 `/health`、`/status` 探针；PostgREST 是 distroless（没有 shell），只能按 running 验收。
5. **迁移的隐式事务**：一次性 `query(整个文件)` 会被包进隐式事务，0184 的 `CREATE INDEX CONCURRENTLY` 直接报错。
   `migrate-supabase.ts` 现在按 `psql -f` 的语义逐条执行（正确处理注释、引号、`$$` 函数体），并在失败时报出文件名与第几条语句。
6. **生产历史列缺失**：`experience_requirement` / `requirements_structured*` 只存在于生产库（Cloud dump），
   仓库里没有对应 DDL。新增 `0148_legacy_jobs_columns_compat.sql` 幂等补列（放在 0143 建 `jobs_v3` 之后、0163 之前）。
7. **视图重建顺序**：0176 的 `create or replace view` 在全新库上因列位置不同报
   `cannot change name of view column`。改成 drop + create（与 0161 的既有做法一致）。
8. **人工确认闸门**：0164 / 0165 用 `current_setting('liorvix.c6_confirm' / 'c6_drop_confirm')` 拦自动重放。
   `migrate-supabase.ts` 新增 `--set=name=value`（会话级 GUC），测试栈显式带上确认值；0165 另外需要
   `c6_drop_allow_empty=yes`（全新库的归档表本来就是空的）。
9. **序列属主**：`REASSIGN_PUBLIC_OWNER` 曾对挂表序列单独 `alter`，报 `cannot change owner of sequence`。
   现在只改独立序列，挂表序列由表的属主变更带过去；半完成状态由一次临时的属主往返修复。
10. **GoTrue 发信 `unencrypted connection`**：net/smtp 的 PlainAuth 只肯在 TLS 或 localhost 上发口令。
    Mailpit 没有 STARTTLS，所以测试栈把 `SMTP_USER` / `SMTP_PASS` 留空（不做 AUTH）；生产仍填 Brevo。
11. **ALTCHA 挑战形状**：`/api/auth/captcha` 返回的是 `{ parameters, signature }`，不是 `{ challenge }`；
    `smoke.mjs` 直接把它喂给 `solveChallenge`。
12. **qwen-turbo 限流**：本机实测 `qwen-turbo`（`ALIBABA_RESUME_MODEL`）返回 429 `limit_requests`，
    `qwen3.7-plus` 正常。`.env.test.local` 里把简历模型临时指到 `qwen3.7-plus` 后解析通过；
    换模型只影响测试环境，生产配置未改。

### 写冒烟脚本时已确认的接口事实

免得重新排查，先把读代码得到的事实记在这里（均为读代码所得，尚未在测试栈上实测）：

- **人机验证**：`GET /api/auth/captcha` 签发 ALTCHA 挑战（`altcha-lib` 2.5，PBKDF2/SHA-256，cost 4000），
  密钥默认由 `ADMIN_SESSION_SECRET` 派生。请求体字段名 `captchaToken`（也接受 `altcha` / `turnstileToken`）。
- **注册 / 登录（2026-12-14 更新）**：注册确认邮件（GoTrue `confirmation` 模板）**只发 6 位验证码、不带确认链接**：
  注册走 `POST /api/auth/register {email, password, username, captchaToken}` → 收件箱取 6 位码 →
  `POST /api/auth/signup/verify {email, token}` → `{session, user}`。重发走 `POST /api/auth/resend`，同样只发码；
  GoTrue 对同一邮箱有 60 秒发信冷却，冷却内请求返回 429 且提示「请等 N 秒后再试」。
  已确认用户改用 `POST /api/auth/otp` → `magic_link` 模板（6 位码 + 兜底链接）→
  `POST /api/auth/otp/verify {email, token}`；之后的请求带 `Authorization: Bearer <access_token>`。
- **限流**（仅生产或 `AUTH_DEV_RATE_LIMITS=true` 时生效）：OTP 每邮箱 15 分钟 3 次、每 IP 5 次，超限封 30 分钟；注册每 IP 每小时 5 次。
- **简历**：`POST /api/resume`（multipart，字段 `file`，≤10MB，校验文件头）→ `{resume}`；`processing_status` 从 `uploaded`
  开始，由后台 worker 异步解析。`PATCH /api/resume/[id]` 带 `confirm` 做分层确认，画像尚未生成时返回 409。
- **收藏**：`POST /api/favorites {job_id}` → 201。岗位必须已在测试库里，所以要先同步岗位。
- **后台**：`POST /api/admin/password {password}`（仅当库里没有启用的超管）→ 设置 `risingpath_admin_session` Cookie；
  `POST /api/admin/accounts {email, roleKey?}` 创建管理员，第一个强制为 `super_admin`，同时创建已验证的 auth 用户；
  正式会话走 `POST /api/admin/auth/otp` → `/verify`，成功后写 `admin_sessions`。写接口校验 `Origin`，
  非生产模式自动放行 `127.0.0.1:5300` / `localhost:5300` / `…:5200`。
- **浏览器会直连测试栈**：刷新 token、OAuth 跳转、改密码、`/auth/callback` 都从浏览器打到 `http://127.0.0.1:5440`，
  所以 GoTrue 的 `URI_ALLOW_LIST` 必须含 5200 / 5300 的裸 origin（`.env.example` 已配）。
