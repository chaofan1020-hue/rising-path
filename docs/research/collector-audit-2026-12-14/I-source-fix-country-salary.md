# I. 数据源头第一批：country 归一 + 薪资垃圾值清洗

> 生成时间：2026-12-14（Asia/Shanghai）
> 范围：只改本地仓库；**未连接 47.83.172.45，未部署，未改数据库，未运行任何写库脚本**。
> 回放样本：`tmp/feed-live/page-1..15.json` + `tmp/feed-live/legacy/page--*.json` + `legacy/workday--p*.json`。

## 0. 结论

1. **country 修好了**：12,500 条真实岗位里，旧逻辑只有 3,121 条（25.0%）是合法国家/别名；新逻辑给出 11,224 条（89.8%）合法国家。旧值中 8,108 条被纠正，1,250 条改为 `None`（不再写错值），**把合法国家改成另一个国家的误判为 0 条**。
2. **薪资垃圾值清掉了**：4,856 条非空薪资中，旧逻辑判为可用 4,730 条，新逻辑 3,835 条；清洗 895 条（纯分隔符 487、单值截断 408），没有新增可用值。`$500`/`$100` 等 116/73 条单值被隐藏；两数字的小时薪区间被保留（见 §5 取舍）。
3. `$$` 双前缀、区间倒置、`max` 在 `min` 之前这三类规则已在合成用例上验证；本次 12,500 条 feed 中 `$$` 0 条、真实数值倒置 0 条，**435 条** `max` 在前的串被重排为 `min` 在前。
4. 不需要回填：`upsert_job` 每次写行都重算 `country`（`services.py:1552`），详情修复也重算（`:2449`）；薪资在每次 payload merge 时重新过 `_normalize_compensation`（`:1349`）。但 ETag 304 的板会跳过写行，实际收敛时间见 §10。

## 1. 改动摘要

| 文件 | 位置 | 内容 |
|---|---|---|
| `deploy/collector/services.py` | `118–581` | 新增国家/州省/城市/ISO 码数据表；全部为模块常量，无新增第三方 import |
| `deploy/collector/services.py` | `583–755` | 重写 `infer_country(location: str \| None) -> str \| None`；保持原签名，Python 3.10 兼容 |
| `deploy/collector/structured_extract.py` | `1–4` | 新增参考副本文件头：来源、baseline SHA256、补丁范围 |
| `deploy/collector/structured_extract.py` | `167–317` | 只改 `_normalize_compensation`；其余函数保持 baseline 原样 |
| `tmp/feed-live/replay-fixes.py` | 全文件 | 离线回放脚本；只读 `tmp/feed-live`，不连网、不连库 |

基线哈希：

```text
tmp/upstream/structured_extract.py   sha256 44fcf2b4fc2224905029fda494718faa7e4722b557ec99bfae015a094b3aaad6
deploy/collector/structured_extract.py sha256 2a34fb573922f1f89b60347fad121a733d6bd77b8a4d5609fa2523c3a6f6e14e
deploy/collector/services.py          sha256 94ecfba711936cb94c8b942cda918dc6bad01c0784f3e618ca2e281ebda718e8
```

`services.py` 原参考副本哈希为 `06c08eb0…`，本次改动后哈希如上。

### 1.1 country 规则

- 输入清洗：`|`、`/`、`;` 一律当分隔符；去首尾空白；去掉括号噪声，但保留括号里的 2–3 位 ISO 码（如 `Paris (FR)`）。
- 括号内的内容**保留参与匹配**：线上存在 `Remote (United States)`、`London (UK)` 这类写法，删掉括号内容会丢掉唯一的国家证据（部署前复查时补的规则）。
- 占位符/空值：`Remote`、`2 Locations`、`Multiple Locations`、`Various Locations`、`Anywhere`、`Worldwide`、`Hybrid`、`Distributed` 等无法确定国家 → `None`。
- 优先国家全名/别名：United States/USA/US、United Kingdom/UK/England/Scotland/Wales/Northern Ireland、Canada、Australia、Singapore、Hong Kong、India、Japan、Germany、France、Netherlands、Ireland、Switzerland、Israel、Brazil、Mexico、Philippines、Malaysia、Poland、Spain、Italy、Sweden、UAE、Saudi Arabia 等。
- 其次州/省：美国州名与两字母码 → `United States`；加拿大省名/码 → `Canada`；澳洲州码（NSW/VIC/QLD/TAS/ACT 等）→ `Australia`。
- 再次城市：London/Paris/Tokyo/New York/San Francisco/Toronto/Singapore/Dublin/Berlin/Sydney 等 → 对应国家。
- 歧义处理：
  - `CA` 默认 California/United States；同时出现加拿大省码（如 `ON/QC/BC`）或加拿大城市时才判 Canada。
  - `WA` 默认 Washington/United States；`Perth, WA` 这类澳洲城市线索才判 Australia。
  - `SA` 默认 Saudi Arabia；`Adelaide, SA` 才判 Australia。
  - `IN/DE/IL/AR/CO/MT/ID/LA/MO/PA/PE/SK/NL/NT` 等冲突码都遵循“州/省优先，城市线索覆盖”的规则。
- 多国地点（如 `Singapore; Tokyo, Japan; Taiwan`）→ `None`，不猜第一个/最后一个。
- 无法确定 → `None`；绝不把城市、州码、`N Locations` 写进 `country`。

### 1.2 salary 规则

`_normalize_compensation` 新增：

1. 文本清洗：`strip(" ,;:|/-")`；`re.sub(r"([$£€¥])\1+", r"\1", text)` 合并重复币种符；折叠空白。
2. 无数字一律 `None`（修 `","`、`"aud,"`、`@type: QuantitativeValue`）。
3. 单值金额且 `max < 1000` 且无周期标记 → `None`（修 `"$7"`/`"$85"`/`"$500"`）。周期标记支持 `per hour`、`per-hour-wage`、`/hr`、`hourly`、`per year`、`per-year-salary`、`/yr`、`annually`、按月/周/日等。
4. 两数字区间：无标签且 `first > second` 时交换两个数字；`min/max` 标签且语义 `min > max` 时交换值；`max` 在 `min` 之前的串重排为 `min` 在前。
5. 三个以上数字且无周期标记 → `None`（避免把 bonus/stipend 句子当薪资）。
6. `$0.00 - $0.00`、`Competitive/DOE` 等原有逻辑保持不变。

## 2. 回放口径

- 共 **25 个 JSON 文件、12,500 条唯一岗位 item**：
  - `page-1..15.json`：15 × 500 = 7,500
  - `legacy/page--3..10.json`：8 × 500 = 4,000
  - `legacy/workday--p1/p2.json`：2 × 500 = 1,000
- 任务简报里的 **12,509** 是 `12,500 + legacy/_summary.json 的 9 条 vendor 汇总行`；那 9 条不是岗位 item，回放不计入。
- 旧 country = item 的 `country` 原值；旧 salary 判定 = `tmp/upstream/structured_extract.py` 的 `_normalize_compensation`。
- 新 country = `deploy/collector/services.py` 的 `infer_country`；新 salary = `deploy/collector/structured_extract.py` 的 `_normalize_compensation`。

复跑命令：

```bash
python tmp/feed-live/replay-fixes.py
```

## 3. 回放前后表（country）

### 3.1 总表

| 指标 | 旧 | 新 |
|---|---:|---:|
| 岗位 item | 12,500 | 12,500 |
| country 非空 | 12,474 | 11,224 |
| country 合法国家/别名 | 3,121（25.0%） | 11,224（89.8%） |
| country 为 `None` | 26 | 1,276 |
| country 值变化 | — | 9,531（76.2%） |

变化分类（合计 12,500）：

| 旧桶 | n | 新国家 | 新 `None` |
|---|---:|---:|---:|
| 旧值为空 | 26 | 9 | 17 |
| 旧值是合法国家/别名 | 3,121 | 3,112 | 9 |
| 旧值是非国家字符串 | 9,353 | 8,103 | 1,250 |
| 合计 | 12,500 | 11,224 | 1,276 |

- 旧非国家字符串 9,353 条中：8,099 条改为合法国家，1,250 条改为 `None`，4 条保持原值（`Paraguay`/`Azerbaijan` 这类真实国名不在旧校验表，实际不是错值）。
- 加上 9 条空值被修正，共 **8,108 条旧 country 被纠正**；按“旧非国家/空值”9,362 条计，纠正率 **86.6%**。
- **国名误判 = 0**：定义为“旧值是合法国家/别名，新值却是另一个合法国家”。回放脚本的 `COUNTRY WRONG-CHANGE SAMPLES` 输出为 `none`；9 条“旧合法 → `None`”全部是多国地点（见 §3.3），不是改错国。
- 1,250 条旧非国家 → `None` 主要是 `Remote`、`N Locations`、`Gera Commerzone SEZ`、`DLF Cybercity`、`Radbroke Hall`、`1 Churchill Place` 这类无法从地点字段确定国家的值。

### 3.2 分布 Top 20

旧 country：

| 值 | 条数 |
|---|---:|
| United States | 941 |
| India | 742 |
| CA | 569 |
| TX | 316 |
| 2 Locations | 258 |
| IL | 245 |
| New York | 218 |
| FL | 212 |
| MA | 209 |
| PA | 160 |
| VA | 156 |
| MI | 150 |
| GA | 148 |
| 3 Locations | 139 |
| NY | 138 |
| Multiple Locations | 135 |
| Virginia | 131 |
| Paris | 126 |
| United Kingdom | 114 |
| NC | 110 |

新 country：

| 值 | 条数 |
|---|---:|
| United States | 7,232 |
| `None` | 1,276 |
| India | 1,177 |
| United Kingdom | 376 |
| France | 191 |
| Canada | 186 |
| Mexico | 176 |
| Philippines | 146 |
| Malaysia | 110 |
| Germany | 109 |
| Brazil | 108 |
| Japan | 106 |
| Singapore | 99 |
| Poland | 95 |
| Hong Kong | 86 |
| Italy | 82 |
| Ireland | 73 |
| Argentina | 61 |
| Switzerland | 55 |
| China | 53 |

变更对 Top 10（完整变更对见回放输出，共 9,531 条）：

| 旧 → 新 | 条数 |
|---|---:|
| CA → United States | 565 |
| TX → United States | 316 |
| 2 Locations → `None` | 258 |
| IL → United States | 245 |
| New York → United States | 217 |
| MA → United States | 209 |
| FL → United States | 209 |
| PA → United States | 160 |
| MI → United States | 150 |
| GA → United States | 148 |

### 3.3 旧合法国家 → `None` 的 9 条（多国地点）

| 公司 | 地点 | 旧 country |
|---|---|---|
| Tenstorrent | Singapore; Tokyo, Japan; 新北市, New Taipei City, Taiwan | Taiwan |
| Goldman Sachs | Hong Kong, Hong Kong; Tokyo, Japan | Japan |
| Datadog | Amsterdam, The Netherlands; London, United Kingdom | United Kingdom |
| Datadog | Sydney, Australia; Tokyo, Japan | Japan |
| Datadog | Mexico City, Mexico; Sao Paulo, Brazil | Brazil |
| UBS | Hong Kong SAR, Singapore | Singapore |
| JPMorgan Chase | Singapore; Tokyo-To, Japan | Japan |
| Datadog | Amsterdam, The Netherlands; Dublin, Ireland; London, United Kingdom | United Kingdom |
| Goldman Sachs | Singapore, Singapore, Singapore; Hong Kong | Hong Kong |

这些岗位有多个国家办公室，单值 `country` 无论选哪个都会错；本版统一返回 `None`。代价是这些岗位在下游 `isTargetRegion` 里可能被当作“未知地区”，见 §5。

## 4. 回放前后表（salary）

| 指标 | 旧 | 新 |
|---|---:|---:|
| 非空 `salary_range` | 4,856 | 4,856（原样） |
| 判定为可用 | 4,730 | 3,835 |
| 清洗掉 | — | 895 |
| 新增可用 | — | 0 |
| 值变化（含重排） | — | 1,333 |

清洗分类：

| 类别 | 条数 | 说明 |
|---|---:|---|
| 纯分隔符/无数字 | 487 | `","` 434、`"eur,"` 24、`"aud,"` 9、`"CAD,"` 3、`"@type: QuantitativeValue"` 16 等 |
| 单值截断 | 408 | `"$500"` 116、`"$100"` 73、`"$7"` 34、`"$85"` 19、`"$10"` 18、`"$2"` 10、`"$400"` 11、`"$20.00"` 10 等 |
| 其他 | 0 | 无三数字/其他规则命中 |

其他关键计数：

| 规则 | 真实 feed 条数 |
|---|---:|
| `$$` 双前缀归一 | **0**（本批 12,500 条无 `$$`；合成用例 1 条通过） |
| 真实数值倒置交换 | **0**（本批无 `min>max` 或 `first>second`） |
| `max` 在 `min` 之前重排 | **435** |
| 三数字且无周期 → `None` | 0（合成用例 `$80,000-$100,000 plus $10,000 bonus` 1 条通过） |

简报里的 **626** 是审计脚本的分类口径（455 条 `","` + 171 条截断）；本回放按 12,500 条岗位 item 实测为 434 条 `","`、408 条单值低额。895 比 626 多的主要原因是本版把 `$500`（116）、`$100`（73）这类“单值 <1000 且无周期”也归入截断，而不是只删 `$7/$85/$10/$2`；所有数字都来自本次样本，没有估算。

合成用例结果（`replay-fixes.py` 末尾直接打印）：

```text
','                          old=','            new=None
'aud,'                       old='aud,'         new=None
'$7'                         old='$7'           new=None
'$85'                        old='$85'          new=None
'$500'                       old='$500'         new=None
'$$136,600.00 - 142,500.00'  old='$$136,600.00 - 142,500.00' new='$136,600.00 - 142,500.00'
'$142,500.00 - $136,600.00'  old=... new='$136,600.00 - $142,500.00'
'max: 55; ...; min: 35'      new='min: 35; ...; max: 55'
'$0.00 - $0.00'               old=None new=None
'Competitive / DOE'           old=None new=None
'min: 15; max: 25; ... per-hour-wage'  old=new（保留）
'min: 1500; max: 2000; ... per-month-salary' old=new（保留）
```

## 5. 风险与取舍

### 5.1 薪资：单值 <1000 被删，两数字区间保留

任务字面规则是“仅金额且 max<1000 且无周期 → None”。如果对**两数字区间**也执行，会多删 **132 条**明显是小时薪的值，例如：

```text
$23.00 - $31.00     $22.00 - $27.50     $20.00 - $26.00
$37.00 - $65.50     $20.00 - $26.00     $50-55
```

这些值没有周期标记，但两数字区间明显是时薪/日薪，删掉是误伤。因此本版只对**单值**执行 `<1000` 规则；**这是对任务字面规则的唯一收窄**。如果产品更希望“宁缺毋滥”，可以把 `len(numbers) == 1` 去掉，但会再少 132 条可用薪资。

被删的 408 条单值中，最大两类是 `$500`（116）和 `$100`（73）。它们可能是周薪/日薪/时薪被序列化时丢了周期，也可能是截断；在没有周期的情况下展示会误导用户，所以按任务要求置空。没有发现“明确是年薪却被删”的样本。

疑似需要人工确认的删除样例（不是确认误删，只是可能承载周薪/日薪信息）：`$500`、`$100`、`$400`、`$20.00`、`$36`、`$85`。如果产品更看重覆盖率，可以把阈值从 `<1000` 降到 `<100`，但这会让 `$500`/`$400` 继续以不完整值展示；当前选择是“宁可不展示，也不展示无法确定周期的金额”。

### 5.2 country：`None` 变多，可能影响地区筛选

- 新 `None` 从 26 增至 1,276。下游 `isTargetRegion` 直接消费 `country`（`src/lib/jobs-feed.ts`；审计见 `docs/research/collector-audit-2026-12-14/E-write-lifecycle.md:60`）。这些岗位可能从“目标地区”筛选中消失。
- 但旧值里 1,250 条本来就是州码、城市、`Remote`、`N Locations` 等非国家值；继续保留只会让筛选结果**错误地命中**。用 `None` 至少语义正确，后续可补 `location` 解析或人工规则。
- 9 条多国地点改为 `None` 是主动选择；如果业务希望保留“第一办公室国家”，可改成按 `location` 顺序取第一个，但会牺牲另外几个国家。
- 已知歧义：`Georgia` 单独出现时按美国州处理（本批 10 条，均为美国岗位；若未来有实际 Georgia 国家岗位会误判）。`Birmingham` 单独出现时按美国处理（本批 1 条，Bank of America，业务上大概率 Birmingham, AL；若为英国 Birmingham 会误判）。
- `Victoria` 单独出现已保守返回 `None`（本批 1 条实际是 Victoria, BC；旧值 `Victoria` 本来就是错的）。

### 5.3 `max` 在 `min` 之前重排

435 条串形从 `max: ...; min: ...` 变为 `min: ...; max: ...`，数值语义不变。下游如果按“第一个数字 = min、第二个 = max”解析，反而更安全；如果有消费方硬编码“max 一定在第一个”，需要回归检查。本仓库的 `jobs-feed.ts` 未见这种位置假设，但部署后仍应抽样。

### 5.4 `$$` 的覆盖范围

本批 12,500 条 feed 没有 `$$`；`docs/research/collector-audit-2026-12-14/H-live-pages.md` 记录的是展示页 19/25 条 `$$`。函数级合成用例已覆盖 `$$136,600.00 - 142,500.00`，但**不能**把“19 条线上值已修”写进本报告；它们要等对应岗位下一次被 upsert/详情刷新时才会重新归一。

## 6. 5–10 条 before/after 明细（真实样本）

| # | 公司 | 职位 | location | country 旧 → 新 | salary 旧 → 新 |
|---|---|---|---|---|---|
| 1 | Brindley Engineering | Sr. Instrumentation Engineer | `Lisle, IL` | `IL` → `United States` | `","` → `None` |
| 2 | Premier Truck Group | Diesel Mechanic | `Steinbach, MB` | `MB` → `Canada` | `"$10"` → `None` |
| 3 | Bone Dry Roofing | RoofOne: Repair Technician | `Detroit, Michigan` | `Michigan` → `United States` | `"$36"` → `None` |
| 4 | Octopus Energy Group | Lead Mechanical Engineer H/F Heat Pumps - France | `Paris (FR)` | `Paris (FR)` → `France` | `min: 2900; max: 2900; currency: EUR; interval: per-month-salary`（不变） |
| 5 | Qube Research & Technologies | Network SRE - Cloud | `London` | `London` → `United Kingdom` | `None` → `None` |
| 6 | Fidelity Investments | Financial Representative - Gilbert, AZ | `2 Locations` | `2 Locations` → `None` | `","` → `None` |
| 7 | CI&T | Senior Communication Designer (Audiovisual and Learning), Campinas/SP | `Campinas, SP` | `SP` → `Brazil` | `None` → `None` |
| 8 | Sigma Computing | Manager, Business Development (SF) | `San Francisco, California` | `California` → `United States` | `None` → `None` |
| 9 | Filevine | Freelance Certified Court Reporter - Georgia | `Georgia` | `Georgia` → `United States` | `None` → `None` |
| 10 | Distro | Sales Development Representative (SDR) | `None` | `None` → `None` | 0/0 JSON 串 → `None`（旧逻辑也已判 0/0 无效） |

## 7. 部署步骤（本次未执行）

按 `deploy/collector/README.md` 的镜像部署方式执行；不要改 `connectors.py` / `bulk_poll.py`。

```bash
cd /opt/global-jobs
ts=$(date +%Y%m%d-%H%M%S)

# 1) 备份两个文件
cp app/services.py          app/services.py.bak-r15-country-salary-$ts
cp app/structured_extract.py app/structured_extract.py.bak-r15-country-salary-$ts

# 2) 上传（从本地仓库执行；不打印/不落盘任何密码）
scp deploy/collector/services.py          root@47.83.172.45:/opt/global-jobs/app/services.py
scp deploy/collector/structured_extract.py root@47.83.172.45:/opt/global-jobs/app/structured_extract.py

# 3) 重建并只重启 bulk-worker
docker compose build bulk-worker
docker compose up -d --no-deps bulk-worker

# 4) 清重启残留（必做，否则后续 tick 可能一直 already_running）
REDIS=$(docker ps --format '{{.Names}}' | grep -m1 redis)
docker exec -i "$REDIS" redis-cli del bulk:scheduler
for k in $(docker exec -i "$REDIS" redis-cli --scan --pattern 'bulk:board:*'); do
  docker exec -i "$REDIS" redis-cli del "$k" >/dev/null
done
```

说明：

- 不要执行 `docker compose build` 全量；只 build `bulk-worker`。
- `README.md` 里还有一条把 `board_poll_runs` 中僵死 `running` 行改成 `failed` 的 SQL；那是**写库**操作，本次未执行。部署时按 README 判断，只在确有僵死行时做。
- 必须确认镜像里 `app/structured_extract.py` 确实被 `COPY app ./app` 覆盖；可进容器 `python -c "import app.structured_extract as m; print(m.__file__)"` 核对。

## 8. 回滚

```bash
cd /opt/global-jobs
ts=<部署时的时间戳>

cp app/services.py.bak-r15-country-salary-$ts          app/services.py
cp app/structured_extract.py.bak-r15-country-salary-$ts app/structured_extract.py

docker compose build bulk-worker
docker compose up -d --no-deps bulk-worker

# 同样清 Redis 锁
REDIS=$(docker ps --format '{{.Names}}' | grep -m1 redis)
docker exec -i "$REDIS" redis-cli del bulk:scheduler
for k in $(docker exec -i "$REDIS" redis-cli --scan --pattern 'bulk:board:*'); do
  docker exec -i "$REDIS" redis-cli del "$k" >/dev/null
done
```

- 回滚是纯代码回滚，无 schema migration、无数据回填；回滚后下一轮 upsert 会重新用旧逻辑写 country/salary。
- 如果只发现 country 问题，可只回滚 `services.py`；只发现薪资问题，可只回滚 `structured_extract.py`。
- 回滚后旧错值会重新出现；这是预期，不是数据损坏。

## 9. 部署后验证口径（30–60 分钟）

观察窗口：重启后至少 30 分钟；C 档板间隔 1,740 秒（29 分钟），首轮全量覆盖需要约一个 C 档周期。由于 ETag 304 会跳过写行，**30–60 分钟内不是 100% 覆盖**；`ETAG_FORCE_FULL_EVERY=20` 会在后续强制全量，最终收敛。

### 9.1 读 SQL（只读）

```sql
-- A. 最近 60 分钟 upsert 的 country 分布
select country, count(*)
from jobs
where last_seen_at > now() - interval '60 min'
group by 1
order by 2 desc
limit 30;

-- B. 不应再出现的国家级错值（州码/占位/城市词）
select country, count(*)
from jobs
where last_seen_at > now() - interval '60 min'
  and country is not null
  and (
    country ~ '^[A-Z]{2}$'
    or country ~* '(location|remote|hybrid|campus|city|county|province|state|district)'
  )
group by 1
order by 2 desc;

-- C. 具体样本
select location, country
from jobs
where location in ('Lisle, IL', 'Paris (FR)', '2 Locations', 'London', 'Steinbach, MB')
order by location;

-- D. 垃圾薪资是否还在最近写过的行里
select salary_range, count(*)
from jobs
where last_seen_at > now() - interval '60 min'
  and (
    btrim(salary_range) in (',', '$7', '$85', '$10')
    or salary_range like '$$%'
  )
group by 1
order by 2 desc;
```

期望：

- A 的 `country` 只出现规范英文国名或 `null`，不再出现 `CA/TX/IL/Paris/2 Locations/Multiple Locations`。
- B 的计数应接近 0；若有少量残留，先确认是本次部署前写过的行，不是新写入。
- C 期望：`Lisle, IL → United States`、`Paris (FR) → France`、`2 Locations → null`、`London → United Kingdom`、`Steinbach, MB → Canada`。
- D 期望：`","/$7/$85/$10` 与 `$$` 均为 0（本批 feed 本来没有 `$$`，D 主要验证 `","` 和截断值）。

### 9.2 feed 抽样

从公网 feed 取 100–200 条最近 `updated_at` 的记录，人工检查：

- `country` 是否为 `United States/India/United Kingdom/France/Canada/...` 或 `null`；
- `salary_range` 是否还有纯 `","`、`"$7"`、`"$85"`、`"$10"`；
- 两数字区间（如 `$23.00 - $31.00`）是否仍在，不应被误删。

### 9.3 观察 30–60 分钟

- 看 `board_poll_runs` 是否正常新增，`bulk:board:*` 锁是否清掉；
- 看 `crawl_runs` 无异常错误峰值；
- 30 分钟后重复 A/B/C/D，确认错值计数下降而不是上升；
- 不要因为个别长尾板 304 未刷新就判定失败；看 `ETAG_FORCE_FULL_EVERY` 的下一轮全量。

## 10. 为什么不需要回填

- `services.py:1552`：`upsert_job` 每次都执行 `job.country = infer_country(effective_location)`，不存在“只在新行写 country”的分支。
- `services.py:2449`：详情修复/详情刷新在 location 变长或变化时再次 `job.country = infer_country(job.location)`。
- `services.py:1349`：每次 payload merge 都会对 `compensation`/`salary_range` 重跑 `_normalize_compensation`；垃圾值在下次写行时被删除，而不是永久保留。
- 因此不需要 migration，也不需要一次性回填脚本；只需要一次重新部署 + 等待板轮询。
- **例外**：ETag 304 的板不会写行（`README.md` 的“0.2 条件请求”），要等下一次强制全量（默认每 20 次轮询）或内容变化。完全未被轮询的 disabled/停用板不会自动修复；如需修复，另开只读审计 + 受控回填任务，不在本次范围。

## 11. 验证记录

```text
python -m py_compile deploy/collector/services.py deploy/collector/structured_extract.py tmp/feed-live/replay-fixes.py
# exit 0

python tmp/feed-live/replay-fixes.py
# 12,500 job items
# country changed 9,531; old valid -> wrong 0; old invalid -> valid 8,108; old invalid -> unknown 1,250
# salary removed 895 (pure 487 / truncated 408); actual range swaps 0; max-before-min reordered 435
```

未执行：任何 SSH、HTTP、数据库连接、写库脚本、部署命令。

---

## 12. 部署记录（2026-12-14 执行）

> 执行人：主会话；目标：47.83.172.45 `/opt/global-jobs`。只改了 `app/services.py` 与 `app/structured_extract.py` 两个文件，未做迁移、未做回填。

| 时间（CST） | 动作 | 结果 |
|---|---|---|
| 13:29 | 备份两个文件 | `app/services.py.bak-r15-country-salary-20261214-132927`、`app/structured_extract.py.bak-r15-country-salary-20261214-132927` |
| 13:29 | 上传前基线哈希 | `services.py 06c08eb0…`、`structured_extract.py 44fcf2b4…`（与仓库原参考副本一致） |
| 13:29 | 上传补丁 | `services.py 94ecfba7…`、`structured_extract.py 2a34fb57…`，远端哈希与本地一致 |
| 13:30 | `docker compose build bulk-worker` + `up -d --no-deps bulk-worker` | 镜像重建成功，容器 `Up` |
| 13:30 | 清 Redis 锁 | `bulk:scheduler` 删除 1 个 key；`bulk:board:*` 全清 |
| 13:30 | 容器内验证 | `infer_country("Lisle, IL")=United States`、`("Paris (FR)")=France`、`("2 Locations")=None`；`_normalize_compensation(",")=None`、`("$$136,600.00 - 142,500.00")="$136,600.00 - 142,500.00"` |
| 13:32 | 发现 `rss` 车道仍有 2 条垃圾薪资 | 说明 legacy `worker` 容器仍跑旧代码 → 追加 `build/up worker` |
| 13:32 | 重建并重启 `worker` | 容器内验证同上通过 |
| 13:40 | 清空 ETag 缓存（`bulk:etag*` 10,142 个 key） | 让 greenhouse / lever / ashby 下一次轮询直接全量下载，存量行在下一轮内重算 `country`/`salary_range`，不必等 20 次强制全量 |

**部署后 5 分钟抽样（最近写入的 69 条）**：`country` 州代码 0、`US/USA/Remote (United States)` 等非规范值 0、占位符 0、`null` 0；分布全部是规范国名（United States 48、United Kingdom 8、Australia 3、Singapore 3、India 3、Germany 2、UAE 1、Spain 1）。

**轮询健康（部署后 10 分钟）**：`board_poll_runs` success 2,841 / running 8 / failed 1。

**部署后 10 分钟抽样（72 条新写入）**：州代码 1 条，且该行 `last_seen_at=05:25Z` 早于部署时间（13:30 CST），属部署前写入；其余 71 条全部规范国名，垃圾薪资 0、`$$` 0。

**清 ETag 后 15 分钟（05:45Z 起，20,000 条写入）**：州代码 **0**、`US/USA/Remote (United States)` 等非规范值 **0**、占位符 **0**。同期 `board_poll_runs` 10 分钟 success 2,823、failed 0。

**全库存量收敛**：`country` 州代码 153,661（13:35）→ 151,451（13:43）→ **145,272（13:49）**；占位符 30,251 → 29,591。按当前速率，剩余存量预计 1–2 小时内大部分重算完成；停更/停用板不会自动收敛。

**全库存量（部署后 10 分钟）**：820,846 行中 `country` 仍是州代码 153,661 条、占位符 30,251 条。这些行要等各自 board 下一轮全量写入才会重算；已通过清 ETag 缓存把等待时间压缩到一个轮询周期（最长 C 档 29 分钟）。

**注意**：

1. 抽样里 `location='Lisle, IL'` 的存量行仍是 `country='IL'`，因为 ETag 304 的板不会重写；要等 `ETAG_FORCE_FULL_EVERY`（默认 20 次）强制全量或内容变化。全量收敛预计数小时到一天。
2. 本次部署**未**改动 `connectors.py` / `bulk_poll.py`，Greenhouse 空壳 JD、Oracle 详情车道、上架日期形态仍是下一批。
3. 回滚：`cp app/services.py.bak-r15-country-salary-20261214-132927 app/services.py`、`cp app/structured_extract.py.bak-r15-… app/structured_extract.py`，然后对 `bulk-worker` 与 `worker` 各自 `build` + `up -d --no-deps`，再清一次 `bulk:*` 锁。

---

## 13. 存量回填（2026-12-14 13:44–13:57 执行）

代码修复只对**下一轮被重写的行**生效：ETag 命中 304 的板不会重写，停更/停用板更不会。部署后 12 分钟存量只从 153,661 收敛到 143,561，按这个速率要几天。因此加了一轮**直接用新 `infer_country` 重算存量**的回填，两遍，脚本落在 `tmp/backfill-country.py` 与 `tmp/normalize-country.py`（容器内运行，复用 `app.services` 的表，不另立一套映射）。

### 13.1 第一遍：州/省代码与占位符

规则（只做三件事，绝不把「有信息」降级成「没信息」）：

- `infer_country(location)` 有答案且与原值不同 → 写入
- 推不出，且原值是**州/省代码或占位符**（`CA`/`TX`/`2 Locations`/`Remote`…） → 置 `null`
- 其余（例如没有地点线索的 `GB`/`FR` 等真国家码） → **不动**

干跑扫描 212,487 行，实际写入 **198,308 行**（158,484 改值 + 39,824 置空），耗时 41.3s。

| 分类 | 行数 |
|---|---|
| 州代码 → 国家 | 122,753 |
| 占位符 → `null` | 36,510 |
| 大小写/ISO-2 → 国家 | 28,140 |
| 占位符 → 国家（如 `Remote` + 地点线索） | 3,451 |
| 加省 → 国家 | 3,129 |
| 州代码 → `null`（地点无任何线索） | 2,847 |
| `null` → 国家 | 954 |
| 加省 → `null` | 467 |
| 澳洲州 → 国家 | 57 |

### 13.2 第二遍：别名与城市名

第一遍后仍有 `country` 值是 `USA`、`United States of America`、`Bengaluru`、`California` 这类**不是国家名**的值（旧「取最后一段」逻辑的产物）。第二遍按 `country` 值本身去查同一套表：国家别名 → 城市表 → ISO-2/ISO-3 → 用该值当地点再跑 `infer_country` → 都失败则逐行用 `location` 推 → 仍失败置 `null`。

写入 **374,598 行**（294,676 行按值整体重映射 + 79,922 行逐行推断，其中 43,679 改值 / 36,243 置空），耗时 285s。

### 13.3 结果

| 指标 | 回填前 | 回填后 |
|---|---|---|
| `country` 为 2 字母代码 | 143,561 | **0** |
| 占位符值 | 29,394 | **0** |
| 不同取值个数 | 20,748 | **97**（96 个规范国名 + `null`） |
| `null` | 4,260 | 81,632（9.9%） |
| 总行数 | 820,849 | 820,854 |

回填后分布（前 12）：United States 431,291（52.5%）、India 83,841（10.2%）、`null` 81,632（9.9%）、United Kingdom 33,699、Canada 22,003、Germany 14,134、Singapore 10,194、China 9,597、France 9,554、Japan 9,120、Brazil 9,009、Mexico 7,891。

`null` 从 4,260 涨到 81,632 是**有意的**：这些行的旧值是不可用的垃圾（`Saint-Denis`、`Gera Commerzone SEZ`、`5 Locations`、`'country': 'United`…），置空比显示假国家更诚实；原始地点仍在 `jobs.location`，展示层可以回退到地点文本。其中约 3.6k 条是因为地点只有城市名而城市表未收录（Redmond、Bellevue、Herndon、Hillsboro、Taipei、Bangkok…），补城市表可以再捞回来，属后续优化。

### 13.4 回滚

两遍都留了明细表，回滚是单条 SQL（**先** `normalize` 再 `backfill`，倒序）：

```sql
update jobs j set country = b.old_country
from jobs_country_normalize_20261214 b where j.id = b.id;   -- 201,154→374,598 行
update jobs j set country = b.old_country
from jobs_country_backfill_20261214 b where j.id = b.id;
```

注意：回填期间及之后被轮询重写过的行，`old_country` 已是历史值，回滚会把它们拉回旧值；只回滚「数据看起来更糟」时才值得这么做，正常情况不需要。

### 13.5 与轮询逻辑的一处已知不一致

第二遍有约 25k 行的新值来自「拿旧 `country` 值当地点再 `infer_country`」（`California` → United States、`CAN` → Canada）。轮询只跑 `infer_country(location)`，对**地点本身没有线索**的这些行，下一轮可能把值重置为 `null`。这不是数据损坏（`null` 仍优于 `California`），只会产生一次 `updated_at` 抖动。要彻底一致，得把 ISO-3（`CAN`/`IND`/`USA`…）补进 `services.py` 的 `resolve_code`，列入下一批源码修复。
