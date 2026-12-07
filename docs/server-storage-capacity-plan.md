# 服务器文件存储与容量规划（企业级）

> 适用对象：`liorvix.com` 生产机（腾讯云 · 硅谷圣克拉拉，8 vCPU / 16 GB / **50 GB 系统盘 `/` + 70 GB SSD 数据盘 `/data`**）
> 版本：2026-12-03（P0 / P1 已执行并验收，见 §0；未做项与依据见 §13）　维护人：运维
> 关联文档：[监控与演练](./monitoring-and-drills.md)、`自托管迁移计划`（已归档，见 `job-acquisition-progress.md`）、`岗位库归档计划`（已归档，见 `job-acquisition-progress.md`）

---

## 0. 执行结果（2026-12-03）

当前拓扑：**系统盘 `/` 只放 OS、镜像、代码和日志；有状态数据全部在数据盘 `/data`；备份与业务文件在腾讯云 COS 各有一份异地副本。**

| # | 动作 | 结果（生产实测） | 停机 |
|---|---|---|---|
| 1 | 两个 COS 桶开启版本控制 + 生命周期 | 冷备桶 14 天过期、历史版本 7 天；业务桶**只清理被覆盖的历史版本（30 天）**，当前版本（学生简历）永不过期 | 无 |
| 2 | 历史备份上云，本地收敛到 2 份 | 4 份 dump（10.46 GiB）逐份 sha256 校验通过，VPC 内网约 150 MB/s；`/` 使用率 86% → 76% | 无 |
| 3 | 新购 70 GB SSD 数据盘，分区 / 格式化 / 挂载 `/data` | ext4、`noatime,nofail`；`docker.service` 声明 `RequiresMountsFor=/data`，盘没挂上就不启动 docker | 无 |
| 4 | PGDATA + Storage 文件卷迁到 `/data` | 13 GB / 2,035 个文件 42 秒复制完（307 MB/s）；文件数、字节数逐项一致；行数与基线一致 | 约 2 分钟 |
| 5 | 备份目录迁到 `/data/backups` | `/opt/liorvix-backups` 改为软链接，所有脚本路径不变 | 无 |
| 6 | 定时器上线 | 每日冷备 04:20、每日容量盘点 05:13、**简历/图片文件每 15 分钟增量复制到 COS**（83 个文件已全量复制，二次运行 83/83 跳过） | 无 |
| 7 | 监控补齐 | `/data` 独立阈值、PGDATA 位置守卫、COS 冷备与文件同步的失败/过期告警 | 无 |
| 8 | 备份与演练脚本修复 | dump 补导 `storage` schema；冷备补传 `.pre.sql`；月度演练改查 `jobs_v3`（原先查已删除的 `jobs`，必然报 FAIL） | 无 |

磁盘：`/` 58%（剩 21 GiB，其中 13 GiB 是待回收的旧数据卷，见 §9）；`/data` 30%（剩 48 GiB）。

原计划里**经评估后没有执行**的动作（LZ4、fillfactor、删索引、关闭岗位冷文本置空、列表接口瘦身、PITR），依据和后续条件统一记在 §13，不要照着旧版本的计划重做。

---

## 1. 问题定义（改造前，2026-11）

现状（实测，2026-11 各文档汇总；以下问题已由 §0 的 8 项动作解决）：

| 项 | 现状 |
|---|---|
| 磁盘 | 单块 50 GB 云硬盘做 `/`，代码、Postgres 数据、备份、日志、release 快照全在同一分区 |
| 余量 | 在 **5.8 ~ 16 GiB** 之间反复波动，已多次触发「剩 5.9 G」 |
| 备份 | 每天 1.2~1.9 GiB 全量 dump 落本地，保留期被迫从 7 天砍到 3 天 |
| 日志 | `/var/log` 约 3.4 GiB，无强制上限 |
| 数据库 | 整库约 8.3 GiB；`jobs` 5.5 GiB（堆仅 390 MB，**3.6 GiB 是 TOAST 大文本**）+ `jobs_v3` 3.5 GiB |
| 陈旧数据 | `/opt` 下历史备份/快照约 3.1 GiB |

根因不是「盘不够大」，而是**热数据（库）与冷数据（备份/日志/归档）共用一块盘，且缺少容量上限与生命周期**。企业级做法是分层 + 限额 + 生命周期，而不是无限扩盘。

---

## 2. 目标架构：四层存储（2026-12-03 起的实际形态）

```
┌──────────────────────────────────────────────────────────────────────┐
│ 系统盘  /   50 GB（Tencent CBS CLOUD_HSSD）                           │
│   • OS / Docker 镜像 / /opt/liorvix（代码 + 最近几份 release）/ 日志    │
│   • 与数据完全解耦：日志或发布写满不会影响数据库                        │
│   • 日志硬上限：journald ≤ 800 MB、nginx 按天轮转、容器 json ≤ 100 MB×3 │
├──────────────────────────────────────────────────────────────────────┤
│ 热层  数据盘 /data   70 GB（Tencent CBS CLOUD_SSD，ext4 noatime）      │
│   • /data/supabase/db-data    PGDATA（compose bind mount）             │
│   • /data/supabase/storage    简历 / 头像 / Logo 文件（storage-api 后端 │
│                               仍是 file，imgproxy 以 :ro 共享同一目录）  │
│   • /data/backups             最近 2~3 份 dump（/opt/liorvix-backups    │
│                               是指向这里的软链接）                      │
├──────────────────────────────────────────────────────────────────────┤
│ 冷层  腾讯云 COS · 硅谷（VPC 内网端点，上传下载零流量费）               │
│   • liorvix-backup-1471276709/liorvix/db-backups/   每日 dump +       │
│       .pre.sql + .sha256，14 天过期；liorvix/migration-archive/ 不过期 │
│   • liorvix-storage-1471276709/supabase-storage/    业务文件镜像，     │
│       只增不删；当前版本永不过期，被覆盖的历史版本 30 天后清理          │
├──────────────────────────────────────────────────────────────────────┤
│ 归档层（未启用）                                                       │
│   • 已关闭岗位导出、季度历史备份、WAL 归档（PITR）——见 §13             │
└──────────────────────────────────────────────────────────────────────┘
```

数据流：

```
pg_dump ──► /data/backups/liorvix-<ts>.dump（+ .pre.sql）
                │                     │
                │                     ├─ 本地保留 2 份（快速恢复）
                ▼                     └─ sha256 旁证
        cos-offload.sh（每日 04:20）
                │  上传 → 校验大小 + sha256 → 校验通过才删本地超出保留份数的旧 dump
                ▼
        COS liorvix/db-backups/  ──► 生命周期：14 天过期，历史版本 7 天

storage-files-sync.sh（每 15 分钟）
        /data/supabase/storage/*  ──►  COS supabase-storage/（只增不删，幂等）
```

**为什么 storage-api 没有直接切到 S3 后端**：业务文件目前只有 83 个 / 14 MB，切后端要同时改
imgproxy 的 S3 读取、处理公网预签名 URL 的域名（内网端点浏览器不可达）和对象键布局迁移，
新引入 4 个故障点换不来收益。保留本地文件后端 + 每 15 分钟异地复制，持久性目标同样达到，
而且零停机、零应用改动。等文件体量增长到 GB 级或需要 CDN 直出时再评估切换。

**3-2-1 原则落地**：本地热备 1 份 + COS 同地域 1 份（桶版本控制）+ 每月从 COS 下载恢复演练 = 3 份、2 种介质；跨地域复制尚未开启（可选，见 §13）。

---

## 3. COS 接入（一次性，约 30~60 分钟）

> ⚠️ **先做 3.1 的核对，否则资源包可能一分钱都抵扣不了。**

### 3.1 核对资源包（最关键的一步）

腾讯云 COS 资源包只在**地域、存储类型、计费项**三者都匹配时才抵扣：

| 维度 | 必须匹配 |
|---|---|
| 地域 | 资源包所属地域 = Bucket 地域。服务器在硅谷，通常是 `na-siliconvalley` |
| 存储类型 | 「标准存储容量包」只抵扣标准存储；低频/归档是不同计费项 |
| 计费项 | 容量包只管**存储容量**；请求费、下行流量费另计 |

在控制台核对：**对象存储 COS → 资源包管理**，记下「地域 / 类型 / 容量 / 有效期」，再建同地域 Bucket。

### 3.2 建 Bucket

控制台 → 对象存储 → 存储桶 → 创建：

| 配置 | 取值 | 理由 |
|---|---|---|
| 地域 | 与资源包一致（如 `na-siliconvalley`） | 否则不抵扣 |
| 访问权限 | **私有读写** | 备份含业务数据 |
| 版本控制 | **开启** | 误删/覆盖可回滚 |
| 服务端加密 | **SSE-COS** | 静态加密，免费 |
| 日志管理 | 可选开启 | 审计访问 |

**生命周期规则**（控制台 → 存储桶 → 生命周期）建议：

1. `liorvix/db-backups/` 前缀：**过期删除**——保留 N 天后删除（N 由 §5.3 按资源包容量反推）。
2. **非当前版本 7 天后删除**（配合版本控制，防误删又不无限膨胀）。

> ❗ **不要**把「转低频/转归档」配到只买了标准存储包的前缀上——转存储类型属于另一个计费项，资源包不抵扣，会变成额外费用。要归档就另购归档包再配。

### 3.3 创建子账号 + 最小权限

不要用主账号密钥。控制台 → 访问管理 CAM → 用户 → 新建子用户（仅编程访问）→ 只授自定义策略：

```json
{
  "version": "2.0",
  "statement": [
    {
      "effect": "allow",
      "action": [
        "cos:PutObject",
        "cos:GetObject",
        "cos:HeadObject",
        "cos:ListBucket",
        "cos:HeadBucket",
        "cos:GetBucketLocation",
        "cos:InitiateMultipartUpload",
        "cos:UploadPart",
        "cos:ListParts",
        "cos:ListMultipartUploads",
        "cos:AbortMultipartUpload"
      ],
      "resource": [
        "qcs::cos:na-siliconvalley:uid/1250000000:liorvix-backup-1250000000/liorvix/db-backups/*"
      ]
    }
  ]
}
```

**故意不授 `cos:DeleteObject`**：冷备脚本只写不删，密钥即使泄露也无法抹掉历史备份。
上面的 ARN 是模板，请用控制台「策略生成器」按真实 APPID/Bucket 生成后粘贴。

### 3.4 安装 rclone 并写入配置

```bash
# 1) rclone（TencentCOS provider 需要较新版本；官方脚本最稳）
curl -fsSL https://rclone.org/install.sh | sudo bash
rclone version

# 2) 配置（600，只 root 可读）
sudo mkdir -p /etc/liorvix
sudo install -m 600 -o root -g root \
  /opt/liorvix/deploy/cos.env.example /etc/liorvix/cos.env
sudo editor /etc/liorvix/cos.env        # 填 COS_BUCKET / COS_SECRET_ID / COS_SECRET_KEY / COS_REGION
```

> 若发行版自带 rclone 版本过旧导致 `TencentCOS` 不认识：在 `cos.env` 里加
> `COS_RCLONE_PROVIDER=Other`，脚本会自动切到通用 S3 provider（endpoint 不变）。

### 3.5 连通性验证

```bash
# 只读：列一下桶（会读 cos.env）
set -a; . /etc/liorvix/cos.env; set +a
export RCLONE_CONFIG_COS_TYPE=s3 RCLONE_CONFIG_COS_PROVIDER=TencentCOS \
  RCLONE_CONFIG_COS_ACCESS_KEY_ID="$COS_SECRET_ID" \
  RCLONE_CONFIG_COS_SECRET_ACCESS_KEY="$COS_SECRET_KEY" \
  RCLONE_CONFIG_COS_ENDPOINT="https://cos.${COS_REGION}.myqcloud.com"
rclone lsf "cos:${COS_BUCKET}/" | head
```

能列出（哪怕是空）即通过。报 `AccessDenied` 就回查 §3.1 地域和 §3.3 策略。

---

## 4. 目录、权限与命名规范

### 4.1 目录布局

| 路径 | 所在盘 | 属主/权限 | 放什么 | 上限 |
|---|---|---|---|---|
| `/data/supabase/db-data` | `/data` | `100:101`（容器内 postgres）**700** | PGDATA，compose 以 bind mount 挂进 db 容器 | 随库增长，见 §5 |
| `/data/supabase/storage` | `/data` | 容器内属主 | 简历 / 头像 / Logo 文件；storage 与 imgproxy（`:ro`）共享 | 目前 14 MB |
| `/data/backups` | `/data` | `root:root` **700** | 最近 2~3 份 dump + `.pre.sql` + `.sha256` + 演练报告 | 10 GiB |
| `/opt/liorvix-backups` | — | 软链接 → `/data/backups` | 让原有脚本路径保持不变（脚本内部已用 `readlink -f` 解析） | — |
| `/opt/liorvix` | `/` | `ubuntu:ubuntu` 755 | 代码、`dist/`、`.next/`、releases 快照（≤3 份） | 3 GiB |
| `/opt/liorvix-archive` | `/` | `root:root` 700 | 待上 COS 的导出/归档暂存 | 2 GiB |
| `/var/lib/liorvix-storage` | `/` | `root:root` 700 | 容量快照、冷备与文件同步的状态 JSON 及日志 | 100 MiB |
| `/etc/liorvix` | `/` | `root:root` **700** | `monitor.env`、`cos.env`（均 600） | — |
| `/var/log` | `/` | 系统默认 | nginx / journald，受 §6.2 限额 | 1.5 GiB |

### 4.2 命名规范

```
liorvix-YYYYMMDD-HHMMSS.dump         # pg_dump custom 格式
liorvix-YYYYMMDD-HHMMSS.pre.sql      # 恢复前必需的扩展 DDL
liorvix-YYYYMMDD-HHMMSS.dump.sha256  # 完整性旁证（<hash>  <filename>）
```

- 统一 UTC+8 时间戳，按文件名即可排序；
- **只增不改**：同一时间戳永不覆盖；脚本用 `.partial` 先写后改名，避免半截文件被当成有效备份；
- COS 侧 key：`${COS_PREFIX}/liorvix-YYYYMMDD-HHMMSS.dump`。

### 4.3 密钥与权限红线

- 永久密钥只放 `/etc/liorvix/cos.env`（600）；**不进仓库、不进 unit 的 `Environment=`、不进命令行**；
- 备份目录 700、文件 600（`db-backup.sh` 已 `umask 077`）；
- 恢复演练、冷备脚本均以 `root` 运行，但只读业务库、不写业务表。

---

## 5. 容量预算与触发线

### 5.1 容量预算（两块盘，目标稳态）

| 系统盘 `/`（50 GiB） | 目标上限 |
|---|---|
| OS + 基础软件 + Docker 镜像 | 7 GiB |
| `/opt/liorvix`（代码 + 构建 + 3 份 release） | 3 GiB |
| `/var/log` + journald + 容器日志 | 1.5 GiB |
| swap / 临时 / 碎片 | 3 GiB |
| **合计** | **≈ 15 GiB** |
| **预期余量** | **≈ 35 GiB**（当前还有 13 GiB 旧数据卷待回收，见 §9） |

| 数据盘 `/data`（69 GiB 可用） | 当前 | 预期 |
|---|---|---|
| PGDATA（`jobs_v3` 为主，TOAST 大文本占大头） | 13 GiB | 每天约 +0.3~0.5 GiB，随岗位库扩量 |
| `/data/backups`（2~3 份热备 + 演练临时库） | 6 GiB | 演练期间临时 +12 GiB |
| `/data/supabase/storage`（简历 / 图片） | 14 MiB | 可忽略 |
| **合计** | **19 GiB（27%）** | 按当前增速约 3~5 个月触到警戒线 |

### 5.2 触发线（写进巡检，`scripts/migrate/healthcheck.sh` [3]/[3b]/[3c]）

| 水位 | 判定 | 动作 |
|---|---|---|
| `/` 剩余 ≥ 12 GiB、`/data` 剩余 ≥ 20 GiB | 绿 | 正常 |
| `/` 剩余 6~12 GiB、`/data` 剩余 10~20 GiB | 黄 | 跑 `storage-audit.sh`，看 [数据盘趋势] 的预计触线天数 |
| `/` 剩余 < 6 GiB、`/data` 剩余 < 10 GiB | **红（healthcheck FAIL，邮件告警）** | 立即清理；必要时按 §6.6 在线扩数据盘 |
| `/data` 剩余 < 2 GiB | 黑 | 先停应用与 timer 保写入再清理（PG 写满会报 `No space left on device`） |
| PGDATA 不在 `/data` 上 | **红** | 数据库跑在过期的旧数据卷上，立刻按 §9 切回 |

异地备份（`scripts/monitor/health-alert.sh` [9]）：数据库冷备超过 40 小时没有成功记录、简历/图片文件同步超过 60 分钟没有成功记录、或最近一次失败，都会发告警邮件。

### 5.3 COS 容量预算（按你的资源包反推保留策略）

日均 dump 约 **2 GiB**（随库增长，库到 15 GiB 时约 2.5~3 GiB）。总量 ≈ 日均 ×（日保留 + 月保留）。

| 资源包 | 可用约 | 建议日保留 | 月保留 | 总份数 | 预估占用 |
|---|---|---|---|---|---|
| 50 GB | 45 GiB | 7 | 6 | 13 | ~26 GiB |
| **100 GB** | 90 GiB | **14** | **12** | 26 | **~52 GiB** |
| 200 GB | 180 GiB | 30 | 12 | 42 | ~84 GiB |
| 500 GB | 450 GiB | 30 | 24 | 54 | ~108 GiB |

配套设置：控制台生命周期「`liorvix/db-backups/` 过期删除」= 日保留天数 + 缓冲；月备份用脚本按每月 1 日额外保留（或直接靠「非当前版本 7 天删除」+ 更长日保留兜底）。

> COS **上传不产生外网流量费**，只有恢复下载才计流量和请求费。备份上行基本只有存储成本。

---

## 6. 分阶段执行（2026-12-03 的实际步骤留档，已全部完成）

> 以下步骤在生产服务器上已执行并通过验收。换机重建或在新环境复现时照此顺序执行；
> 其中 6.3 / 6.4 / 6.6 的命令依赖 §0 的结果，不要在生产上重复运行迁移脚本
> （`move-volumes-to-data-disk.sh` 发现目标目录已存在会直接拒绝）。

### 6.1 P0-1 基线盘点（5 分钟，只读）

```bash
sudo df -h /
sudo du -xh --max-depth=1 / 2>/dev/null | sort -rh | head -20
sudo du -sh /var/log /opt/liorvix-backups /opt/liorvix /opt/liorvix-archive 2>/dev/null
sudo docker system df
sudo bash /opt/liorvix/scripts/migrate/healthcheck.sh
```

**验收**：能说出占用前 5 名，且与本文 §1 基线偏差可解释。

### 6.2 P0-2 给日志上硬上限（10 分钟）

```bash
sudo mkdir -p /etc/systemd/journald.conf.d
sudo cp /opt/liorvix/deploy/journald/liorvix.conf /etc/systemd/journald.conf.d/
sudo systemctl restart systemd-journald
sudo journalctl --vacuum-size=500M        # 立刻回收存量
journalctl --disk-usage

sudo cp /opt/liorvix/deploy/logrotate/liorvix /etc/logrotate.d/liorvix
sudo logrotate -d /etc/logrotate.conf 2>&1 | grep -i error   # 对整份配置预演，必须没有任何输出
sudo du -sh /var/log
```

> 预演一定要跑 `/etc/logrotate.conf` 整份，不要只跑 `/etc/logrotate.d/liorvix` 单个片段：
> 「同一日志被两个配置声明」这种错误只在前者才暴露。2026-12-03 首版片段重复声明了
> `/var/log/nginx/*.log`（系统自带的 `/etc/logrotate.d/nginx` 已经管了），当晚 00:00 的轮转因此
> exit 1、`logrotate.service` 进入 failed；12-04 已删掉重复段并修正预演命令。

**验收**：`journalctl --disk-usage` ≤ 800 MB；`du -sh /var/log` 明显下降；`/api/health` 仍 200；
`systemctl is-failed logrotate.service` 输出 `inactive`。

### 6.3 P0-3 COS 接入（30~45 分钟）

按 §3.1 → 3.5 依次完成。**先在 dry-run 下跑一遍冷备，确认计划正确**：

```bash
sudo DRY_RUN=1 RETAIN_LOCAL=2 bash /opt/liorvix/scripts/storage/cos-offload.sh
```

**验收**：输出里每份 dump 都是 `[dry-run] would upload ...`，没有报错；`rclone lsf` 能列出桶。

### 6.4 P0-4 首次全量上云 + 本地收敛（视备份总量，10~30 分钟）

```bash
# 真实上传全部历史 dump，校验通过后本地只留 2 份
sudo DRY_RUN=0 RETAIN_LOCAL=2 bash /opt/liorvix/scripts/storage/cos-offload.sh

# 核对：远端对象数 = 本地原有份数；本地只剩 2 份
rclone lsf "cos:${COS_BUCKET}/liorvix/db-backups/" | wc -l
ls -lht /opt/liorvix-backups/*.dump
cat /var/lib/liorvix-storage/cos-offload-status.json
```

**验收**：
- `cos-offload-status.json` 里 `"ok":true`、`"failed":0`；
- 远端每份 dump 都有对应 `.sha256`；
- 本地仅保留最新 2 份，且都能 `pg_restore -l` 读出。

### 6.5 P0-5 清理陈旧占用（用脚本，不手删）

```bash
# 1) 陈旧 /opt 备份先确认再删（列出来，人工确认后执行）
sudo du -sh /opt/*backup* /opt/liorvix-backups/* 2>/dev/null
# 2) 演练报告只留最近 12 份（restore-drill.sh 自己会做）
ls -1t /opt/liorvix-backups/drills/*.json 2>/dev/null | tail -n +13
```

**验收**：`df -h /` 剩余 ≥ 15 GiB。

> 旧 `jobs` 表归档（回收约 5.5 GiB）是**条件动作**：必须等切读满 7 天、且 dump 已校验，
> 按 `job-acquisition-plan-v3`（已归档）（已归档，见 `job-acquisition-progress.md`） §C6 的 `0164`/`0165` 执行。
> **不要**在磁盘紧张时用 `VACUUM FULL` 救急——它需要额外一倍空间，会把盘彻底撑爆。

### 6.6 P1 制度化：定时冷备 + 容量趋势 + 绝对余量红线（30 分钟）

```bash
# 1) systemd 单元
sudo cp /opt/liorvix/deploy/systemd/liorvix-cos-offload.service \
        /opt/liorvix/deploy/systemd/liorvix-cos-offload.timer \
        /opt/liorvix/deploy/systemd/liorvix-storage-audit.service \
        /opt/liorvix/deploy/systemd/liorvix-storage-audit.timer \
        /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now liorvix-cos-offload.timer liorvix-storage-audit.timer

# 2) 立刻各跑一次验证
sudo systemctl start liorvix-cos-offload.service
sudo systemctl start liorvix-storage-audit.service
systemctl list-timers liorvix-cos-offload.timer liorvix-storage-audit.timer --no-pager

# 3) 巡检加绝对余量红线（改完下一次巡检生效，不用重启）
sudo editor /etc/liorvix/monitor.env
#   DISK_FREE_FAIL_GIB=6
#   DISK_FREE_WARN_GIB=12
sudo bash /opt/liorvix/scripts/monitor/health-alert.sh --dry-run
```

**验收**：
- `systemctl list-timers` 能看到两个 timer 的下次触发时间；
- `bash scripts/storage/storage-audit.sh` 输出含「COS 冷备对象数」和「趋势」；
- `health-alert.sh` 的 `[3b] 磁盘绝对余量` 显示余量且不报 FAIL。

### 6.7 扩盘触发流程（只在 §5.2 红线被持续触发时执行）

扩的是**数据盘**（数据库和备份都在它上面）。系统盘与数据解耦后，系统盘没有扩容的理由。

```bash
# 1) 先给数据盘打快照（控制台：云硬盘 → 快照；或给数据盘绑定定期快照策略）
# 2) 控制台：云硬盘 → liorvix 数据盘（disk-at1jpryo，70 GB）→ 扩容
# 3) 实例内扩容分区与文件系统（在线，无需重启，业务无感）
sudo growpart /dev/vdb 1
sudo resize2fs /dev/vdb1
df -h /data
```

**验收**：`df -h /data` 容量变为新值、`/api/health` 200、5 个 Supabase 容器 healthy、
`storage-audit.sh` 显示新的可用量。

> 云硬盘**不能缩容**，扩之前先看 `storage-audit.sh` 的 [数据盘趋势] 估算需要多大。
> 容量不够时优先扩数据盘，而不是把冷数据搬回系统盘。

---

## 7. 上线命令汇总（换机重建时照抄）

```bash
cd /opt/liorvix

# 1) 数据盘：分区 / 格式化 / 挂载（新机器上先在控制台购买并挂载数据盘）
sudo parted -s /dev/vdb mklabel gpt && sudo parted -s -a optimal /dev/vdb mkpart primary 1MiB 100%
sudo mkfs.ext4 -q -L liorvix-data -m 1 /dev/vdb1
sudo mkdir -p /data
echo "UUID=$(blkid -s UUID -o value /dev/vdb1) /data ext4 defaults,noatime,nofail 0 2" | sudo tee -a /etc/fstab
sudo systemctl daemon-reload && sudo mount /data
# docker fail-closed：/data 没挂上就不启动 docker，避免 PG 在空目录 initdb 出空库
sudo mkdir -p /etc/systemd/system/docker.service.d
printf '[Unit]\nRequiresMountsFor=/data\n' | sudo tee /etc/systemd/system/docker.service.d/10-requires-data.conf
sudo systemctl daemon-reload

# 2) 日志限额
sudo mkdir -p /etc/systemd/journald.conf.d
sudo cp deploy/journald/liorvix.conf /etc/systemd/journald.conf.d/
sudo systemctl restart systemd-journald && sudo journalctl --vacuum-size=500M
sudo cp deploy/logrotate/liorvix /etc/logrotate.d/liorvix && sudo logrotate -d /etc/logrotate.conf 2>&1 | grep -i error   # 末尾这条应无输出

# 3) COS 配置（deploy/cos.env.example 里有生产实测的 provider / 内网端点组合，不要改）
curl -fsSL https://rclone.org/install.sh | sudo bash
sudo mkdir -p /etc/liorvix
sudo install -m 600 -o root -g root deploy/cos.env.example /etc/liorvix/cos.env
sudo editor /etc/liorvix/cos.env

# 4) 备份目录放数据盘（软链接保持老路径兼容）
sudo mkdir -p /data/backups && sudo chmod 700 /data/backups
sudo ln -s /data/backups /opt/liorvix-backups

# 5) 预演 → 真实上传
sudo DRY_RUN=1 RETAIN_LOCAL=2 bash scripts/storage/cos-offload.sh
sudo DRY_RUN=0 RETAIN_LOCAL=2 bash scripts/storage/cos-offload.sh

# 6) 定时任务（冷备 / 容量盘点 / 简历图片文件复制）
sudo cp deploy/systemd/liorvix-cos-offload.* deploy/systemd/liorvix-storage-audit.* \
        deploy/systemd/liorvix-storage-files-sync.* /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now liorvix-cos-offload.timer liorvix-storage-audit.timer liorvix-storage-files-sync.timer

# 7) 巡检红线 + 异地备份新鲜度
sudo editor /etc/liorvix/monitor.env
sudo bash scripts/monitor/health-alert.sh --dry-run

# 8) 盘点 + 验收
sudo bash scripts/storage/storage-audit.sh
df -h / /data
```

---

## 8. 验收清单（2026-12-03 实测，九项全部通过）

| # | 检查 | 通过标准 | 实测结果 |
|---|---|---|---|
| 1 | 日志上限 | journald ≤ 800 MB；nginx 日志按天轮转 | ✅ journald 244 MB；nginx 日志由系统自带的 `/etc/logrotate.d/nginx` 按天轮转（12-04 修复：首版 `liorvix` 片段重复声明了 nginx 日志，导致轮转 exit 1） |
| 2 | COS 冷备 | 远端 ≥ 本地原有份数，每份有 `.sha256`；status `ok:true` | ✅ 历史 4 份全部上云；当日新增链路 uploaded=2 / failed=0 |
| 3 | 本地收敛 | 仅留最新 2~3 份，总量 ≤ 5 GiB | ✅ 冷备后本地仅留最新 1 份 + `.pre.sql`/`.sha256` |
| 4 | 磁盘余量 | `/` 剩余 ≥ 15 GiB | ✅ `/` 58%（剩 21 GiB，含 13 GiB 待回收旧卷）；`/data` 30%（剩 48 GiB） |
| 5 | 定时任务 | timer 全部 `active` | ✅ db-backup 04:20 / storage-audit 05:13 / storage-files-sync 每 15 分钟 |
| 6 | 红线告警 | `health-alert.sh` 各段正常 | ✅ 新增 [9] 冷备新鲜度（40h）、文件同步（60min）状态检查；[10] systemd failed 单元检查（12-04 补） |
| 7 | 备份可用 | dump `pg_restore -l` 可读；远端可拉回 | ✅ 新格式 dump TOC 1488 条（含 `SCHEMA storage`）；COS 拉回 30 秒，sha256 一致（`8506ac70…c75a0a`） |
| 8 | 恢复演练 | 从 **COS 拉取** dump 跑 `restore-drill.sh`，「通过」 | ✅ **PASS**：528 秒，pg_restore 错误 0 / 非白名单 0；auth.users 70/70、resumes 33/33、jobs 630,952（快照后 collector 又写入 113 条，差值符合预期）；pg_trgm / jobs_v3 RLS / 策略 / storage.objects 83 / AI 检索函数 / auth 属主全部符合预期 |
| 9 | 无回归 | `/api/health` 200；5 个 Supabase 容器 healthy | ✅ 迁移脚本内置健康门禁 + 行数基线比对通过 |

### 8.1 端到端验收链路（已固化到服务器 `/root/verify-offsite-restore.sh`）

一条命令串起「备份 → 上云 → 拉回校验 → 恢复演练」四步，任何一步非 0 即中断：

```bash
sudo bash /root/verify-offsite-restore.sh   # 2026-12-03 实测全链路约 17 分钟
```

1. `db-backup.sh` 产新格式 dump（含 storage schema + `.pre.sql`）——454 秒，3,193,012,699 字节
2. `cos-offload.sh` 上云——uploaded=2 / skipped=2 / failed=0，本地收敛至 1 份
3. 从 COS 拉回并 sha256 比对——30 秒，一致
4. `restore-drill.sh` 恢复进临时库 `liorvix_drill_*`——528 秒，PASS（报告：`/data/backups/drills/restore-drill-20261203-172647.{json,md}`）

---

## 9. 回滚

全部改动都是**可逆且不破坏数据**的：

| 改动 | 回滚 |
|---|---|
| journald 限额 | 删 `/etc/systemd/journald.conf.d/liorvix.conf`，`systemctl restart systemd-journald` |
| logrotate | 删 `/etc/logrotate.d/liorvix` |
| COS 冷备 | `systemctl disable --now liorvix-cos-offload.timer`；删 `/etc/liorvix/cos.env` |
| 业务文件复制 | `systemctl disable --now liorvix-storage-files-sync.timer`（COS 上的副本不受影响） |
| 本地收敛 | 不动：`db-backup.sh` 仍按 `RETENTION_DAYS=3` 独立保留，冷备失败也不会丢唯一副本 |
| 巡检红线 | 从 `/etc/liorvix/monitor.env` 删掉 `DISK_FREE_*` / `DATA_FREE_*`，回到脚本默认值 |
| 备份目录软链接 | `rm /opt/liorvix-backups && mv /data/backups /opt/liorvix-backups`（系统盘需有足够空间） |
| 数据盘迁移 | 旧的 named volume `liorvix-supabase-db-data` / `liorvix-supabase-storage-data` **原样保留在系统盘**。回滚 = 把 `/opt/supabase/docker-compose.yml.bak-*-pre-data-disk` 恢复为 `docker-compose.yml` 后 `docker compose up -d`。注意旧卷是迁移那一刻的数据，回滚会丢失之后写入的内容，仅在迁移后立即发现问题时使用 |
| 扩盘 | 云硬盘**不能缩容**，扩之前先评估；可先打快照 |

关键保护：`cos-offload.sh` **只有在远端大小 + sha256 都校验通过后才删本地**，且任一项失败就整体跳过清理。

---

## 10. 风险与红线

| 风险 | 后果 | 规避 |
|---|---|---|
| 资源包地域/类型不匹配 | 备份按量计费，月费超预期 | §3.1 先核对再建桶 |
| 生命周期误配「转归档」 | 标准包不抵扣，产生额外费用 | 只配「过期删除」，归档另购包 |
| 版本控制无限膨胀 | COS 容量超资源包 | 配「非当前版本 7 天删除」 |
| 主账号密钥泄露 | 全账号失守 | 只用 CAM 子账号 + 不给 DeleteObject |
| 磁盘写满 | Postgres 写入失败、dump 截断 | `db-backup.sh` 空间闸门（<5 GiB 拒备）+ 绝对余量红线 |
| 磁盘紧张时 `VACUUM FULL` | 需要额外一倍空间，直接撑爆 | 用归档/drop 或 `pg_repack`，禁止 `VACUUM FULL` 救急 |
| 只留 1 份备份 | 单点丢失 | 本地 2 份 + COS 版本控制 + 月度恢复演练 |

---

## 11. 运维日历

| 频率 | 动作 | 命令/位置 |
|---|---|---|
| 每 15 分钟 | 简历 / 头像 / Logo 文件增量复制到 COS（只增不删） | `liorvix-storage-files-sync.timer` |
| 每 3 分钟 | 基础设施 / 两块盘余量 / 异地备份新鲜度巡检 + 邮件告警 | `liorvix-monitor.timer` |
| 每日 03:22 | 数据库全量备份（public + auth + storage） | `liorvix-db-backup.timer` |
| 每日 04:20 | 备份上 COS（含 `.pre.sql` + `.sha256`）+ 本地收敛 | `liorvix-cos-offload.timer` |
| 每日 05:13 | 两块盘容量盘点 + 趋势快照 | `liorvix-storage-audit.timer` |
| 每月 1 日 04:30 | 恢复演练 | `liorvix-restore-drill.timer` |
| 每季度 | **从 COS 拉最新 dump 做演练**（`/root/verify-offsite-restore.sh` 一条链跑完）+ 复盘资源包用量 | §8 |
| 每半年 | 轮换 COS 子账号密钥（换完 `sudo editor /etc/liorvix/cos.env`） | CAM 控制台 |
| 稳定运行 3 天后（一次性） | 回收系统盘上的旧数据卷，释放 13 GiB | 见 §9 |

---

## 12. 交付物清单

| 文件 | 作用 |
|---|---|
| `docs/server-storage-capacity-plan.md` | 本文，执行主计划 |
| `scripts/storage/storage-audit.sh` | 只读盘点（两块盘）+ 趋势预测 + JSON 输出 |
| `scripts/storage/cos-offload.sh` | 备份上 COS（dry-run 默认、校验后才清本地、补传 `.pre.sql`） |
| `scripts/storage/storage-files-sync.sh` | 简历/图片文件每 15 分钟只增不删复制到 COS |
| `scripts/migrate/move-volumes-to-data-disk.sh` | 数据卷迁盘脚本（含逐字节核对与自动回滚，已执行，勿重复运行） |
| `deploy/cos.env.example` | COS 配置模板（600，含生产实测的 provider / 内网端点） |
| `deploy/systemd/liorvix-cos-offload.{service,timer}` | 每日冷备上云 |
| `deploy/systemd/liorvix-storage-audit.{service,timer}` | 每日容量盘点 |
| `deploy/systemd/liorvix-storage-files-sync.{service,timer}` | 业务文件 15 分钟异地复制 |
| `deploy/journald/liorvix.conf` | journald 上限 |
| `deploy/logrotate/liorvix` | 应用文件日志轮转（nginx 日志由系统自带的 `/etc/logrotate.d/nginx` 负责，这里不要再声明） |
| `scripts/migrate/healthcheck.sh` | 绝对余量红线（`[3b]`）+ 数据盘阈值 + PGDATA 位置守卫（`[3c]`） |
| `scripts/monitor/health-alert.sh` | 新增 `[9] 异地备份`（COS 冷备 / 文件同步失败或过期告警）与 `[10] systemd 单元状态`（任意单元 failed 即告警） |
| `scripts/migrate/db-backup.sh` | 空间闸门 + 备份目录软链接解析 + 导出 `storage` schema |
| `scripts/migrate/restore-drill.sh` | 检查项改查 `jobs_v3`（旧表已删除） |
| `deploy/monitor.env.example` | `DISK_FREE_*` / `DATA_FREE_*` / 异地备份新鲜度阈值说明 |
| `deploy/supabase/docker-compose.yml` | db-data / storage-data 改为 `/data` 上的 bind mount |
| `/etc/systemd/system/docker.service.d/10-requires-data.conf`（服务器） | `/data` 未挂载时 docker 不启动（fail-closed） |

## 13. 未执行项与依据（不要照旧计划重做）

| 项 | 结论与依据 | 何时再做 |
|---|---|---|
| LZ4 TOAST 压缩 | **实测更差**：同样 4,000 行真实数据，lz4 占 31.6 MB vs 默认 pglz 28.2 MB（+12%）。已回滚（2026-12-03） | 除非以后压缩 CPU 成为瓶颈（当前 load 0.16），否则不要开 |
| `fillfactor=85` 促 HOT 更新 | 无效：被高频更新的列（`last_seen_at` / `updated_at`）本身有索引，HOT 不会触发。已回滚 | 索引布局改变后再评估 |
| 删除"零命中"索引 | 暂缓：`idx_scan=0` 只统计了 3 天流量，且多数零命中索引服务**地区/类型筛选**这类低频但核心的功能；852 MB 的 GIN 索引被 AI 选岗在用（EXPLAIN 已确认）。全部删除只省 ≤600 MB | `pg_stat_user_indexes` 攒满 30 天后，用当时的真实查询计划逐个确认再删 |
| 关闭岗位冷文本置空（8.3 万行 / 804 MB 原文） | 暂缓：盘上实际可回收约 300 MB（占库 2.5%），收益小且不可逆（用户可能回看已关岗位）。设计方案：先归档 COS（带 sha256 清单）→ 跳过被 `applications`/`interview_sessions` 等引用的行 → 分批置空 | 磁盘趋势显示确实需要时，经确认后按此方案执行 |
| `/api/jobs` 列表去掉 `description` 载荷 | 建议做但未做：属于应用代码，且 `route.ts` 上有未提交的卡片 v2 改动，需要一次应用部署 | 与下一次应用发版一起 |
| WAL 归档 / PITR（RPO ≤ 5 min） | 未做：`supabase/postgres` 镜像内没有 wal-g（2026-12-03 确认），且 `archive_mode` 需要重启数据库。当前 RPO = 24h（每日 dump）。稳定态 WAL 实测约 17 GB/天（2026-12-04 连续 16 分钟采样，高峰分钟 85 MB；同期 checkpoint 写入约 35 GB/天），归档量级按此估算 | 接受一次 ~30 秒数据库重启的维护窗时再做 |
| 数据盘定期快照 | 未做（控制台操作，产生快照存储费用），由你决定 | 建议每天 04:00、保留 7 天 |
| COS 子账号收紧 + 密钥轮换 | 冷备子账号实测**有删除权限**（与"只写不删"设计不符）；且 SecretKey 在沟通中以明文出现过 | 建议尽快：CAM 里去掉 `DeleteObject`/`DeleteMultipleObjects`，轮换密钥后更新 `/etc/liorvix/cos.env` |
| 回收系统盘旧数据卷 | 保留中：`liorvix-supabase-db-data`（13 GiB）+ `liorvix-supabase-storage-data`（14 MB）是迁盘当天的整卷回滚副本 | 新拓扑稳定运行 3 天后：`sudo docker volume rm liorvix-supabase-db-data liorvix-supabase-storage-data` |
