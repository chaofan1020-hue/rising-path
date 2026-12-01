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

## 3. 真实样本验收结果（400 条）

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

| 步 | 做什么 | 验收标准 |
|---|---|---|
| 1 | 加三列（可空、带 `if not exists`，不动现有读写路径） | 迁移后站点无报错、`pnpm run ts-check` 无新增错误 |
| 2 | 生产库小批回填 2,000 条（按 `source_tier='S'` 优先），只用 `UPDATE ... WHERE requirements_structured IS NULL` | 2,000 条里 ≥95% 有 ≥3 条 requirements；抽查 50 条碎片率 0 |
| 3 | 全量回填（分批 2,000，可中断可续跑），写入 `requirements_parser_version` | 全量 ≤1 小时；失败可重入 |
| 4 | 详情页改造 | 不再渲染整段 `requirements` 文本；改为区块卡片 + 顶部 facet chips；旧字段保留作回退 |

**回填优先级**：`source_tier` S → A → B → C，同级按 `last_seen_at desc`。用户看到的岗位先结构化。

**幂等与安全**：
- 只写新列，不碰 `requirements` / `description` 原文，随时可整体置空重跑
- `UPDATE` 带 `requirements_structured IS NULL` 条件，重复执行无副作用
- 解析器确定性、无网络、无 LLM，不产生不可复现结果
- 不改变任何上下架状态（遵循项目 `docs/job-company-field-connector-runbook.md` 的分层与生命周期保护要求）

## 6. 已知限制（下一轮要补的）

1. **归属不完美**：上游 `requirements` 字段混入整篇描述时，若原文没有显式职责标题，职责条目会落在 `requirements` 下。51.2% 能分离出职责区块，其余会合并展示。
2. **技能词表只有 60 项**，偏软件/通用职能；护理、贸易、制造等细分行业覆盖不足。
3. **不做语义归并**：`"Experience with React"` 和 `"React experience required"` 是两条，不会合并。
4. **没有 LLM 兜底**：对切不出条目的 0%（实测）没问题，但对只有 4–5 条的岗位，语义补全需要 LLM，属于可选增强，不是当前必需。
5. **未处理多语言**：非英文岗位（少量）词表不适用。

## 7. 与采集链路的关系

结构化与采集拓扑**完全解耦**：只读 `jobs_v3` 已有文本，不改采集器、不改 feed、不影响新鲜度。因此可以随时暂停/回滚，不影响正在稳定运行的采集链路（各档 p95 新鲜度 S 5.9 / A 9.8 / B 19.9 / C 36.7 分钟）。
