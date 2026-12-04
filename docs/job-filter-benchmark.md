# 岗位筛选与列表页：竞品实测拆解（Jobright / Indeed / LinkedIn）

> 结论先写：**Jobright 的筛选不是一个"筛选面板"，而是"分类导航 + 结果内联筛选条"两件东西。**
> 左侧负责"我想要哪一类岗位"（低频、结构性），顶部筛选条负责"这批结果里再收窄"（高频、即时生效）。
> 我们的 `/jobs` 现在把两者都塞进了一个右侧 Sheet 里，所以用户看不到"还有哪些类别"和"筛了什么"，这是差距的根源。

抓取时间：2026-12-03。证据文件在 `tmp/jr/`，均为真实浏览器截图 / DOM 提取，不是记忆。

---

## 1. 实测证据

### 1.1 列表页骨架（`tmp/jr/page.png`、`tmp/jr/filter-open-1.png`）

Jobright 的公开岗位列表（`/remote-jobs/software-engineering`）自上而下是：

| 区块 | 内容 | 作用 |
| --- | --- | --- |
| 顶部导航 | Home / Category▾ / New Grad Jobs / Top AI-ML Jobs / AI Resume Builder + 右侧 CTA | 品类入口，不是一个筛选控件 |
| Hero 带 | 渐变底（薄荷绿→浅绿）+ 一句"Top 100% Remote Software Engineering Jobs in the U.S." + 数据来源说明 | 交代这批结果的边界和质量承诺 |
| 数据条 | 三张并列卡：`265,025 Total Openings`、`18,272 New Openings Today`、订阅卡（职位关键词 + 邮箱 + Subscribe） | 规模感 + 留资 |
| 主体 | 左 240px 分类树 + 右侧筛选条与结果列表 | —— |

### 1.2 左栏：分类树（DOM 提取，见 `filter-research.json`）

- 标题「Remote Jobs」+ 副标题「Browse by Category」，标题左侧一条绿色竖条。
- 一级是**行业/职能大类**（12 个）：Software Engineering、Data & AI、Infrastructure & Security、Hardware/Electrical & Embedded、Manufacturing & Industrial、Product & Design、Sales & Business Development、Marketing & Growth、Customer Support & Success、Business/Finance/HR/Legal、Healthcare & Life Sciences、Public Sector & Education。
- 二级是**岗位角色**，只在展开的类目下出现，例如 Software Engineering 下：All / Backend Engineer / Java Engineer / Python Engineer / Full Stack Engineer / Frontend Software Engineer / React Developer / iOS-Swift Developer / Android Developer。
- 交互：折叠箭头 + 文本链接；选中项**加粗变黑**，其余灰色；选中的 `All` 有一条淡绿底。
- URL 直接映射：`/remote-jobs/software-engineering/backend-engineer`。**筛选项是路径，不是查询参数**——这是为了 SEO 收录（每个类目都是可被索引的落地页）。

> 这一层对我们是关键：我们是登录后产品，没有 SEO 诉求，但**"有哪些方向可选"必须一眼可见**。现在的 Sheet 方案让用户不知道目录长什么样。

### 1.3 顶部筛选条（点击每个下拉，`tmp/jr/filter-open-*.png`、`filter-options.json`）

三个下拉，全部**无 label、只有 placeholder**，选中即生效：

| 控件 | 选项（实测） |
| --- | --- |
| Job Type | Full-time / Contract / Part-time / Internship |
| Experience Level | Intern/New Grad / Entry Level / Mid Level / Senior Level / Director-Executive / Lead-Staff |
| 第三个（默认 "All"） | 未展开出选项（疑似 Date Posted / 排序，值恒为 All） |

行为证据：选中 Job Type 的第一项后 URL 变成

```
https://jobright.ai/remote-jobs/software-engineering?jobTypes=1
```

也就是：**筛选态写进 URL（枚举码而非中文/英文原文）、可分享、可前进后退、刷新不丢**。结果区原地刷新，不整页跳转。

### 1.4 结果卡（`tmp/jr/page.png`）

- 单列铺满结果区（不是瀑布流网格），白卡、圆角约 16px、1px 浅边。
- 左 64px 圆角 logo（无 logo 时首字母方块）。
- 第一行：**公司名（粗）· 相对时间（灰）**；第二行：**职位名（18–20px，最粗）**；第三行：`United States · Remote · Senior Level · $105K/yr - $145K/yr`（灰，`·` 分隔）。
- 第四行：公司一句话简介，超长截断为 `…`。
- 第五行：灰底圆角 chip（行业、公司规模、融资阶段）。
- 右侧固定一个薄荷绿 `View ↗` 胶囊按钮。
- 卡片之间用**留白 + 卡片边框**分隔，不用分割线。

### 1.5 补充观察

- Indeed、LinkedIn 在无头浏览器下被 Cloudflare / 登录墙拦住（`tmp/jr/bench-indeed.png` 为验证页），本次**没有拿到可用截图**，因此本文不对这两家做像素级结论；下面"行业通行做法"一节凡涉及它们的，均标注为未取证。
- Jobright 移动端未取证（本次只跑桌面）。

---

## 2. 行业通行做法（标注证据强度）

| 做法 | 证据 |
| --- | --- |
| 筛选态进 URL，可分享可回退 | Jobright 实测（`?jobTypes=1`） |
| 分类导航常驻左栏，选中项加粗 | Jobright 实测 |
| 筛选条内联在结果上方，选中即生效 | Jobright 实测 |
| 已选条件以可删除 chip 回显 | 未取证（Jobright 该页未出现多选）；通行做法，保留我们的 chip 行 |
| 结果计数 + 排序在结果区顶部 | Jobright 有计数（数据条），排序未取证 |
| 移动端筛选收进底部/右侧抽屉 | 未取证；通行做法 |

---

## 3. 落到 Liorvix 的决定

我们的处境和 Jobright 有三处不同，决定因此不同：

1. **登录后才可见**（`job-access.ts`），没有 SEO 压力 → 筛选项可以用查询参数，不必做成路由。
2. **对象是留学生**：地区（国家/州）、Sponsorship、毕业年份/校招社招 是**决策级**筛选；行业大类价值低于 Jobright，因为我们的库靠"方向"组织。
3. **我们的数据密度低**（每类岗位数量远小于 Jobright），左栏必须**带数量**，否则用户点进去空空如也。

据此定版：

| 层 | 我们的做法 | 与标杆的差异及理由 |
| --- | --- | --- |
| 左栏 | 「方向」树 + 「地区」列表，均带实时数量；选中项加粗 + 左侧 2px 墨色条 | 用方向替代行业大类：我们的库就是这个组织方式 |
| 顶部筛选条 | 搜索框 + 地区 / 类型 / Sponsorship / 公司 四个下拉 + 排序 | 加入 Sponsorship，留学生核心变量 |
| 生效方式 | 下拉即生效；已选条件在结果上方以可删除 chip 回显 | 沿用我们现有 chip，补上"看得见" |
| URL | 全部筛选写入 `?region=&direction=&type=&sponsor=&company=&q=&sort=` | 可分享、可回退；和 Jobright 同思路 |
| 结果区 | 计数 + 排序在顶部；单列卡片 | 与 Jobright 一致 |
| 移动端 | 顶部「筛选」按钮打开底部抽屉 | 桌面侧栏在移动端折叠 |
| 空态 | 显示"当前条件下 0 个"，给"放宽 Sponsorship"等一键放宽 | Jobright 未取证；我们需要，因为库存小 |

### 明确不做

- 不做 Jobright 那种「Total Openings / New Openings Today」大数字条：我们的库存量级撑不起这个数字，写出来是自曝其短；改为结果区的真实计数。
- 不做订阅留资卡：注册用户已经在产品里，留资是营销页的事。
- 不复制薄荷绿与渐变 Hero：品牌色仍是近黑 + 陶土。

---

## 4. 验收标准

1. 1440 宽桌面：左栏 240px、结果区自适应、卡片单列，首屏可见 ≥3 张卡。
2. 任一筛选改动后：URL 变化、结果计数变化、选中条件以 chip 回显，刷新后状态保持。
3. 390 宽移动端：左栏收起为「筛选」按钮，卡片单列，无横向滚动。
4. 空结果：给出计数 0 + 至少一条"放宽条件"的建议动作。
