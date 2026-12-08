# 工作台性能与可访问性审计（public/workspace）

- 审计日期：2026-12-07
- 审计对象：`public/workspace`（纯静态工作台原型：`index.html` + `bridge.js` + `app.js` + `style.css`）
- 运行环境：本机 dev server `http://127.0.0.1:5200`（未重启、未另起服务），Chrome 实机（Playwright 1.55.0 + `playwright-core`，`executablePath` 指向本机 Chrome）
- 只读审计：未修改 `public/workspace` 任何文件，未 commit

## 数据快照（重要）

审计期间有其它任务在并发修改 `public/workspace`，本报告全部数字基于下列快照重测：

| 文件 | 大小 | mtime | SHA256[:16] |
|---|---:|---|---|
| `public/workspace/index.html` | 43,645 B | 14:27:24 | `AED61DC8D39205DF` |
| `public/workspace/style.css` | 111,661 B | 14:31:54 | `F0E22F3745DF34B8` |
| `public/workspace/app.js` | 230,319 B | 14:31:50 | `5C9F942978B9C845` |
| `public/workspace/bridge.js` | 28,423 B | 14:27:08 | `A0696423E9EF4FB0` |

> 14:31 之后重跑三套脚本，前后哈希一致（文件已稳定），上述快照即测量快照。
>
> ⚠️ 撰写本报告期间（14:40 前后）`style.css` / `app.js` 又被并发任务改动过一次。**上文所有行号已在 14:41 按当时最新文件重新核对**，并以引用的代码片段作为最终锚点——若行号再次漂移，请按片段搜索，勿按行号定位。

---

# 一、结论摘要

| 类别 | 结论 | 一句话 |
|---|---|---|
| 首屏性能（隔离网络） | **通过** | API 打桩后 LCP 84–396ms、CLS 0.0431、0 长任务；静态资源 gzip 后 392 KB（换真实接口约 792 KB） |
| 首屏性能（真实网络） | **阻断** | 真实 LCP **52.4 秒**，因为整个 `app.js` 被排在 5 个 API 之后才下载 |
| 阻塞与重复请求 | **阻断** | `/api/jobs` 单次响应 **491.7 KB 未压缩、耗时 87s**；无重复请求；无 FOIT |
| 键盘可达性 | **风险** | 8 个侧栏入口 / 搜索 / 筛选 / 卡片三件套全部 Tab 可达；但弹层无焦点管理、焦点环在浅色下几近不可见 |
| 语义与对比度 | **风险** | landmark / `aria-pressed` / 交互元素命名全通过；6 个 dialog 无名、浅色次要文字 4 处低于 4.5:1 |
| 触控目标（390 宽） | **风险** | 无横向溢出（scrollWidth 390）；但 53 个交互元素中 51 个最小边 < 40px |
| 动效 | **通过** | `prefers-reduced-motion: reduce` 全局生效，实测动画与过渡全部归零 |

**上线判断：性能层有一个真阻断（`app.js` 串行在 API 之后），必须先修再谈其余；a11y 层没有硬阻断，但有 2 条会直接影响键盘用户能否完成任务。**

---

# 二、首屏性能

## 2.1 隔离网络实测（Playwright route mock）

本地 API 实测 10–90s（见 2.2），会完全淹没页面自身开销。因此主测量用 `page.route('**/api/**')` 固定响应：`/api/jobs` 用 `tmp/jobs-fixture.json` 扩展成 22 条（原始夹具仅 2 条），其余 4 个接口返回空数据。**该夹具下页面渲染 10 张卡片**（`app.js` 首页 10 条分页）。

| 指标 | `/workspace/` | `/workspace/#jobs` |
|---|---:|---:|
| TTFB | 8 ms | 6 ms |
| First Paint / FCP | 64 ms | 64 ms |
| DOMContentLoaded | 30 ms | 56 ms |
| load | 79 ms | 74 ms |
| **LCP** | **396 ms**（`div.sub`） | **84 ms**（`div.sub`） |
| **CLS** | **0.0431** | **0.0431** |
| 长任务总时长 | 0 ms | 0 ms |
| DOM 节点数 | 1,365 | 1,365 |
| 渲染卡片数 | 10 | 10 |

- 两次导航 LCP 分别落在 `div.sub`（视图副标题）与 `div.jt`（岗位标题），都远低于 2.5s 良好线。
- CLS 0.0431 来自首次渲染后 ~83ms 的一次布局位移（`layout-shift` 记录 `t=83, v=0.043`），量级在 0.1 良好阈值内，来源是字体切换 + 列表插入。
- 两路由（`/workspace/` 与 `/workspace/#jobs`）指标同量级：`#jobs` 是默认视图，切换不走额外网络。

**结论：页面自身的渲染管线是健康的。首屏慢 100% 来自下面 2.2 的串行加载与 2.3 的资源体积。**

## 2.2 真实网络实测（不打桩，决定性证据）

| 时刻 | 事件 |
|---:|---|
| 384 ms | FCP |
| 632 ms | `/api/account/profile` 200 |
| 867 ms | `/api/favorites` 200 |
| 1,266 ms | `/api/credits` 200 |
| **50,610 ms** | `/api/jobs?page=1&limit=100&summary=1` 200 |
| **52,325 ms** | `/api/resume` 200（串行，排在上一批之后） |
| **52,532 ms** | `app.js` 下载并执行完，`.job` 出现 |
| **52,376 ms** | **LCP** |

**阻断点：`bridge.js` 把 `app.js` 的注入排在 5 个 API 全部完成之后。**

```js
// public/workspace/bridge.js:761-764
function loadApp() {
  var script = document.createElement('script');
  script.src = '/workspace/app.js';
  ...

// public/workspace/bridge.js:771-777
function boot() {
  showOverlay('正在载入工作台…');
  Promise.all([loadJobs(''), loadFavorites(), loadProfile(), loadCredits()])
    .then(loadResumes)          // 第 5 个请求，串行
    .then(function () {
      loadApp();                // 209→230 KB 的应用主体，最后才下载
    })
```

未打桩时 `#lxr-boot` 遮罩（`bridge.js:57-100`，`position:fixed;inset:0`，不透明背景 `#F1F0EC`）全程覆盖视口，用户看到的是转圈 + "正在载入工作台…"。

- **真实 LCP 52,376 ms vs 打桩 LCP 396 ms：相差约 132 倍。**
- 加载顺序本身没有"重复请求"问题：首屏只有 **1 次** `/api/jobs`（见 2.4）。
- `/api/jobs` 是 4 个并行请求里最慢的（50.6s），`/api/resume` 再串一个 1.7s；两个 slow call 叠在 LCP 前面。

## 2.3 资源体积

磁盘权威体积（`Get-Item`）：

| 资源 | 磁盘 | gzip 传输（实测） | 解码后 | 首屏是否加载 |
|---|---:|---:|---:|:--:|
| `index.html` | 43,645 B | 10,416 B | 43,645 B | 是 |
| `style.css` | 111,661 B | 21,708 B | 111,661 B | 是 |
| `app.js` | 230,319 B | 70,993 B | 230,319 B | 是（延迟） |
| `bridge.js` | 28,423 B | 9,287 B | 28,423 B | 是 |
| `assets/fonts/fonts.css` | 1,105 B | 498 B | 1,105 B | 是 |
| Geist 400 / 500 / 600 | 218,960 B | 113,333 B | 218,960 B | 是 |
| Chivo Mono 400 / 500 | 118,816 B | 61,206 B | 118,816 B | 是 |
| Geist 300 / 700 / 800 | 218,864 B | 0 | 0 | **否**（`document.fonts` 状态 `unloaded`） |
| `assets/*.jpg` × 4 | 1,277,465 B | 0 | 0 | **否**（全项目零引用） |
| 4 个小接口（favorites/profile/credits/resume） | — | 1,280 B | 80 B | 是 |
| `/api/jobs`（22 条夹具） | — | 113,119 B | 112,819 B | 是 |
| **合计（首屏实拉）** | — | **401,840 B ≈ 392 KB** | **865,828 B ≈ 846 KB** | — |

- **字体占静态资源传输的 60.7%**（174,539 / 287,441），占首屏全部传输的 44.6%（174,539 / 401,840），却仍是 TTF 而非 WOFF2。
- `app.js` 占全部传输 18.1%（70,993 / 401,840）；`/api/jobs` 占 28.9%（113,119 / 401,840）。
- 换成真实接口后：`401,840 − 113,119 + 503,522 ≈ 792 KB`，接口载荷成为最大单项。
- 4 张 JPG 共 **1.22 MB** 是纯死重：`public/workspace/assets/*.jpg` 在工作台四个文件里零引用（全项目同名引用走的是 `/brand/...`，见 `src/app/home/page.tsx:17-21`）。
- 页面**没有任何 `<img>`**：`index.html` / `app.js` / `style.css` 中 `<img`、`new Image`、`background-image` 均无匹配，公司 logo 走首字母 `.tile`（`app.js:637`）。所以"图片无尺寸"一项在本页不存在。

## 2.4 阻塞与重复请求

| 检查项 | 结果 | 证据 |
|---|---|---|
| 首屏重复 `/api/jobs` | **无**，仅 1 次 | 资源时间线只有一条 `/api/jobs?page=1&limit=100&summary=1` |
| 首屏 API 次数 | 5（4 并行 + 1 串行） | `bridge.js:773-774` |
| 字体 FOIT | **无** | `fonts.css` 8 个 `@font-face` 全部 `font-display:swap` |
| 图片缺尺寸 / 图片 CLS | 不适用 | 页面无 `<img>` |
| 静态资源缓存 | **全量禁缓存** | 所有响应 `Cache-Control: private, no-store, max-age=0, must-revalidate` |
| 路由重定向 | 1 次 308 | `/workspace/` → `/workspace` |
| `/api/jobs` 压缩 | **未压缩** | 响应无 `Content-Encoding`；取回 503,522 B 即线上字节 |

`/api/jobs` 单次响应（真实、100 条、`summary=1`）：

```
status=200  bytes=503,522 (491.7 KB)  jobs=100  total=513,704
elapsed=87,273 ms   cache-control="private, no-store, must-revalidate"   content-encoding=null
```

按实测 5.1 KB/条推算，`limit=100` 的 491.7 KB 中约 40% 是一次性用不到的长字段（`description` / `field_evidence` / `card` 与 `card_v2` 双份）。**这一笔就是首屏最大的单笔开销，且未压缩。**

可优化项与预估收益：

| 优化 | 预估收益 |
|---|---|
| `app.js` 改为静态 `<script defer>`，数据回来再渲染 | 真实 LCP 52.4s → 取决于 API，可降到 API 耗时本身 |
| `/api/jobs` 开 gzip/brotli | 491.7 KB → 约 60–90 KB（JSON 压缩比典型 5–8×） |
| `limit` 100 → 20–30 | 载荷再降 70–80% |
| 字体 TTF → WOFF2 + 子集化 + 删 300/700/800 | 174.5 KB → 约 30–45 KB |
| 删 4 张未引用 JPG | 仓库减 1.22 MB（不影响首屏，减仓库/部署体积） |
| 静态资源加长缓存 | 二次访问省掉约 392 KB 全量重下 |

---

# 三、键盘可达性

## 3.1 Tab 顺序（1440×900，连按 70 次 Tab）

前 24 站实测（`#` 表示该元素无 id）：

| 站 | 元素 | 名称 | 尺寸 | 焦点环 |
|---:|---|---|---|---|
| 1 | `a.skip-link` | 跳到主要内容 | 106×37 | ✓ |
| 2 | `a.brand` | Liorvix 首页 | 83×24 | ✓ |
| 3 | `button#themeBtn` | 切换到深色模式 | 24×24 | ✓ |
| 4 | `button#sideToggle` | 收起侧边栏 | 24×24 | ✓ |
| 5–12 | `a.nv` × 8 | 岗位搜索 / ATS 优化 / AI Mock / 积分流水 / 个人信息 / 简历管理 / 消息 / 设置 | 183×38 | ✓ |
| 13 | `a`（`.suser .go`） | 个人信息 | 22×22 | ✓ |
| 14 | `button#btnRefresh` | 刷新 | 75×36 | ✓ |
| **15** | **`input#q`** | 搜索岗位 | 259×18 | **✗ 无描边** |
| 16–17 | `.seg button` | 推荐 22 / 收藏 0 | 69×34 / 63×34 | ✓ |
| 18 | `button#visaFriendly` | 只看签证友好岗位 | 112×40 | ✓ |
| 19 | `button#sortBtn` | 最新发布 | 120×42 | ✓ |
| 20 | `button#fEdit` | 编辑筛选 | 93×31 | ✓ |
| 21–23 | 岗位卡 `.ico` / `.act.ats` / `.act.mock` | 收藏 / ATS 优化 / AI Mock | 30×30 / 98×30 / 96×30 | ✓ |

**必查项逐条结论：**

| 必查项 | 结果 |
|---|---|
| 侧栏 8 个入口 | **通过**：8/8 全部可达，第 5–12 站，顺序与 DOM 一致 |
| 搜索框 | **通过**：第 15 站 |
| 筛选按钮 | **通过**：`#fEdit` 第 20 站；`#sortBtn` 第 19 站；`#visaFriendly` 第 18 站 |
| 岗位卡 收藏 / ATS / AI Mock | **通过**：10 张卡各 3 个按钮均可 Tab 到（21 站起） |
| 弹窗关闭按钮 | **通过**：均为普通 `<button>`，可 Tab 到（如 `index.html:539`、`:554`） |
| 焦点可见 | **部分通过**：69/70 站命中 `:focus-visible`，67 站有 2px 实线描边（`rgb(228,242,34)`）；但**描边颜色在浅色下对比度只有 1.08:1**（见 4.3） |
| Esc 关弹窗 | **通过（有瑕疵）**：筛选抽屉 / 问询弹窗 / 排序浮层均能关（见 3.2） |
| 图标按钮 aria-label | **通过**：54 个可见交互元素**全部**有可访问名（`unnamedCount=0`） |

焦点规则来源：

```css
/* public/workspace/style.css:1544-1546 */
:where(a,button,input,select,textarea,summary,[tabindex]):focus-visible{
  outline:2px solid var(--lime);outline-offset:2px;
}
```

`#q` 之所以没有自身描边：全局规则用了 `:where()`（特异性 0），被 `.search input{...outline:none}`（`style.css:259`，特异性 0,1,1）覆盖。实测外层 `.search` 有替代指示——`border-color` 从 `rgba(0,29,33,.12)` 变为 `rgb(0,29,33)`、背景变白（`:focus-within`，`style.css:257`），因此**能看出焦点在哪，但指示较弱（1px 边框变色）**。

## 3.2 Esc 关闭与焦点管理

| 弹层 | 能 Esc 关闭 | 打开后焦点进入弹层 | 有焦点陷阱 | 关闭后焦点归位 | aria 状态 |
|---|:--:|:--:|:--:|:--:|---|
| 筛选抽屉 `#fdrawer` | ✓ | **✗**（焦点仍在 `#fEdit`） | **✗ 30/30 次 Tab 全部逃到背景** | ✗（回 `button` 但不明确） | `aria-hidden` 正确翻转 |
| 排序浮层 `#sortPop` | ✓（`display:none`） | ✗ | ✗ | ✗ | **`aria-expanded` 残留 `true`** |
| 问询弹窗 `#askMask` | ✓ | **✗** | ✗ | ✓ 回到 `.act.ats` | 无 |

证据：

- 抽屉声明了 `role="dialog" aria-modal="true"`（`index.html:533`），但 `openFilters()` 只做显隐，**没有 `focus()` 调用**：

```js
// public/workspace/app.js:526-533
function openFilters(){
  renderFilterBody();
  var d = $('#fdrawer'); if(!d) return;
  var b = $('#fBody'); if(b) b.scrollTop = 0;
  d.classList.add('on');
  d.setAttribute('aria-hidden','false');
  document.body.style.overflow = 'hidden';   // 没有焦点转移，也没有焦点陷阱
}
```

- 实测：抽屉打开后 `document.activeElement` 仍是 `#fEdit`（`innerText="编辑筛选"`）；连按 30 次 Tab，30 次全部落在抽屉外的卡片按钮上（`button:收藏` / `button:ATS 优化` / `button:AI Mock`）。
- 全局 Esc 处理器确实关了所有弹层，但**只改 class，不改 aria**：

```js
// public/workspace/app.js:4392-4393
document.addEventListener('keydown', function(e){
  if(e.key==='Escape'){ closeAsk(); $('#pop').classList.remove('on'); $('#sortPop').classList.remove('on'); if($('#fdrawer').classList.contains('on')) closeFilters(); ... }
```

而 `aria-expanded` 唯一的写点在点击处理器里（`app.js:4471-4474`）。所以「点开 → Esc 关闭」之后 `aria-expanded` 停在 `true`，与真实状态（`display:none`）矛盾。实测：

```
点击后      : aria-expanded=true   display=block   ✓
按 Esc 后   : aria-expanded=true   display=none    ✗ 状态不同步
```

---

# 四、语义与对比度

## 4.1 结构与命名

| 检查项 | 结果 | 证据 |
|---|---|---|
| `lang` | 通过 `zh-CN` | `index.html:2` |
| landmark `nav` | 1 个 | `index.html:45` |
| landmark `main` | 1 个，带 `id="main"` + `tabindex="-1"` | `index.html:96` |
| 跳转链接 | 有，`href="#main"` | `index.html:21` |
| `aside` / `header` | 各 2 个 | `index.html:24`、`:533`；报告与真实面试区 |
| `footer` | 0 个（无页脚，可接受） | — |
| `tabindex` 正值 | 0 个（无 Tab 顺序劫持） | 实测 |
| h1 层级 | **同屏恒为 1 个**（8 个视图各 1 个，其余 `display:none`） | 逐视图点击实测：`jobs→岗位搜索`、`ats→ATS 优化`、`mock→AI Mock`、`pts→积分流水`、`me→个人信息`、`resume→简历管理`、`msg→消息`、`set→设置` |
| h2 存在性 | **缺**：h1 之后直接跳 h3（`积分账户`、`Profile`、`目标岗位` 等） | `index.html:324`、`:381`、`:406` |
| 交互元素命名 | **54/54 有可访问名** | 实测 `unnamedCount=0` |
| `aria-pressed` | **5/5 正确** | `#visaFriendly`、`data-set=digest/ats/sync`、`#swVisaOnly`；`app.js:4334` 同步 |
| 表单 label | `#q` 有 `aria-label="搜索岗位"` ✓；**`#atsQ` / `#mockQ` 无 `aria-label`，包裹 `<label>` 的文本为空 → 可访问名退化为 placeholder** | `index.html:120`、`:211`、`:270`；实测 `label.textContent=""`、`placeholder="搜索已放入的岗位、公司或城市"` |
| dialog 命名 | **10 个 `role="dialog"` 中 6 个既无 `aria-label` 也无 `aria-labelledby`** | `index.html:551`、`:575`、`:620`、`:645`、`:663`、`:707` |
| 侧栏当前项 | **无 `aria-current`**（8 个入口全无），活动态只靠 class `.on` | `index.html:46-80`；实测 `anyAriaCurrent=false` |
| 装饰性 SVG | 123 个 `<svg>` 无 `aria-hidden` / `role`（多数在已有 `aria-label` 的按钮内，风险低） | 实测计数 |

## 4.2 对比度（WCAG 2.1 AA：正文 < 18.66px 需 4.5:1）

浅色主题（`--paper #F1F0EC` / `--sur #FFFFFF`）：

| 文本 | 选择器 | 前景 | 背景 | 对比度 | 字号 | 判定 |
|---|---|---|---|---:|---:|---|
| 一级标题 | `h1` | `#001D21` | `#F1F0EC` | 15.38 | 26px | ✓ |
| 岗位标题 | `.job .jt` | `#001D21` | `#FFFFFF` | 17.53 | 16.5px | ✓ |
| 公司行 | `.job .jc` | `#565D5C` | `#FFFFFF` | 6.74 | 12.5px | ✓ |
| 相对时间 | `.job .ago` | `#6E7776` | `#FFFFFF` | 4.60 | 12px | ✓ |
| 今日新上线 | `.jtagline .jnew` | `#0B3D2E` | `#F9FCCE` | 11.54 | 11px | ✓ |
| 搜索框 | `.search input` | `#001D21` | `#F5F4F0` | 15.93 | 13.5px | ✓ |
| 筛选栏标签 | `.fbar .flbl span` | `#6E7776` | `#FFFFFF` | 4.60 | 11.5px | ✓ |
| **视图副标题** | `.vhead .sub` | `#6E7776` | `#F1F0EC` | **4.04** | 12.5px | **✗** |
| **底栏统计** | `.bfoot span` | `#6E7776` | `#FAF9F5` | **4.37** | 11.5px | **✗** |
| **侧栏邮箱** | `.suser .em` | `rgba(249,249,247,.40)` | `#131519` | **3.69** | 10.5px | **✗** |
| **侧栏 WORKSPACE** | `.hint` | `rgba(249,249,247,.32)` | `#131519` | **2.82** | 9.5px | **✗** |

深色主题（`--paper #0B0D0F` / `--sur #14171A`）：上面 4 个 ✗ 中，`.sub` 升到 7.83、`.bfoot` 升到 7.50 转为通过；**`.suser .em`（3.69）与 `.hint`（2.82）两个主题都不通过**，因为侧栏渐变是硬编码的（`style.css:109-111`），不随主题变化。其余样本深色 7.24–16.55 全部通过。

- `--muted-2 #6E7776` 是这些 ✗ 的共同来源（`style.css:11`）：在 `#FFFFFF` 上 4.60 刚好过线，在 `#F1F0EC` / `#FAF9F5` 这类带米色的底上都掉到 4.5 以下。
- 侧栏 `rgba(249,249,247,.40)`（`style.css:203`）与 `.32`（`style.css:168`）是把白字压到不透明度的写法，叠在 `#131519` 上后有效色约为 `rgb(111,112,114)` / `rgb(93,94,96)`。

## 4.3 焦点环对比度（WCAG 2.1 SC 1.4.11：非文本对比 ≥ 3:1）

| 焦点环颜色 | 背景 | 对比度 | 判定 |
|---|---|---:|---|
| `--lime #E4F222` | 浅色 `--paper #F1F0EC` | **1.08** | **✗**（差近 3 倍） |
| `--lime #E4F222` | 浅色卡片 `--sur #FFFFFF` | **1.23** | **✗** |
| `--lime #E4F222` | 深色 `--paper #0B0D0F` | 15.78 | ✓ |

结论：**浅色主题下键盘焦点的 2px 描边几乎看不见**（黄绿描边压在米白底上）。深色主题完全正常。这是本页最关键的单点 a11y 缺陷——"能 Tab 到"和"看得出 Tab 到哪"是两件事。

---

# 五、触控目标（390 宽）

## 5.1 横向溢出

| 指标 | 值 |
|---|---:|
| `documentElement.clientWidth` | 390 |
| `documentElement.scrollWidth` | **390** |
| `body.scrollWidth` | 390 |
| 横向溢出 | **0 px** |
| 强制 `window.scrollTo(500,0)` 后 `scrollX` | **0**（滚不动） |
| 无滚动容器的越界元素 | **0 个** |
| 打开筛选抽屉后 `scrollWidth` | 390 |

**结论：390 宽下无横向溢出，通过。**这是本页做得最扎实的一项（`style.css:1380-1411` 的整体重排 + `body{overflow-x:hidden}`，`:95`）。

## 5.2 触控目标尺寸

53 个可见交互元素中，**51 个最小边 < 40px，47 个 < 32px**：

| 控件 | 选择器 | 尺寸 | ≥40px | ≥24px（WCAG 2.2 AA） |
|---|---|:--:|:--:|:--:|
| 卡片收藏 | `.jfoot .ico`（`style.css:483`） | 30×30 | ✗ | ✓ |
| 卡片 ATS | `.jfoot .act`（`style.css:485`） | 98×30 | ✗ | ✓ |
| 卡片 AI Mock | `.jfoot .act` | 96×30 | ✗ | ✓ |
| 编辑筛选 | `#fEdit` | 93×31 | ✗ | ✓ |
| 侧栏入口 ×8 | `.snav .nv` | 29×38 | ✗ | ✓ |
| 主题切换 | `#themeBtn` | 24×38 | ✗ | ✓（宽恰好 24） |
| 刷新 | `#btnRefresh` | 75×36 | ✗ | ✓ |
| 推荐/收藏 分段 | `.seg button` | 159×34 | ✗ | ✓ |
| 品牌回到首页 | `a.brand` | 79×24 | ✗ | ✓（高恰好 24） |
| 抽屉关闭 | `.fpanel .x` | 28×28 | ✗ | ✓ |
| 搜索框 | `.search` 整体 | 328×42 | ✓ | ✓ |

- 关于 `#q` 输入框本身 18px 高：它被 `<label class="search">` 包裹，实际点击区是 **328×42**，可用。
- 全部控件满足 WCAG 2.2 SC 2.5.8 的 24×24 最小线，但**没有达到 40/44px 的移动端推荐线**（`ico` / `act` 的 30px 是主要拖累项）。
- 移动端布局变化：`@media (max-width:900px)` 把侧栏改成顶部 sticky 条（`style.css:1381-1403`），实测 `.side` = 390×61、`.snav` = 244×40 且 `overflow-x:auto`，`#sideToggle` 在该断点 `display:none`（`style.css:1386`，属设计意图）。
- **代价：8 个导航入口的文字在这条断点被隐藏**（`.snav .nv span{display:none}`，`style.css:1398`），顶部条只剩 8 个纯图标。`aria-label` 仍在（`index.html:46-80`），屏幕阅读器不受影响，**但视力正常的触屏用户只能靠猜图标**。

---

# 六、动效（prefers-reduced-motion）

| 元素 | 正常模式 | `reduce` 模式 | 结论 |
|---|---|---|---|
| `.view.on`（视图入场） | `animation: vin 0.32s` | `animation-name: none` / `0s` | ✓ 归零 |
| `body`（主题切换） | `transition-duration: 0.3s, 0.3s` | `0s` | ✓ 归零 |
| `.side` / `.side-toggle` | 有过渡 | `0s` | ✓ 归零 |
| `.job .act.ats` | 有过渡 | `0s` | ✓ 归零 |
| `#meRing`（环形进度） | `0.9s` | `0s` | ✓ 归零 |
| `matchMedia('(prefers-reduced-motion: reduce)').matches` | false | **true** | ✓ 媒体查询命中 |

全局兜底规则：

```css
/* public/workspace/style.css:1430-1432 */
@media (prefers-reduced-motion:reduce){
  *{animation:none!important;transition:none!important}
}
```

**结论：通过，覆盖完整。**三个局部补丁（`:379` 的 `.fpanel`、`:1179` 的 `#meRing`）其实是冗余的，全局 `!important` 已足够。启动遮罩的 spinner 走内联 `animation`（`bridge.js:74`），因该规则带 `!important`，内联声明被覆盖，同样会停。

---

# 七、上线前必须修（≤ 5 条）

| # | 问题 | 证据 | 建议 |
|---|---|---|---|
| **1** | **`app.js` 被排在 5 个 API 之后才下载，真实 LCP 52.4 秒** | `bridge.js:761-764` + `bridge.js:771-777`；实测真实 LCP 52,376ms vs 打桩 396ms | 把 `app.js` 改成 `index.html` 里的 `<script defer>`，或让 `loadApp()` 与 `Promise.all` 并行；数据到达后用事件通知渲染，不再阻塞应用体 |
| **2** | **`/api/jobs` 单次 491.7 KB 未压缩、耗时 50–87s** | `bytes=503,522`、`content-encoding=null`、`elapsed=87,273ms`；`bridge.js:10` `PAGE_SIZE=100` | 开 gzip/brotli；`limit` 降到 20–30；去掉 `card` 与 `card_v2` 的双份、非首屏字段裁剪 |
| **3** | **浅色主题焦点环对比度 1.08:1（需 ≥3:1），键盘焦点几乎不可见** | `style.css:1544-1546`（`outline:2px solid var(--lime)`）+ `style.css:4`（`--lime:#E4F222`）；实测 vs `#F1F0EC` = 1.08、vs `#FFFFFF` = 1.23 | 浅色主题换用深色焦点环（如 `--ink #001D21`，对比 15.4:1），或用双层环（内 `--ink` 外 `--lime`）保住品牌色 |
| **4** | **筛选抽屉 / 遮罩弹窗声明 `aria-modal="true"`，但没有焦点转移也没有焦点陷阱** | `index.html:533`；`app.js:526-539`（无 `focus()`）、`app.js:1266-1279`（无 `focus()`）；实测打开后焦点仍在 `#fEdit`，30 次 Tab 30 次逃到背景 | 打开时 `focus()` 到面板首个可聚焦元素或面板本身；Tab 在面板内循环；关闭时焦点还给触发按钮 |
| **5** | **浅色次要文字 4 处低于 AA 4.5:1，其中 2 处两个主题都不通过** | `.vhead .sub` 4.04（`style.css:11` + 12.5px）、`.bfoot span` 4.37、`.suser .em` 3.69（`style.css:203`）、`.hint` 2.82（`style.css:168`） | `--muted-2` 从 `#6E7776` 压深到约 `#5A625F`；侧栏两处把 `.40` / `.32` 的白字透明度提到 `.55` / `.5` 以上 |

> 第 5 条里的 6 个无名 dialog（`index.html:551/575/620/645/663/707`）和第 4 条同源，建议一并补 `aria-labelledby` 指向各自的标题元素——成本极低。

# 八、可后续优化

1. **静态资源缓存策略**：当前 `style.css` / `app.js` / 5 个字体全为 `Cache-Control: private, no-store, max-age=0, must-revalidate`，二次访问要重下约 392 KB。⚠️ 本次测的是 dev server，**须在生产环境复核后再定论**，但 `public/` 静态文件在 Next 下默认也通常只有 `max-age=0`，建议显式加 hash + 长缓存。
2. **字体瘦身**：8 个 TTF 共 556 KB，首屏实拉 5 个 174.5 KB。转 WOFF2（一般 −60%~70%）+ 中文子集化 + 删掉从不加载的 Geist 300/700/800（`fonts.css` 声明 8 个，`document.fonts` 只有 5 个 `loaded`）。
3. **删未引用资源**：`public/workspace/assets/*.jpg` 4 张共 1.22 MB，工作台零引用。
4. **弹层 aria 状态同步**：`Esc` 关闭 `#sortPop` 后 `aria-expanded` 仍为 `true`（`app.js:4392-4393` 只改 class，`app.js:4474` 是唯一写点）；`#sortBtn` 也缺 `aria-controls`。
5. **侧栏当前项**：8 个 `.nv` 均无 `aria-current`，活动态只有 `.on` class；建议切视图时同步 `aria-current="page"`。
6. **补 `#atsQ` / `#mockQ` 的 `aria-label`**：现在唯一可访问名是 placeholder（`index.html:211`、`:270`），输入后 placeholder 消失、且不满足"标签持久可见"。
7. **触控目标提到 40–44px**：`.jfoot .ico` / `.jfoot .act` 的 30px 最值得改（`style.css:483`、`:485`），`.fedit` 31px、`.nv` 29px 次之。移动端顶部条可考虑恢复文字标签或至少 `title` + 长按提示。
8. **标题层级**：h1 → h3 跳过 h2（`index.html:324`、`:381`、`:406` 等），补 h2 或把卡片标题降为 h2。
9. **123 个装饰性 `<svg>` 补 `aria-hidden="true"`**，减少无障碍树的噪音。
10. **兜底体验**：`/api/jobs` 慢时遮罩只显示转圈和一句话（`bridge.js:57-100`），没有超时提示；`bridge.js` 已有 `retry` 分支但仅在 `fail()` 触发，建议加"超过 N 秒显示重试"。

---

# 九、复现方式（脚本与关键输出）

所有脚本为临时文件，位于系统临时目录，**不在仓库内**，未污染工作区：

| 脚本 | 作用 |
|---|---|
| `%TEMP%\ws-audit\perf.cjs` | 首屏 LCP/CLS/DCL/load/FCP + 资源体积 + 请求时序（route mock `/api/**`） |
| `%TEMP%\ws-audit\perf-real.cjs` | 不打桩的真实网络启动链测量（定位 52.4s LCP） |
| `%TEMP%\ws-audit\a11y.cjs` | 70 次 Tab 走查、弹层 Esc/焦点、语义与 aria、亮暗对比度、390 宽触控与溢出、reduced-motion |
| `%TEMP%\ws-audit\verify.cjs` | 补充核验：排序浮层 aria 状态、搜索框焦点指示、移动端顶栏、侧栏渐变对比度 |
| `%TEMP%\ws-audit\api-size.cjs` | `/api/jobs` 真实载荷与耗时 |
| `%TEMP%\ws-audit\calc.cjs` | 侧栏与焦点环对比度逐项计算 |

复现命令（需本机 Chrome 与 `node_modules/playwright-core`）：

```powershell
$d = "$env:TEMP\ws-audit"
node "$d\perf.cjs" 22      # → perf-result.json
node "$d\a11y.cjs"         # → a11y-result.json
node "$d\verify.cjs"       # → verify-result.json
node "$d\perf-real.cjs"    # → 真实网络，约 1 分钟
node "$d\api-size.cjs"     # → 真实 /api/jobs 载荷
node "$d\calc.cjs"         # → 对比度数值
```

关键输出原文（节选）：

```json
// perf-result.json — /workspace/（mock）
{"ttfb":8,"fcp":64,"domContentLoaded":30,"loadEventEnd":79,
 "lcp":396,"lcpEl":"div.sub","cls":0.0431,"longtask":0,
 "jobCards":10,"nodes":1365,"apiRequestsInPage":5}

// perf-real.cjs — 不打桩
{"loadMs":60,"appReadyAt":52532,"state":{"fcp":384,"lcp":52376,"jobs":10,"appScript":true},
 "reqs":[{"url":"/api/credits","at":1266},
         {"url":"/api/jobs?page=1&limit=100&summary=1","at":50610},
         {"url":"/api/resume","at":52325}]}

// api-size.cjs
{"ms":87273,"status":200,"bytes":503522,"kb":491.7,"jobCount":100,
 "total":513704,"cc":"private, no-store, max-age=0","enc":null}

// a11y-result.json — 焦点与弹层
{"tabStops":70,"focusVisibleMatch":69,"outlineSolid":67,
 "noRing":[{"i":15,"tag":"input","id":"q"},{"i":55,"tag":"body"},{"i":70,"tag":"input","id":"q"}],
 "filterDrawer":{"focusInside":false,"trap":{"tabPresses":30,"escaped":30}},
 "sortPop":{"afterEsc":{"popOn":false,"expanded":"true"}},
 "mobile":{"viewportWidth":390,"scrollWidth":390,"horizontalOverflowPx":0,
           "smallCount":51,"interactiveCount":53},
 "reduced":{"mediaMatches":true,"view":{"animationName":"none","animationDuration":"0s"}},
 "normal":{"mediaMatches":false,"view":{"animationName":"vin","animationDuration":"0.32s"}}}
```

## 附：本次审计的假设与边界

1. **夹具扩展**：`tmp/jobs-fixture.json` 只有 2 条岗位，为了让列表渲染接近真实（页面默认 10 条/页），把它克隆扩展成 22 条并改写 `id` / `title` / `detailHref`。所有性能对比都在同一夹具下完成；列表条数只影响 DOM 规模，不影响 2.2 的启动链结论。
2. **API 打桩是刻意的**：本地 API 实测 50–87s，直接测真实网络无法分离"页面自身"与"接口慢"，所以主表用打桩，另用 `perf-real.cjs` 单独量化串行代价。
3. **对比度计算**：按 `getComputedStyle` 取值，逐层向上混合 `background-color` 求有效背景；侧栏是**渐变**背景（`background-image`，无 `background-color`），自动向上取背景会误取到页面底色，故侧栏各项单独按 `style.css:111` 渐变 52% 停靠点 `#131519` 计算，并已在 4.2 标注。
4. **触控目标统计口径**：取 `min(width, height) < 40`，只统计 `offsetParent` 可见（宽高 > 0 且非 `display:none`）的元素；`#q` 的 18px 高度按其 `<label>` 实际点击区 328×42 说明。
5. **未覆盖**：屏幕阅读器实机（NVDA/VoiceOver）朗读验证、Safari/Firefox 的 `:focus-visible` 差异、`prefers-contrast` / 强制颜色模式、高倍缩放（200%）。本报告的 a11y 结论均基于 Chromium 的可访问性相关计算与属性检查。
