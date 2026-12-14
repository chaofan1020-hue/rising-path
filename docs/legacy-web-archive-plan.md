# 老前端归档方案（legacy web archive）

> 目标：让「旧 Next 站的前端页面」不再参与新前端开发、不再进入构建图、不再被 AI 默认检索命中；
> 同时**线上继续跑老代码不受影响**，需要复用的功能以「后端 API + lib」形式原地保留。
>
> 状态：**已执行（2026-12-14）**——92 个文件已移入 `archive/legacy-web/`，`ts-check` / `lint:build` /
> `next build` 三段全绿，旧用户路由已不在构建表内。执行记录见 §10。
> 盘点数据由 `scripts/archive-legacy-web.mjs`（默认 dry-run）静态反查得出，可随时重跑复核。

---

## 0. 结论（先看这三条）

1. **不是删，是「移出构建图 + 只读化」**：把 88 个「只被老页面引用」的文件从 `src/app`、`src/components`、`src/hooks`、`src/lib` 移到 `archive/legacy-web/`（另有 `src/app/page.tsx` 改为跳转桩），用 `git mv` 保留历史。文件仍在、历史仍在、随时可 `git checkout` 取回。
2. **先冻结线上，再动目录**。线上是「服务器 `git pull` + 现场 build」，归档提交一旦落在被部署的分支上，下一次部署就真的删干净了。所以第一步是把线上钉在一个不再跟随开发的分支/标签上（§2）。
3. **真正治「AI 弄混」的不是删代码，是边界**：`src/app/api/**`（服务端活性代码）与 `src/app/admin/**` 保留；`src/app/` 其余路由清空；`liorvix-web` 成为唯一 UI 出口。配套改 `AGENTS.md` + ESLint 限制 + `archive/` 顶部只读声明（§6）。

---

## 1. 为什么现在必然会混：三个「前端」同时存在

| 位置 | 是什么 | git 状态 | 在 `next build` 里？ |
| --- | --- | --- | --- |
| `src/app/**` | 旧 Next 站：除 api/admin/login 外还有 **34 个用户端路由**（jobs / resume / ai-match / optimize / mock-interview / dashboard / account / pricing / preview / showcase …） | **tracked** | ✅ 是 |
| `liorvix-web/**` | 新前端（原生 JS + 零依赖 server.mjs） | 独立 git 仓库，被根仓 `.gitignore:145` 忽略 | ❌ 否 |
| `new_front/**` | 设计稿：20+ 个 `liorvix-*.html` 原型 + 一批 `_pNN_*.py` 截图脚本 | **完全没进 git**，`.gitignore:128` 忽略 | ❌ 否 |

三处都有「首页 / 岗位列表 / 招聘详情 / 登录」这类同义命名，而且 `src/app/page.tsx` 至今还是 `export default HomePage`（直接复用旧 `home` 路由）。任何一次搜索 `jobs`、`page.tsx`、`home`，旧代码必然排在前面。`AGENTS.md` 里那条「新界面一律去 `liorvix-web`」是**约定**，不是**结构**——约定拦不住检索，结构才拦得住。

所以本方案的核心动作是让旧代码**物理离开构建图与默认检索路径**。

---

## 2. 硬约束：线上仍在跑老代码

线上部署链路（`scripts/production/deploy.sh`）：

```
git fetch --prune origin
git reset --hard origin/${DEPLOY_BRANCH}   # 默认 codex/ui-overlay-from-ui-change
pnpm run build
systemctl restart $SERVICE
```

即：**线上跑的就是某个分支的最新提交**。归档分支若被部署，线上页面立刻 404。因此顺序不可颠倒：

### 第 0 步（先做，纯 git 操作，零风险）

```powershell
# 1) 固化当前线上版本（不可变标记）
git tag prod-legacy-20261214 origin/codex/ui-overlay-from-ui-change
git push origin prod-legacy-20261214

# 2) 开一条「只接热修、不接开发」的线上分支
git branch release/live-legacy prod-legacy-20261214
git push origin release/live-legacy

# 3) 服务器上把部署分支切过去（一次性；改完 `pnpm run deploy:prod` 不带参也安全）
#    /etc/default/liorvix 或 deploy.sh 读取的环境里设：
#    DEPLOY_BRANCH=release/live-legacy
```

之后：

- **开发主线**（`dev` / `feat/*`）随便动，线上不会跟着变；
- **线上热修**：从 `release/live-legacy` 拉 hotfix → 合并 → `pnpm run deploy:prod`；
- 想回滚到任意历史快照仍然可用：`pnpm run deploy:prod -- --rollback <sha|tag>`。

> ⚠️ 切换窗口内的纪律：新前端还没上线时，**`/api/*` 契约只加字段、不改语义**。否则开发分支上的 API 改动会让「线上老页面 + 旧 API」的组合在下次热修发版时对不上。

---

## 3. 盘点：哪些留、哪些走、哪些是复用资产

扫描 824 个 `.ts/.tsx`（`src/` + `scripts/` + `agent/`），按「从谁可达」分类：

| 分类 | 数量 | 含义 | 处理 |
| --- | --- | --- | --- |
| 只被**保活入口**可达 | 691 − 92 | `src/app/api/**`、`src/app/admin/**`、`src/app/login`、`src/app/auth/callback`、`src/server.ts`、`src/middleware.ts`、`scripts/**`、`agent/**` | **原样保留** |
| **两边都可达**（共用） | 92 | 主要是 `src/lib/**`（69 个）、`components/ui`（11 个）、`company-logo`、`language-switcher` | **必须原地保留**，不能挪（挪了就破 API/脚本） |
| **只被老页面可达** | **89**（约 25,947 行） | 34 个旧路由 + 42 个旧组件 + 4 个 hooks + 9 个 lib | **归档**（其中 `src/app/page.tsx` 改成跳转桩，实际移动 **88** 个） |
| 谁都不可达（孤儿） | 52 | 疑似死代码，也可能被动态引用 | **不动**，单独评估 |

### 归档清单（89 个，按前缀）

| 前缀 | 数量 | 代表 |
| --- | --- | --- |
| `src/app/` | 34（移动 33） | `jobs/`、`jobs/[id]/`、`resume/`、`ai-match/`、`optimize/`、`mock-interview/`、`dashboard/`、`account/`、`pay/`、`pricing/`、`preview/`、`showcase/`、`demo/`、`submit-job/`、`robots.ts`、`sitemap*/`；`page.tsx` 改跳转桩不移动 |
| `src/components/` | 42 | `job-card.tsx`、`job-card-v2.tsx`、`auth-guard.tsx`、`header1.tsx`、`segmentation-card.tsx`、`billing-center.tsx`、`ui/hero-*`、`ui/halo-reel.tsx` 等 |
| `src/hooks/` | 4 | `use-job-facets`、`use-credit-prices`、`use-resume-availability`、`use-mobile` |
| `src/lib/` | 9 | `api-client.ts`、`job-display.ts`、`account-copy.ts`、`billing-copy.ts`、`active-resume.ts`、`dashboard-cache.ts`、`interview-audio.ts`、`interview-tts-client.ts`、`job-detail-seed.ts` |

### 明确保留（不在归档范围）

- `src/app/api/**`（131 个文件，16k+ 行）—— 全部后端能力，新前端只调这些。
- `src/app/admin/**`（20 个文件）—— 管理后台，仍是根仓职责。
- `src/app/login/**` + `src/app/auth/callback/page.tsx` —— **过渡期必需**：`liorvix-web/bridge.js` 把 `/auth/callback` 反代到 Next（`callbackUrl = location.origin + '/auth/callback?next=…'`），而 `src/lib/auth-return-to.ts` 仍把未登录访问指向 `/login?next=`。
  - ⚠️ 归档时要顺手改一处：`src/app/auth/callback/page.tsx:94` 的兜底是 `next = '/home'`（旧首页）。`/home` 归档后这条兜底会 404，应改为 `/app`（新前端工作台）。
- `src/lib/**` 中 69 个共用文件 —— 含 `user-segmentation`、`region-dna`、`job-card*`、`ai-match-*`、`interview-*` 服务端部分，是**功能复用的唯一载体**。
- `src/app/layout.tsx`、`globals.css`、`src/middleware.ts`、`src/server.ts`。

### 一个例外（要保留的 3 行小文件）

`src/app/page.tsx` 目前 `export default HomePage`。归档 `home/` 之后它必须变成**跳转桩**，否则 5200 的 `/` 会 404：

```tsx
import { redirect } from 'next/navigation';
// 旧站首页已归档；新前端在 liorvix-web（默认 5300）。
export default function Home() {
  redirect(process.env.WEB_FRONTEND_ORIGIN || 'http://127.0.0.1:5300');
}
```

这个文件**不归档**，并在文件头写明「过渡桩，禁止在此加 UI」。

---

## 4. 归档后的目录形态

```text
archive/
├── README.md                 # 只读声明 + 如何查历史 + 如何整体恢复
├── legacy-web/
│   ├── app/                  # 33 个旧路由（原样路径）
│   ├── components/           # 42 个旧组件
│   ├── hooks/
│   └── lib/
└── design-prototypes/        # 原 new_front/（20+ HTML 原型 + 截图脚本），整体移入
```

配套两处配置收口（缺一个就会被 `pnpm validate` 或 `next build` 重新拖回来）：

1. `tsconfig.json` → `exclude` 增加 `"archive"`（当前 `include` 是 `**/*.ts`，不加会把归档文件继续纳入 `ts-check`）；
2. `eslint.config.mjs` → `globalIgnores` 增加 `'archive/**'`（与现有 `liorvix-web/**`、`new_front/tmp/**` 同级）。

> Next 本身只编译 `src/app` 下的路由与被 import 的文件，所以移到 `archive/` 后**不会**进入 `next build`——这正是「不影响新前端构建」的实现方式。

---

## 5. 执行步骤（每步都有可验证产出）

| 步 | 动作 | 验证命令 / 判据 |
| --- | --- | --- |
| **0** | §2 的 tag + `release/live-legacy` 分支 | `git tag -l 'prod-legacy-*'` 有输出；服务器 `DEPLOY_BRANCH` 已改 |
| **1** | 生成归档清单（脚本 dry-run，**不落盘**） | `node scripts/archive-legacy-web.mjs` 打印 88 条路径 + 分类统计，与本文 §3 数字一致 |
| **2** | 执行 `git mv`（保留历史）+ 写 `archive/README.md` | `git status` 显示 `R`（rename）而非 `D`+`A`；`src/app` 下只剩 `api/ admin/ login/ auth/ layout.tsx page.tsx globals.css` |
| **3** | `tsconfig.json` / `eslint.config.mjs` 收口 | `pnpm run ts-check` 绿；`pnpm run lint:build` 绿 |
| **4** | 构建 + 路由冒烟 + 改 callback 兜底 | `pnpm next build` 通过；5200 上 `/api/jobs` 200，`/jobs` `/resume` 404（预期），`/admin` 仍可用，`/auth/callback` 可渲染且 `next` 兜底已改 `/app` |
| **5** | `new_front/` → `archive/design-prototypes/` | 根目录不再有 `new_front/`；`.gitignore` 里那条可以删掉 |
| **6** | 护栏落地（§6） | 新增一条 `pnpm validate` 内的边界检查脚本，故意写一行违规 import 能报错 |

**一个提交只做一件事**，建议拆成：`chore(archive): move legacy pages` / `chore(build): exclude archive from ts/lint` / `chore(archive): fold design prototypes` / `docs(agents): legacy boundary rules`。

---

## 6. 防回潮：让「下次」不可能再混

结构改了但规则没改，两三周后一样会长回来。四道闸门：

**① `AGENTS.md`（根仓）改写 §「双仓分工硬边界」**

> `src/app/` 只剩 API 与后台：`api/**`、`admin/**`、`auth/callback`、`login`、`layout.tsx`、`page.tsx`（仅跳转桩）。
> 用户端 UI 一律在 `./liorvix-web` 写。`archive/**` 是**只读历史**：禁止新增、禁止修改、禁止 import 进 `src/`；要复用请读它、理解它，然后在新仓重写。

**② ESLint 单向边界**（`eslint.config.mjs`）

```js
{
  files: ['src/**/*.{ts,tsx}'],
  rules: {
    'no-restricted-imports': ['error', {
      patterns: [{ group: ['**/archive/**', '@/../archive/*'], message: 'archive 是只读历史代码，禁止被 src 引用。' }],
    }],
  },
}
```

**③ `archive/README.md` 顶部 6 行**：这段代码是什么、为什么在这、线上跑的是哪个 tag、怎么取回、禁止做什么。Agent 打开文件第一件事就是读到它。

**④ `src/app/` 的「门牌」**：在 `src/app/` 根目录留 `README.md`（Next 不会把非 `page/route/layout` 文件当路由），写明「本目录只有 api / admin / login / auth 四类，新增页面请去 liorvix-web」。

---

## 7. 功能复用对照表（老 → 新）

老代码归档 ≠ 能力丢失。判断标准是：「这份能力在服务端（保留）还是在渲染层（重写）」。

| 老功能 | 保留的服务端资产 | 新前端落点 | 老文件仅作参考 |
| --- | --- | --- | --- |
| 岗位列表 / 详情 | `api/jobs/**`、`lib/jobs-feed.ts`、`lib/job-card-v2.ts`、`lib/job-detail-payload.ts` | `liorvix-web` `v-jobs` + `app.js` | `components/job-card*.tsx`、`app/jobs/**` |
| AI 选岗 | `api/ai/match`、`lib/ai-match-*`（7 个，全部保留） | `v-match`（SSE 流式） | `app/ai-match/page.tsx` |
| ATS 简历优化 | `api/ai/optimize`、`lib/optimized-resume-contract.ts`、`lib/region-dna.ts`、`lib/user-segmentation.ts` | `v-ats` | `app/optimize/**`、`components/optimize/**` |
| 模拟面试 | `api/interview/*`、`ws/interview/{asr,tts}`、服务端 `lib/interview-*` | `v-mock`（浏览器端 WS 客户端需新写） | `lib/interview-audio.ts`、`lib/interview-tts-client.ts`、`app/mock-interview/page.tsx` |
| 简历上传 / 分层 | `api/resume/**`、`lib/user-segmentation.ts` | `v-resume` | `components/segmentation-card.tsx` |
| 计费 / 积分 | `api/billing/**`、`lib/credits.ts`、`lib/billing-*` | 暂无视图（待 Phase 5） | `components/billing-center.tsx`、`app/account/**` |
| 反馈 / 联系 | `api/*` 已有 | `about` 区块 FAQ | `components/contact-team-dialog.tsx` |

记忆点：**`src/lib/` 里那 69 个共用文件是「能力本体」，一个都不能归档；`src/components/` 里的 TSX 是「渲染实现」，按 `liorvix-web/AGENTS.md` 的规矩不搬运、只参照。**

---

## 8. 风险与回滚

| 风险 | 判断 | 处置 |
| --- | --- | --- |
| 归档文件被 `scripts/*.ts` 引用 | 已排除——扫描把 `scripts/**`、`agent/**` 当作保活根，被引用的 lib 自动留在 `shared`（如 `job-jsonld`、`sitemap`、`interview-transcript` 仍在原位） | 步骤 3 的 `ts-check` 会二次兜底 |
| 动态/字符串拼 import 漏检 | 低但存在 | 步骤 4 构建 + 路由冒烟；`next build` 对缺失模块会硬失败 |
| 线上被误部署归档分支 | 中 | §2 的 `release/live-legacy` + 服务器 `DEPLOY_BRANCH` |
| 归档后有人「顺手恢复」 | 中 | §6 的 ①②③④ |
| 5200 本地开发 `/` 打不开 | 是预期 | `src/app/page.tsx` 跳转桩 |

**回滚**：整件事是**一个（或几个）纯 rename 提交**，回滚即 `git revert <sha>`；若只想临时取回某个文件：`git checkout prod-legacy-20261214 -- src/app/jobs`。

---

## 9. 明确不做的事

- 不删 `src/lib/**` 里的任何共用文件（会破 API 与 `scripts/test-*`）。
- 不删孤儿 52 个文件（可能有动态引用，等单独盘点）。
- 不动 `src/app/admin/**`（管理后台仍走根仓，不在换代范围）。
- 不在本次做「旧路由 301 到新站」的 SEO 迁移——那是切流阶段（Phase 5）的事，届时按 `next.config.ts` 的 `redirects()` 一次性加。
- 不碰 `liorvix-web`（独立仓，本次零改动）。

---

## 10. 执行记录（2026-12-14）

**实际移动 92 个文件**（方案清单 88 个 + 漏网的 4 个孤儿组件，见下），全部 `git mv` 保留历史。

| 步骤 | 结果 |
| --- | --- |
| 线上冻结 | 本地 tag `prod-legacy-20261214` → commit `068b846`（`origin/codex/ui-overlay-from-ui-change`）。**未 push、未改服务器**，线上零影响 |
| 归档 | `node scripts/archive-legacy-web.mjs --apply --prototypes` → 88 个 + `new_front/`（107 MB）→ `archive/design-prototypes/` |
| 补漏 | `credit-balance-card.tsx`、`first-run-path.tsx`、`ui/product-packs.tsx`、`ui/sidebar.tsx` —— 静态扫描时判为「无人引用」的孤儿，但仍在 `tsconfig` 的 `**/*.ts` 范围内，且都 import 了已归档的 `api-client` / `dashboard-cache` / `use-mobile` / `skeleton`。确认全仓无人引用后一并归档 |
| 收口 | `tsconfig.exclude += archive`；`eslint.globalIgnores += archive/**`；新增 `no-restricted-imports` 单向拦截；`src/app/page.tsx` 改跳转桩；`auth/callback` 兜底 `/home` → `/app` |
| 校验 | `pnpm run ts-check` **0 error**；`pnpm run lint:build` **0 error**；`pnpm next build` **✓ Compiled successfully**，153 条路由里 `/`（跳转桩）、`/admin/**`（20 条）、`/auth/callback`、`/login`、`/api/**` 全在，`/jobs` `/resume` `/ai-match` `/optimize` `/mock-interview` `/dashboard` `/pricing` `/account` `/applications` **全部消失** |

**踩坑记录**：`.next/types/validator.ts` 是上一次构建生成的，它会引用已删除的页面 → `ts-check` 报 `TS2307`。
归档后第一次校验前必须删掉 `.next/types`（`next build` 会重新生成）。
