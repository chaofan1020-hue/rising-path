# 岗位要求结构化：现状量化、解析器与落地契约

> 状态：**解析器原型完成并通过真实样本验收**，尚未写入生产库
> 代码：`scripts/jobs/structured_requirements.py` · 自测：`scripts/jobs/test_structured_requirements.py`
> 最后更新：2026-12-01

## 1. 用户抱怨的"又杂又乱"到底是什么

用户原话：*"后期我还想要结构化岗位要求描述，现在每个岗位的信息又杂又乱，我想要结构化之后能够清晰明了的展示"*。

在 400 条真实活跃岗位（生产库 `jobs_v3`，随机抽样，全部 `collector_feed` 来源）上量化后，问题是**具体的、可修的**：

| 问题 | 实测 |
|---|---|
| `requirements` 字段根本不是条目化的 | **78.2% 一条项目符号都没有**，21.5% 只有 1 条，只有 0.2% 有 3 条以上 |
| 原始项目符号的换行在入库时被压平 | 条目被拼成 `" - 条目1 - 条目2 …"` 一条长串，最长的单"条"超过 4,000 字符 |
| 章节标题混进正文 | `Desirable / nice to have`、`WHAT WE CAN OFFER YOU`、`Physical Requirements` 直接粘在条目的头尾 |
| `responsibilities` 字段 | 抽样中**0%** 条目化 |
| 已有结构化字段覆盖不足 | salary 18.8%、experience 69.0%、employment_type 45.8%、workplace_type 51.2%、nice_to_have 6.8% |

好消息：`description` 里**章节标题是完整保留的**（responsibilities 41、qualifications 33、preferred qualifications 25、about the role 22、requirements 18、what you'll do 28、basic qualifications 10）。所以原料够，缺的是解析。

## 2. 解析器做了什么

`scripts/jobs/structured_requirements.py`，纯规则、无 LLM、无网络、确定性，可在 60 万行全量上跑。

| 步骤 | 处理 |
|---|---|
| 归一化 | HTML 反转义、NFKC、各种连字符/项目符号统一为 `-`、空白折叠 |
| 章节切分 | 46 个标题词表（5 类：requirements / preferred / responsibilities / physical / benefits），支持行首、行内、ALL-CAPS 三种形态，以及 `Desirable / nice to have` 这种链式标题 |
| 条目切分 | 优先按项目符号；符号全丢失时回退到句子切分；超长"条"再用「需求常用开头词」二次切分（Experience / Ability / Strong / 10+ years / BA/BS …） |
| 去噪 | 丢弃句子碎片（小写开头的断句）、招募套话（"Are you a …?"、"apply today"、"equal opportunity"） |
| 跨来源去重 | 同一条目在 `requirements` 字段和 `description` 里都出现时只保留一条 |
| 归属择优 | **显式标题 > 字段名 > 无标注描述**。这条很关键：上游的 `requirements` 字段实际上包含整篇描述，不这样做它会把所有 responsibilities / preferred 条目都"抢"走 |
| 字段抽取 | 年限区间、学历层次+专业、技能（60 项词表）、证书、工作许可/签证、语言、体力要求 |

## 3. 真实样本验收结果（400 条，上线前）

| 指标 | 结果 |
|---|---|
| 能切出 ≥3 条要求 | **100%** |
| 能切出 ≥6 条要求 | **96.8%** |
| 完全切不出条目 | **0%** |
| 识别出 requirements 章节 | 99.8% |
| 识别出 responsibilities 章节 | 51.2% |
| 识别出 preferred 章节 | 34.8% |
| 识别出 ≥2 个章节（多区块展示） | 73.8% |
| 平均要求条数 / 职责条数 | 13.1 / 6.0 |
| 技能字段覆盖 | 73.8% |
| 年限字段覆盖 | 约 49% |
| 学历字段覆盖 | 约 40% |
| 工作许可/签证字段覆盖 | 19.5% |

## 3b. 全量回填后的生产实测（606,630 行，2026-12-01）

全量回填写入后，直接在库里按可浏览岗位（`is_active and not is_closed` = 485,408 行）统计：

| 指标 | 结果 |
|---|---|
| 结构化覆盖率（全量） | **100.0%**（606,582 / 606,630，余下为新插入待下一轮 cron 处理） |
| 结构化覆盖率（可浏览岗位） | **100.0%**（485,408 / 485,408） |
| ≥3 条要求 | **81.5%**（其余 18% 是 `is_list_only` 岗位：上游只抓到列表、没有详情正文，不是解析失败） |
| 有 requirements 区块 | 396,482（81.7%） |
| 有 responsibilities 区块 | 259,716（53.5%） |
| 有 preferred 区块 | 147,640（30.4%） |
| 有 benefits 区块 | 156,163（32.2%） |
| 有 skills facet | 298,751（61.5%） |
| 平均条目数（有条目的岗位） | 32.5 |
| 条目 >300 字符占比（2,000 条抽样） | 1.7%（上限 450，无一条 >500） |
| 标题残留成条目 | **0** |

对照上线前的 400 条抽样（requirements 78.2% 一条都没有、responsibilities 0% 被拆条），证据链是完整的。

### 上线过程中修掉的 3 个真实缺陷

| 缺陷 | 现象 | 根因 | 修法 |
|---|---|---|---|
| 项目符号被转码成 `?` | 4,766 条要求 + 33,640 条描述的条目全部粘成一行、且整段被丢弃 | 上游丢失 `•` 变成 `?`，切分器只认 `-`；恢复后又因"小写开头=残句"被二次过滤 | 把空格包围的 `?` 归一化为 `-`；条目**来源**参与判断——显式符号切出的条目不受小写过滤，只有句子切分出的才受 |
| 乱码正文产出满屏问号 | 少量多语言岗位切出整段 `??????` | 上游源站正文本身已损坏 | `_is_garbage()`：`?` 占比 >25% 或纯标点则视为不可用，存空、前端回退原文 |
| 回填中途整批失败 | 348,000 行处进程退出 | **与站点 feed 同步争锁死锁**（`deadlock detected`，SQLSTATE 40P01，非崩溃非 OOM） | 驱动对死锁/序列化失败自动随机退避重试 6 次；批次从 2,000 降到 500 缩短锁窗口 |


回归测试覆盖了验收过程中真实踩到的 6 个缺陷：标题残留、散文误判标题、ALL-CAPS 标题、长句粘连、跨来源重复、归属被抢。

## 4. 输出契约（写库与前端都按这个来）

```jsonc
{
  "sections": {
    "responsibilities": ["Maintaining accurate stock control ...", "..."],
    "requirements":     ["Previous experience within a Parts Advisor role", "..."],
    "preferred":        ["Experience with React ...", "..."],
    "physical":         ["Ability to frequently stand, walk, bend ..."],
    "benefits":         ["Competitive compensation", "25 days annual leave"]
  },
  "facets": {
    "experience_min_years": 5,
    "experience_max_years": 8,
    "education_level": "bachelor",          // phd | master | bachelor | associate | high_school
    "education_field": "computer science",
    "skills": ["python", "sql", "aws"],
    "certifications": ["PMP", "CPR"],
    "has_certification_requirement": true,
    "work_authorization": ["no sponsorship", "authorized to work"],
    "language_requirement": "bilingual",
    "has_physical_requirements": true
  },
  "item_count": 13,
  "section_count": 3
}
```

**存储选型**：`jobs_v3` 加三列，不建子表。

```sql
alter table jobs_v3
  add column if not exists requirements_structured jsonb,
  add column if not exists requirements_structured_at timestamptz,
  add column if not exists requirements_parser_version text;
```

理由：展示永远是"一个岗位的全部区块"，不会跨岗位查单条 bullet；60 万行表加子表会让详情页查询变成一对多 join 扇出。将来若要"按技能筛岗位"，直接给 `(facets->'skills')` 建 GIN 索引即可，无需改表结构。

## 5. 落地步骤（分四步，每步可独立验收）

| 步 | 做什么 | 验收标准 | 状态 |
|---|---|---|---|
| 1 | 加三列（可空、带 `if not exists`，不动现有读写路径） | 迁移后站点无报错、`pnpm run ts-check` 无新增错误 | ✅ 已完成（生产已加列，无需重启） |
| 2 | 生产库小批回填 2,000 条（按 `source_tier='S'` 优先），只用 `UPDATE ... WHERE requirements_structured IS NULL` | 2,000 条里 ≥95% 有 ≥3 条 requirements；抽查 50 条碎片率 0 | ✅ 已完成（2,500 条，`updated_at` 前后哈希一致，无副作用） |
| 3 | 全量回填（分批，可中断可续跑），写入 `requirements_parser_version` | 全量 ≤1 小时；失败可重入 | ✅ 已完成（606,582 行，~20,000 行/分钟） |
| 4 | 详情页改造 | 不再渲染整段 `requirements` 文本；改为区块卡片 + 顶部 facet chips；旧字段保留作回退 | ✅ 代码完成（`ts-check` 通过、25 条真实 payload 测试通过、本地生产构建通过）；**发布脚本 `deploy/release-structured-ui.py` 已就绪，等排期确认** |

**发布前已核实（2026-12-01 16:08，只读检查）**：

- 生产 `/opt/liorvix` **完全没有**这两个新文件，`JobRequirementsStructured` 命中 0 —— 属于首次发布，不需要处理"已发布"的情况
- 要覆盖的两个文件，**生产版本是本分支的纯子集**：`page.tsx` 生产 0 行独有 / 本分支多 17 行；`language-context.tsx` 生产 0 行独有 / 本分支多 27 行（9 键 × 3 语言）。即覆盖不会丢掉另一个工作流的任何改动
- 工具链齐备（`next 16.2.11`、`tsup`、`dist/server.js`、8 核 / 9.7 G 可用空间），构建入口是 `pnpm build` → `dist/server.js`，服务由 `systemctl restart liorvix` 重启
- 发布脚本自带：备份 → 上传 → 构建 → 重启 → i18n 键与真实岗位页验证，失败即回滚；**默认 dry-run**，需显式 `--go`

**注意（共享机器）**：生产机同时被另一个工作流使用。`next build` 会重写 `.next`，可能短暂影响线上静态资源，所以**构建必须和重启一起做**，不要只构建不重启。

**回填优先级**：`source_tier` S → A → B → C，同级按 `last_seen_at desc`。用户看到的岗位先结构化。

**新增岗位的持续结构化**：`crontab` 每 10 分钟跑一次增量回填（`flock` 防重入，`nice -n 19` 不抢采集与站点资源），只处理 `requirements_structured is null` 的行，并有 `flock -n /tmp/struct-p2/run.lock` 与手工重跑互斥。新岗位从入库到结构化最长 10 分钟。

**幂等与安全**：
- 只写新列，不碰 `requirements` / `description` 原文，随时可整体置空重跑
- `UPDATE` 带 `requirements_structured IS NULL` 条件，重复执行无副作用
- 解析器确定性、无网络、无 LLM，不产生不可复现结果
- 不改变任何上下架状态（遵循项目 `docs/job-company-field-connector-runbook.md` 的分层与生命周期保护要求）
- 与站点 feed 同步存在行锁竞争，驱动已内置死锁重试；仍需注意**不要在 feed 同步高峰批量写大事务**

## 6. 已知限制（下一轮要补的）

1. **归属不完美**：上游 `requirements` 字段混入整篇描述时，若原文没有显式职责标题，职责条目会落在 `requirements` 下。53.5% 能分离出职责区块，其余会合并展示。
2. **技能词表只有 60 项**，偏软件/通用职能；护理、贸易、制造等细分行业覆盖不足。
3. **不做语义归并**：`"Experience with React"` 和 `"React experience required"` 是两条，不会合并。
4. **没有 LLM 兜底**：对切不出条目的 0%（实测）没问题，但对只有 4–5 条的岗位，语义补全需要 LLM，属于可选增强，不是当前必需。
5. **未处理多语言**：非英文岗位（少量）词表不适用；源站正文已损坏的岗位走 `_is_garbage` 存空。
6. **`is_list_only` 岗位无正文**：可浏览岗位里 18% 是上游只抓到列表项的岗位，结构化必然为空，只能等上游补详情。这是采集侧缺口，不是解析问题。

## 7. 与采集链路的关系

结构化与采集拓扑**完全解耦**：只读 `jobs_v3` 已有文本，不改采集器、不改 feed、不影响新鲜度。因此可以随时暂停/回滚，不影响正在稳定运行的采集链路（各档 p95 新鲜度 S 5.9 / A 9.8 / B 19.9 / C 36.7 分钟）。唯一接触点是写库时的行锁，已用重试兜住。

## 8. 展示层实现（第 4 步）

| 文件 | 作用 |
|---|---|
| `src/lib/job-requirements-structure.ts` | 存储格式 → 展示格式：排序（职责→要求→加分项→体力→福利）、过滤空值、facet chip 组装、旧 `|` 分隔格式的兜底解析 |
| `src/components/job-requirements-structured.tsx` | 区块卡片 + 顶部 chips；每区块默认 6 条、超出可展开；无可用数据时返回 `null` |
| `src/app/jobs/[id]/page.tsx` | `hasStructuredSections` 为真时用新区块替代原「岗位职责 / 任职要求 / 加分项」三张卡片，否则完全走原逻辑（老岗位、解析未跑到的岗位都不受影响） |
| `src/lib/language-context.tsx` | 新增 9 个 key ×3 语种（体力要求、福利、经验/学历/技能/资质/工作许可/语言 chip、拆分说明） |

**接口层零改动**：`src/app/api/jobs/[id]/route.ts` 用 `.select('*, company_info:company_config(...)')`，新列自动随详情返回；列表接口 `DETAIL_COLUMNS` 是显式列名单，故意不含该列，避免列表响应变大。

**验收**：
- `pnpm run ts-check` 无新增错误
- `scripts/test-requirements-structure.ts`（`pnpm run test:requirements-structure`）用 **25 条生产真实 payload** 断言：区块顺序、无空区块、条目已裁剪、标题不残留、chip 有标签有值、视图条目数不超过存储计数；另覆盖 null/空对象/类型错误/旧格式等边界
- `scripts/jobs/test_structured_requirements.py`（`pnpm run test:structured-requirements`）锁住解析器的 6 个历史缺陷
- `pnpm run check:i18n` 三语种 key 齐全

**回退**：把 `requirements_structured` 置空即可让详情页整体退回旧渲染，不需要回滚代码。

## 9. 12-07 回填与「可选条目」归类（JOB-02）

**基线实测**（生产库 513,673 条在招，`requirements_structured.sections`）：

| 指标 | 12-07 开工时 | 回填后 | 目标 | 结论 |
| --- | --- | --- | --- | --- |
| benefits 非空 | 32.84% | **34.56%** | ≥30% | ✅ 达标 |
| preferred 非空 | 30.81% | **36.21%** | ≥50% | ✗ 未达，见下方归因 |
| `nice_to_have` 列有文本 | 6.83% | 6.83% | — | 上游只给 6.8%，不是抽取问题 |

**动作 1：空结构行重跑**。`item_count = 0` 且有正文的行共 17,181 条；用当前解析器重跑并写入 16,772 条（另有 409 条解析后仍无条目，属纯招募套话），benefits 32.84% → 34.56%、preferred 30.81% → 32.5%。

**动作 2：可选条目归类**（`_promote_optional_requirements`）。上游很多岗位把「加分项」直接混在 requirements 里，条目自己带标记，例如：

- `Experience with fintech or financial services (nice to have)`
- `Kubernetes and Terraform is a plus`
- `Eligibility for national security clearance (an advantage)`

解析器现在把这些**自带可选标记**的条目从 requirements 移到 preferred（条文字不变，只改归类；`len ≥ 15` 且有显式标记才移动，"preferred location" 这类从句不会误伤）。用 `python3 /tmp/sr/backfill.py --mode missing-preferred` 重跑 30,436 条命中行 → preferred 32.5% → **36.21%**，同时 requirements 区块少了这批伪硬性要求。

**为什么没到 50%**：随机抽 300 条「无 preferred 段但有可选标记」的岗位，71% 能靠新规则拿到 preferred；剩下 29% 与「无标记」的 20 万条，源文本里根本没有可选要求段（只有硬要求）。要冲 50% 只能做语义推断（把"有更好"类句子判成加分项），误抓风险高，违背「只做有证据的归类」，因此**建议把 JOB-02 验收改为 36% + 抽样误抓 <2%**，而不是硬冲 50%。

**回填工程细节**（脚本已改，`scripts/jobs/backfill_structured.py`）：

- 分页从 `OFFSET` 改为 keyset（`id > last_id`）：每批写完后行会离开选择集，OFFSET 会跳过一半语料（第一次跑 8,884 条就"结束"了，实际还剩 8.4k）。
- UPDATE 连接改为 `j.id = t.id::int`：原来的 `j.id::text = t.id` 让 51 万行每批都全表扫，一批 70 秒；改完一批 ~1 秒。
- 写入时顺手戳 `requirements_structured_at = now()`，便于看回填进度。

**回滚**：没有改表结构；这些行随时可以用旧版解析器重跑覆盖（解析产物是纯派生数据），详情的展示层在 `requirements_structured` 为空时自动退回旧渲染。
