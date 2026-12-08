# 工作台演示数据审计（public/workspace）

> 审计对象：`public/workspace/index.html`（878 行）、`app.js`（4712 行）、`bridge.js`（826 行）、`style.css`（1731 行）。
> 方式：逐项 grep 标识符 + `read` 分段核对行号；行号以当前工作区文件为准（2026-12-07）。
> 范围约定：只读审计，不改 `public/workspace` 代码、不改业务代码、不 commit。

**一句话结论**：`bridge.js` 已经是真实数据层（岗位/收藏/简历/优化/真实面试/积分全部走 Next API），
但 `app.js` 内部仍保留一整套"演示平行宇宙"——假岗位回退、1000 假积分、hash 出的假评分、
李同学/Alex Chen 两个假身份、以及 5 处只弹 toast 的按钮。这些不会报错，只会让用户在真实环境里
看到别人的名字和编出来的分数，因此必须在灰度前清掉。

---

## 0. 关键结构事实（决定清理顺序）

| 事实 | 证据 |
| --- | --- |
| `app.js` 内 **0 处**直接 `fetch(`/`"/api/..."` 调用，所有接口集中在 `bridge.js` | `grep -n 'fetch(\|"/api/' public/workspace/app.js` 仅命中注释 `app.js:3846` |
| `bridge.js` 在 `app.js` 之前注入，`window.LRX` / `window.LRX_JOBS` 是唯一数据入口 | `bridge.js:781-819`、`index.html:874`、`app.js:77` |
| 真实路径与演示路径**同时存在**，按"服务端数据是否可用"运行时切换 | `app.js:1518-1533`（`renderAts` → `startRealAts` 或 `renderAtsDemo`）、`app.js:3788-3798` |
| localhost 上的 500 会**静默降级成演示数据**，生产不会 | `app.js:1692-1697`、`app.js:3889-3894`、`app.js:4151-4158` |

---

## 1. 演示 / 种子数据总表

| 类别 | 标识符 | 文件:行号 | 触发条件 | 清除影响 / 要补的空态 |
| --- | --- | --- | --- | --- |
| 演示岗位源 | `JOBS_DEMO`（22 条假岗位：Volt Robotics、Aurora Bank、云图智能…） | `app.js:8-75` | `window.LRX_JOBS` 为空或 `/api/jobs` 失败时的兜底 | 假公司不再出现在列表；但岗位视图会空，需补「岗位源加载失败 · 重试」错误态（现在只会说"没有符合条件的岗位"，`app.js:798-810`） |
| 岗位源回退 | `var JOBS = (window.LRX_JOBS && …) ? window.LRX_JOBS : JOBS_DEMO` | `app.js:77` | 同上 | 删兜底前必须先有错误态，否则数据源故障=白屏级观感 |
| 假标签 | `tags:["early","alum"]` | `app.js:11,20,32,65,68,71` | 职位卡渲染 | 真实数据里 `tags` 恒为 `[]`（`bridge.js:233`），本来就不展示，属纯演示残留 |
| 下线种子 | `offSeed` + `K_OFF='lrx_app_off'`，种两条 | `app.js:131-139` | 本机无 `lrx_app_off` | 「已下线」分组恒空，`#atsOffSec/#mockOffSec` 永远 hidden；要补「暂无已下线岗位」或干脆隐藏分组 |
| 下线拦截 | `offJobs.has(k)` 早退 + toast | `app.js:972,1971,4168,4177,4202,4239,4264,4299` | 命中种子 key | 拦截逻辑可保留（应改由接口给状态），但种子删后首访永不命中，等于死代码 |
| 演示积分 | `PTS = 1000` + 一条 `gift -1000` 流水 | `app.js:141-149` | 本机无 `lrx_app_pts` / `lrx_app_plog` | 余额 0、流水空，`spendPoints`（`app.js:753-767`）直接 toast「积分不足」→ **ATS 与 Mock 全线锁死**。必须同批接 `/api/credits` 或补「获取积分」空态 |
| 扣分价目 | `PTS_COST = {ats:10, mock:20}` | `app.js:142` | 每次 `markDone` | 与真实计费无关；接服务端后应改为服务端返回的本次扣分 |
| 余额静态值 | `#ptsBal` 1,000 | `index.html:327` | 首屏 | `renderPoints` 覆盖（`app.js:708-709`），清零后显示 0，需空态 |
| 今日新增 | `#todayN` 6 | `index.html:107` | 首屏 | `app.js:836` 覆盖；无岗位时为 0 |
| 推荐计数 | `#seg`「推荐 22」 | `index.html:125` | 首屏 | `app.js:816-824` 覆盖 |
| 核对时间 | 「最近核对 4 分钟前」 | `index.html:187` | 常量 | 无任何轮询实现（`bridge.js` 只在 boot 拉一次，无 `setInterval` 拉岗位） |
| 轮询承诺 | 「15 分钟轮询 · 过期即下线」 | `index.html:104` | 文案 | 无轮询、无 TTL 过期逻辑；属于未实现承诺，需改文案或补能力 |
| 个人页产能 | `#meFlowAts` 13 / `#meFlowMock` 6 / `#meFlowJobs` 128 | `index.html:443,448,453` | 首屏 | `app.js:3595,3598` 会覆盖 Ats 与 Jobs；**`#meFlowMock` 永远停在 6**（无 JS 更新） |
| 完善度 | 「78% 完善度」「还差 3 项 · ATS 评分 +6」 | `index.html:431-432` | 首屏 | `app.js:3551` 按缺口重算，可保留但首屏占位要改成 `—` |
| 默认身份 | `ME_DEF`（李同学 / lee@liorvix.com / Carnegie Mellon / 2027 届 / F-1） | `app.js:3161-3170` | 未上传简历、无服务端画像 | 个人信息页全变「未填写」、侧栏用户卡空白（`app.js:3600-3605` 直接写 `d.name`/`d.mail`），需空态引导 |
| 样例身份 | `ME_RES`（Alex Chen / alex.chen@email.com / NYU Tandon） | `app.js:3172-3184` | 点「用样例简历试试」后 | 样例入口失效，应连同按钮一起删 |
| 样例解析结果 | `DEMO_RESULT` | `app.js:3192-3194` | 同上（`app.js:3921`） | 同上 |
| 样例按钮 | `#upDemo`「用样例简历试试」 | `index.html:357`；`app.js:3921` | 点击 | 删按钮 + 回调，否则留一个死入口 |
| 上传结果标题 | `#upName` 默认 `Alex_Chen_Resume.pdf` | `index.html:370`；`app.js:3916` | 首屏 / 简历名缺失 | 未上传也显示一个假文件名，需改为空占位 |
| 侧栏用户 | `.suser` 李 / 李同学 / lee@liorvix.com | `index.html:84-88` | 首屏 | `paintMe` 覆盖（`app.js:3600-3606`），清数据后空白 |
| 个人页字段 | CMU / MSCS / 2027 届 / F-1 / 湾区 / 2027 年 6 月 | `index.html:390-395` | 首屏 | `paintMe` 覆盖为「未填写」 |
| 预览页抬头 | 「李同学 LI TONGXUE / lee@liorvix.com · 上海 / Toronto · github.com/litongxue」 | `app.js:2967-2969` | 打开任意简历预览 | **不被任何数据覆盖**，任何真实用户都会看到这串个人信息，最必须优先改 |
| 演示身份判定 | `demoIdentity` 按名字字符串比对 | `app.js:3487` | 服务端画像覆盖前 | 依赖硬编码名字，改名即失效；应改成 `meState.demo === true` 显式标记 |
| 演示简历 | `K_RES` 种子：`Resume_General_Master.pdf`、`Resume_Data_2027_Summer.pdf` + 3 个文件夹 | `app.js:1408-1419` | 本机无 `lrx_app_res` | 简历管理空；已有空态（`app.js:2897-2903`），但 ATS 左栏无原文 |
| 当前简历指针 | `resCur = lsGet(K_RES_CUR,'r0')` | `app.js:1434` | 清种子后 | 指向不存在的 `r0` → `realResumeId()` 返回 null → 真实 ATS 与真实面试入口全部不可用；默认值要改 `''` |
| 假简历正文 | `resumeBase()`（某某大学 / GPA 3.8 / 2026.06 仿真实习） | `app.js:1454-1472` | 本地 ATS 对比左栏、简历预览 | 删掉后本地演示优化无内容；真实路径走 `sectionsFromOriginal`（`app.js:1585-1614`） |
| 假改动 | `optChanges()` 6 条（补关键词 / 量化改写 / 新增证书） | `app.js:1474-1491` | 本地 ATS 演示 | 同上，整块应挂到 demo 开关后 |
| 关键词表 | `ATS_KW` 9 项（Kubernetes、GraphQL…） | `app.js:916` | `mockQs` / `optChanges` / `scoreAns` / `finishSim` 共用 | 删除需换成 JD 解析结果，牵动面最大 |
| 假考题 | `mockQs()` 6 题固定模板 | `app.js:1392-1404` | 打开 25 分钟模拟 | 题目与岗位 JD 无关（只用 `hashStr(k)` 选一个关键词），需显式标「演示模式」 |
| 本地评分 | `optScore()` / `makeRun()`（hash 出 64–96 分）/ `matchOf()`（48 + 命中×8） | `app.js:1496` / `918-932` / `551-576` | 本地演示路径 | 分数是编的，与 ATS 评分无关；上线前标「演示」或改走服务端 |
| ATS 次数 | `atsRuns:3`、`fields:13/19`、`ATS 3×` / `MOCK 2×` | `app.js:3169,3183,3189`；`index.html:399-400` | `paintMe` | 假统计，应改为服务端计数或隐藏 |
| 上次更新 | `upd:'上次更新 · 2 天前'` | `app.js:3169`；`index.html:401` | `paintMe` | 固定文案，应改为真实 `updated_at` |
| 消息徽标 | `#nbMsg` 初始 2，`paintBadges` 恒设 0 | `index.html:75`；`app.js:846-848` | 首屏 | 无消息接口；`.dotu[data-read]` 在 HTML 中不存在（grep 0 命中）→「全部标为已读」永远提示「暂无未读消息」 |
| 登录标记 | `#meMailTag`「已登录」 | `index.html:386` | 首屏 | 未登录也显示已登录 |
| 邮箱验证 | `d.mail + ' · 已验证'` | `app.js:3569-3571` | `paintMe` | 伪造"已验证"状态 |

---

## 2. 硬编码个人信息

| 字段 | 值 | 位置 | 是否被 JS 覆盖 | 处理建议 |
| --- | --- | --- | --- | --- |
| 姓名 | 李同学 / 李 | `index.html:84,86` | 是（`app.js:3600-3605`） | 首屏占位改空 / `aria-hidden` |
| 邮箱 | lee@liorvix.com | `index.html:87,386`；`app.js:2969,3162` | 侧栏与个人页覆盖，**预览页不覆盖** | 全部改走 `meData().mail` |
| 学校 | Carnegie Mellon University | `index.html:390` | 是 | 占位留空 |
| 专业 | MSCS · 计算机科学 | `index.html:391` | 是 | 同上 |
| 届别 | 2027 届 · 预计 5 月毕业 | `index.html:392` | 是 | 同上 |
| 签证 | F-1 · 需要 sponsor | `index.html:393` | 是 | 同上 |
| 地点 | 美国 · 湾区 / 远程 · 全球 | `index.html:394` | 是 | 同上 |
| 工作时长 | Full-time · 2027 年 6 月起可入职 | `index.html:395` | 是 | 同上 |
| 样例姓名 | Alex Chen | `app.js:3173,3487,3916`；`index.html:370` | 否（样例专用） | 删除样例入口时一并删 |
| 样例邮箱 | alex.chen@email.com | `app.js:3173` | 否 | 同上 |
| 样例学校 | New York University · Tandon / GPA 3.7 | `app.js:3174-3175` | 否 | 同上 |
| 简历抬头 | 李同学 / LI TONGXUE / lee@liorvix.com / 上海 / Toronto / github.com/litongxue | `app.js:2968-2969` | **否，硬编码字符串** | 改为 `meData()` 拼装；取不到就整行省略 |
| 样例文件名 | Alex_Chen_Resume.pdf | `index.html:370`；`app.js:3916,3921` | 部分 | 删 |
| Wan Qian Siew | — | `public/workspace` **0 命中**；仅 `tmp/check-ats.mjs:17` 的 Playwright mock 夹具 | — | 不在上线代码里，无需清理（已核实） |

---

## 3. 假交互（只 toast / 无处理器）

| 按钮 / 入口 | 元素 | 现状（代码证据） | 应接接口或隐藏 |
| --- | --- | --- | --- |
| 复制报告要点 | `[data-repcopy]` `index.html:826` | `app.js:4311` 只 `toast('报告要点已复制（示例）')`；全文件无 `navigator.clipboard`（grep 0 命中） | 接 Clipboard API + 报告文本；未接入前 `hidden` |
| 复制修改建议 | `[data-copy]` | `app.js:4283` toast「修改建议已复制（示例页面）」 | HTML 中当前无此元素，属死代码，可整段删 |
| 下载 PDF | `#pvDl` `index.html:699` | `app.js:4592` toast「示例页面：导出 PDF 接口接入后可用」 | 接导出接口或 `hidden` |
| 退出登录 | `#btnLogout` `index.html:522` | `app.js:4594` toast「示例页面：接入登录后即可退出」 | 接登出接口 + 清 `bridge.js:9` 的 `liorvix.auth.session.v1` |
| 更换邮箱 | `.sact` 无 id，`index.html:518` | **无任何处理器**（`grep 'sact'` 仅命中 `style.css:1275` 与两个按钮 class）→ 点了完全没反应 | 接邮箱变更流程，或先 `hidden` |
| 全部标为已读 | `#btnReadAll` `index.html:481` | `app.js:4522-4527`：`$('.dotu[data-read]')` 在 HTML 中不存在，`hasUnread` 恒 false → 永远 toast「暂无未读消息」 | 接消息接口后重写；现在先 `hidden` |
| 消息中心 | `#v-msg` `index.html:474-489` | 只有静态空态，「还没有消息」，无列表渲染、无 API | 接通知接口，或整块隐藏 |
| 设置四个开关 | `[data-sw]` `index.html:502,506,510,514` | `app.js:4329-4340` 只写 `localStorage['lrx_app_set']`，无后端；刷新后靠 `initSet`（`app.js:4637-4645`）恢复 | 接账号偏好接口；digest/sync 在接口就绪前标「即将开放」并禁用 |
| 本地只读降级 | `app.js:1694`（ATS）、`3891`（上传）、`4154`（收藏） | localhost 收到 500 时静默改用演示数据 / 本机解析 | 上线前删掉 `localhost` 分支，避免生产误判 |
| 文件夹拖动排序 | `app.js:2863` → `moveFolderOrder` `2875-2886` | 只改 `localStorage` + `renderRes`，toast「已调整文件夹顺序」 | 可保留，但属"仅本机"能力，需在文案里说明 |

---

## 4. 能力边界表（本地 vs 服务端）

| 功能 | 现在在哪 | 影响 |
| --- | --- | --- |
| 岗位列表 | 服务端 `/api/jobs`（`bridge.js:674-706`），失败**回退假数据**（`app.js:77`） | 真实库空/接口挂时会把 Volt Robotics 等假岗位当真岗位展示给用户 |
| 关键词 / 地区 / 方向 / 签证筛选 | 服务端（`bridge.js:656-672` 组参，`bridge.js:702` `serverActive`） | 正常 |
| 届别 / 工作方式 / 技能 / 薪资 / 发布时间筛选 | **本地**（`app.js:811` `localOnly`；`263-271` `matchJob`；`275-289` `payHit`/`postHit`） | 只对已加载的那页（`PAGE_SIZE=100`，`bridge.js:10`）生效；翻页/加载更多后结果不完整，「共 N 个岗位」会与筛选结果自相矛盾 |
| 匹配度分 / 匹配度排序 | **本地启发式**（`app.js:551-576`，48+命中×8+各项加权） | 卡片上的「强匹配 / 较匹配」不是 AI 匹配结果，不能当结论 |
| 搜索 | 服务端 `?search=`（`bridge.js:663`）；本地 `matchQuery` 仅兜底（`app.js:319-326`） | 正常 |
| 收藏 | 服务端 `/api/favorites`（`bridge.js:616-654`）；403/405/501/本地 500 落本机 | 降级有 toast 提示，可接受 |
| 简历上传解析 | 服务端 `/api/resume` + 轮询（`bridge.js:361-373,533-557`）；localhost 500 回退**浏览器本地解析**（`app.js:3789-3844`） | 两套解析口径不同（本地只认 `SKILL_DICT`/`ROLE_DICT`，`app.js:3196-3224`），同一份简历两端字段会不一致 |
| ATS 优化 | 真：`/api/ai/optimize`（`bridge.js:375-391`；`app.js:1647-1701`）；假：`renderAtsDemo` + `optChanges`（`app.js:1535-1558`） | 走假路径会给 64–96 的编造分；`realResumeId()` 为空即静默落假路径 |
| 模拟面试（25 分钟） | **纯本地**：`mockQs` + `scoreAns`（`app.js:1392-1404,2216-2260`），权重 `MOCK_W=[10,25,25,20,12,8]`（`app.js:2213`） | 题目与评分都是模板；报告（`app.js:2244-2347`）必须标「演示」 |
| 真实 AI 面试 | 服务端 SSE `/api/interview/chat`、`/api/interview/summary`（`bridge.js:417-531`；`app.js:2454-2850`） | 唯一真 AI 能力；但 `RI_ROUNDS = 1`（`app.js:2364`）与页面文案「真实接口 · 2 题文字作答」（`index.html:853`）不一致，需对齐 |
| 积分 | 服务端 `/api/credits`（`bridge.js:559-576`）；无数据时 1000 假余额（`app.js:143-149`） | 直接决定 ATS/Mock 是否可用，P0 |
| 消息 / 通知 | **无服务端、无本地数据** | 消息页恒空、徽标恒 0 |
| 个人资料保存 | **无写接口**（`bridge.js:578-592` 只读 `/api/account/profile`） | 页面上改的字段只落 `localStorage['lrx_app_me']`，换设备即丢 |
| 简历文件删除 | 服务端 `/api/resume/:id`（`bridge.js:406-410`） | 正常 |

---

## 5. 清掉演示数据后会变空的视图

| 视图 | 清掉哪些种子后变空 | 现状 | 要补的空态 |
| --- | --- | --- | --- |
| 岗位搜索 `#v-jobs` | `JOBS_DEMO`、`offSeed` | `#jempty` 文案为「没有符合条件的岗位 / 清空筛选」（`app.js:798-810`），语义错位：数据源挂掉也这么说 | 「岗位源加载失败 · 重试」（复用 `bridge.js:57-100` 的 overlay 机制） |
| 积分流水 `#v-pts` | `PTS=1000` + `PLOG` 赠送流水 | `#ptsEmpty` 有文案（`index.html:330`、`app.js:711-716`），但没有"怎么获得积分"的出口 | 「暂无积分 · 获取方式」+ 禁用 ATS/Mock 入口 |
| 个人信息 `#v-me` | `ME_DEF`、`ME_RES` | 字段显示「未填写」（`app.js:3576-3578`），页面无空态引导，只有上传卡 | 未上传时的引导文案（可直接复用 `index.html:352-353`） |
| 简历管理 `#v-resume` | `K_RES` 两份种子简历 | 已有三套空态文案（`app.js:2897-2903`） | 够用；但要同时修 `resCur` 指向 `r0` 的空指针 |
| ATS 优化 `#v-ats` | `QUE.ats`、`opt` | 有空态（`index.html:238-245`） | OK |
| AI Mock `#v-mock` | `QUE.mock`、`opt` | 有空态（`index.html:297-304`） | OK |
| 消息 `#v-msg` | 无数据源，删不掉 | 恒为空态 | 接口或隐藏 |
| 「已下线」分组 | `offSeed` | 两个 `#*OffSec` 恒 hidden | 分组本身可下线 |

---

## 6. 建议分 3 批清理

### 批次 1 · 硬编码个人信息与演示身份（P0，纯前端，风险最低）

**文件**：`public/workspace/index.html`（84-88、370、386、390-395、399-401、431-432）、`public/workspace/app.js`（2967-2969、3161-3194、3487、3569-3571、3595-3598、3916、3921）

**改动**
1. 删 `index.html` 里姓名 / 邮箱 / 学校 / 届别 / 签证 / 地点 / 工作时长的静态文本，留空占位；
2. 删 `#meMailTag`「已登录」；`app.js:3570-3571` 的「· 已验证」改为读 `LXR.profile` 的验证状态，取不到只显示邮箱；
3. `pvPaperHTML`（`app.js:2967-2969`）抬头改为 `meData()` 的 name / mail / loc，缺值则整行省略；
4. 删「用样例简历试试」整条链路：`index.html:357` + `#upDemo`（`app.js:3921`）+ `DEMO_RESULT`（3192-3194）+ `ME_RES`（3172-3184）；
5. `demoIdentity`（`app.js:3487`）改为 `meState.demo === true`；
6. `index.html:370` 与 `app.js:3916` 的 `Alex_Chen_Resume.pdf` 兜底改为空 / 「简历」占位。

**验证**
```powershell
# 启动：pnpm run dev → http://127.0.0.1:5200/workspace/（见 docs/local-dev.md）
node tmp/check-profile.mjs
node tmp/check-a11y.mjs
# 断言 0 命中（注释除外）
Select-String -Path public\workspace\*.html,public\workspace\*.js -Pattern 'lee@liorvix\.com','Alex_Chen','李同学','Alex Chen'
```

**回滚**：`git checkout -- public/workspace/index.html public/workspace/app.js`

### 批次 2 · 假交互与假数字（P1）

**文件**：`index.html`（104、107、125、187、327、399-401、431-432、443-453、481、502-522）、`app.js`（846-848、3595-3598、4283、4311、4334-4340、4522-4527、4592、4594）

**改动**
1. 五处只 toast 的按钮：`[data-repcopy]` / `[data-copy]` 接 Clipboard；`#pvDl` 接导出或 `hidden`；`#btnLogout` 接登出；`#btnReadAll` 在消息接口前先 `hidden`；
2. `index.html:518` 的「更换」按钮补 `id` 接流程，否则删除该行；
3. 设置开关加 `data-soon` + `disabled`（digest / sync 无接口）；
4. 静态数字统一改为加载占位 `—`，由 JS 一次渲染：今日新增 6、推荐 22、4 分钟前、1,000、`#meFlowMock` 6、78%、2 天前、`#nbMsg` 2；
5. 「15 分钟轮询 · 过期即下线」（`index.html:104`）改为真实能力描述，或补轮询实现。

**验证**
```powershell
node tmp/check-msg-settings.mjs      # 断言 btnReadAll 不再只 toast、设置开关有降级
node tmp/check-settings-persist.mjs  # 开关持久化仍在
node tmp/check-theme.mjs             # 回归
node tmp/check-workspace-02.mjs
```

**回滚**：`git checkout -- public/workspace/index.html public/workspace/app.js`

### 批次 3 · 演示数据与本地计算边界（P2，需接口确认）

**文件**：`app.js`（8-77、131-149、551-576、811、916、918-932、1392-1404、1408-1419、1434、1454-1496、1694、3891、4154）

**改动**
1. 删 `JOBS_DEMO` 兜底（`app.js:77`），改为 `bridge.js:694` 已有的抛错 + 错误态；
2. 删 `offSeed` 种子（`app.js:131-139`），保留从接口读下线状态的能力；
3. 积分：`PTS=1000` 只在 `!LXR.creditsReady` 时作「未接入」占位，并禁用 ATS/Mock 扣分入口；
4. `resCur` 默认值 `'r0'`（`app.js:1434`）改 `''`，避免空指针导致真实 ATS / 真实面试静默不可用；
5. 演示 ATS 三件套（`resumeBase` / `optChanges` / `renderAtsDemo`）收进 `?demo=1` 开关，生产默认只走 `startRealAts`；
6. 本地筛选（`level/mode/skills/pay/posted`，`app.js:263-271,811`）要么把这些参数补进 `/api/jobs`，要么在筛选条显式标注「仅筛选已加载的 N 条」；
7. `mockQs` 与 `finishSim` 的报告标题加「演示模式 · 本地评分」。

**验证**
```powershell
node tmp/check-bridge.mjs           # 岗位源真实加载 + 无假回退
node tmp/check-ats.mjs              # 真实 ATS 主链路
node tmp/check-ats-fallback.mjs     # 无简历时的降级提示
node tmp/check-credits.mjs
node tmp/check-credits-refresh.mjs
node tmp/check-filters-server.mjs   # 服务端筛选
node tmp/check-filters-combo.mjs    # 组合筛选
node tmp/check-loadmore.mjs         # 分页 + 本地筛选矛盾
node tmp/check-local-e2.mjs
```

**回滚**：`git checkout -- public/workspace/app.js`；若已删兜底导致白屏，临时从 git 取回 `JOBS_DEMO` 单块。

---

## 7. 审计核对记录（可复核）

**读过的文件**
- `public/workspace/index.html`：全文 878 行（本次 1-440、441-878 两段读完）
- `public/workspace/bridge.js`：全文 826 行
- `public/workspace/app.js`：分段读完 1-200、255-364、548-607、700-1019、1380-1709、2170-2349、2350-2479、2790-2912、2940-3019、3150-3279、3450-3579、3590-3619、3760-3959、4057-4366、4337-4566、4593-4712
- `public/workspace/style.css`：仅 grep（`.suser`、`.setrow .sact`），未逐行审

**grep 关键字**：`JOBS_DEMO`、`offSeed`、`ME_DEF`、`ME_RES`、`DEMO_RESULT`、`PTS`、`PTS_COST`、`ATS_KW`、`resumeBase`、`optChanges`、`optScore`、`mockQs`、`scoreAns`、`finishSim`、`makeRun`、`matchOf`、`lee@liorvix.com`、`Alex_Chen`、`Alex Chen`、`Wan Qian Siew`、`demo/DEMO`、`toast(`、`data-repcopy`、`data-copy`、`btnLogout`、`btnReadAll`、`sact`、`更换邮箱`、`addEventListener`、`/api/`、`fetch(`、`clipboard`、`dotu`、`meFlow`、`todayN`、`nbMsg`、`jobFiltered`、`S.level/S.mode/S.payMin/S.postMin`

**行数核对**：`Get-Content <file>).Count` → index.html 878、app.js 4712、bridge.js 826、style.css 1731。

**未命中（已核实，不是漏查）**
- `Wan Qian Siew` 在 `public/workspace` 下 0 命中，只出现在 `tmp/check-ats.mjs:17` 的 Playwright mock 夹具里。
- `[data-copy]`、`.dotu[data-read]` 在 `index.html` 中不存在，对应处理器（`app.js:4283`、`4522-4527`）是死代码。
- `#fMore`、`#freshCount` 在 HTML 中不存在，但 `app.js:4068,837` 有引用（有空值保护，属清理项，非缺陷）。

**覆盖条数**：演示数据总表 35 条、硬编码个人信息 14 条、假交互 11 条、能力边界 14 条、空态 8 条，共 82 条（另加 4 条结构事实）。
