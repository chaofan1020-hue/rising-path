# 服务器文件存储与容量规划（企业级）

> 适用对象：`liorvix.com` 生产机（腾讯云 · 硅谷圣克拉拉，8 vCPU / 16 GB / **50 GB 单块系统盘**）
> 版本：2026-11-30　维护人：运维
> 关联文档：[监控与演练](./monitoring-and-drills.md)、`自托管迁移计划`（已归档，见 `job-acquisition-progress.md`）、`岗位库归档计划`（已归档，见 `job-acquisition-progress.md`）

---

## 0. 一页速览

| 阶段 | 动作 | 耗时 | 新增月费 | 停机 | 回收/收益 |
|---|---|---|---|---|---|
| **P0** | journald + 日志轮转限额 | 15 min | 0 | 无 | 3~4 GiB |
| **P0** | COS 接入 + 备份全量上云 | 60 min | ≈ 10~20 元（资源包内） | 无 | 冷数据不再占盘 |
| **P0** | 本地热备收敛到 2~3 份 | 20 min | 0 | 无 | 3~5 GiB |
| **P0** | 旧 `jobs` 表归档（条件执行） | 2~3 h | 0 | 无 | 5.5 GiB |
| **P1** | 定时冷备 + 容量趋势 + 绝对余量红线 | 30 min | 0 | 无 | 容量可预测、可告警 |
| **P2** | 月度从 COS 恢复演练 + 容量复盘 | 每月 1 次 | 0 | 无 | 可恢复性证据 |

> 结论：**不扩盘、不升配**，先把冷数据搬离系统盘，50 GB 盘可稳定留出 15 GiB 以上余量；等趋势显示确实需要时再按 §6.6 在线扩盘。

---

## 1. 问题定义

现状（实测，2026-11 各文档汇总）：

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

## 2. 目标架构：四层存储

```
┌──────────────────────────────────────────────────────────────┐
│ 热层  云硬盘 /   （唯一需要低延迟的地方）                      │
│   • Postgres PGDATA（Docker volume db-data）                  │
│   • /opt/liorvix-backups 最近 2~3 份 dump（恢复窗口）          │
│   • /opt/liorvix-archive 待上云暂存                            │
├──────────────────────────────────────────────────────────────┤
│ 温层  同一块盘，但有硬上限                                     │
│   • journald ≤ 800 MB / 14 天                                  │
│   • nginx 日志 ≤ 200 MB/文件 × 14 份                           │
├──────────────────────────────────────────────────────────────┤
│ 冷层  腾讯云 COS（标准存储，资源包抵扣）                        │
│   • liorvix/db-backups/  每日 dump + .pre.sql + .sha256        │
│   • 版本控制 + 生命周期（防误删、控容量）                       │
├──────────────────────────────────────────────────────────────┤
│ 归档层（可选，需另购归档资源包）                                │
│   • 已关闭岗位导出、季度历史备份                                │
└──────────────────────────────────────────────────────────────┘
```

数据流：

```
pg_dump ──► /opt/liorvix-backups/liorvix-<ts>.dump
                │                     │
                │                     ├─ 本地保留 2~3 份（快速恢复）
                │                     └─ sha256 旁证
                ▼
        cos-offload.sh（每日 04:20）
                │  上传 → 校验大小 + sha256
                ▼
        COS liorvix/db-backups/  ──► 生命周期：转储/过期删除（按资源包能力）
```

**3-2-1 原则落地**：本地 1 份热备 + COS 同地域 1 份 + COS 跨地域复制 1 份（可选）= 3 份、2 种介质、1 份异地。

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

| 路径 | 属主/权限 | 放什么 | 上限 |
|---|---|---|---|
| `/opt/liorvix` | `ubuntu:ubuntu` 755 | 代码、`dist/`、`.next/`、releases 快照（≤3 份） | 3 GiB |
| `/opt/liorvix-backups` | `root:root` **700** | 最近 2~3 份 dump + 演练报告 | 5 GiB |
| `/opt/liorvix-archive` | `root:root` 700 | 待上 COS 的导出/归档暂存 | 2 GiB |
| `/var/lib/liorvix-storage` | `root:root` 700 | 容量快照、冷备状态与日志 | 100 MiB |
| `/etc/liorvix` | `root:root` **700** | `monitor.env`、`cos.env`（均 600） | — |
| `/var/log` | 系统默认 | nginx / journald，受 §6.2 限额 | 1.5 GiB |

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

### 5.1 本地 50 GiB 预算（目标稳态）

| 项 | 目标上限 |
|---|---|
| OS + 基础软件 + Docker 镜像 | 7 GiB |
| `/opt/liorvix`（代码 + 构建 + 3 份 release） | 3 GiB |
| Postgres PGDATA（含 `pg_wal` ≤3 GiB） | 11 GiB |
| `/opt/liorvix-backups`（2~3 份热备） | 5 GiB |
| `/opt/liorvix-archive`（暂存） | 2 GiB |
| `/var/log` + journald | 1.5 GiB |
| swap / 临时 / 碎片 | 3 GiB |
| **合计** | **32.5 GiB** |
| **预期余量** | **≈ 17.5 GiB（35%）** |

### 5.2 触发线（写进巡检与人工判断）

| 水位 | 判定 | 动作 |
|---|---|---|
| 剩余 ≥ 12 GiB | 绿 | 正常 |
| 剩余 6 ~ 12 GiB | 黄 | 跑 `storage-audit.sh`，检查备份/日志/归档 |
| 剩余 < 6 GiB | **红（healthcheck FAIL，邮件告警）** | 立即执行 §6.5 清理；必要时扩盘 |
| 剩余 < 2 GiB | 黑 | 先停 `liorvix-jobs-*` timer 保写入，再清理（PG 写满会报 `No space left on device`） |

数据库侧：`pg_database_size('postgres')` > **15 GiB**，或 7 日趋势显示余量月降 > 8 GiB → 启动扩盘评估（§6.6）。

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

## 6. 分阶段执行

> 所有命令在**生产服务器**上执行；先确保仓库已部署到 `/opt/liorvix`（`pnpm run deploy:prod` 或按现有发布流程）。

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
sudo logrotate -d /etc/logrotate.d/liorvix   # 预演，确认没有报错
sudo logrotate -f /etc/logrotate.d/liorvix   # 立刻轮转一次
sudo du -sh /var/log
```

**验收**：`journalctl --disk-usage` ≤ 800 MB；`du -sh /var/log` 明显下降；`/api/health` 仍 200。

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

```bash
# 1) 先打快照（控制台：云服务器 → 快照）
# 2) 控制台：云硬盘 → 扩容（如 50G → 100G）
# 3) 实例内扩容分区与文件系统（在线，无需重启）
sudo growpart /dev/vda 2
sudo resize2fs /dev/vda2          # xfs 用 sudo xfs_growfs /
df -h /
```

**验收**：`df -h /` 容量变为新值、`/api/health` 200、5 个 Supabase 容器 healthy。

> 优先「扩系统盘」而不是「为备份单独挂数据盘」：冷数据放 COS 更便宜；
> 数据盘每 GB 单价与系统盘相同，只适合放**需要本地低延迟**的热数据。

---

## 7. 上线命令汇总（可直接照抄）

```bash
cd /opt/liorvix

# 1) 日志限额
sudo mkdir -p /etc/systemd/journald.conf.d
sudo cp deploy/journald/liorvix.conf /etc/systemd/journald.conf.d/
sudo systemctl restart systemd-journald && sudo journalctl --vacuum-size=500M
sudo cp deploy/logrotate/liorvix /etc/logrotate.d/liorvix && sudo logrotate -f /etc/logrotate.d/liorvix

# 2) COS 配置
curl -fsSL https://rclone.org/install.sh | sudo bash
sudo mkdir -p /etc/liorvix
sudo install -m 600 -o root -g root deploy/cos.env.example /etc/liorvix/cos.env
sudo editor /etc/liorvix/cos.env

# 3) 预演 → 真实上传
sudo DRY_RUN=1 RETAIN_LOCAL=2 bash scripts/storage/cos-offload.sh
sudo DRY_RUN=0 RETAIN_LOCAL=2 bash scripts/storage/cos-offload.sh

# 4) 定时任务
sudo cp deploy/systemd/liorvix-cos-offload.* deploy/systemd/liorvix-storage-audit.* /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now liorvix-cos-offload.timer liorvix-storage-audit.timer

# 5) 巡检红线
sudo editor /etc/liorvix/monitor.env     # DISK_FREE_FAIL_GIB=6 / DISK_FREE_WARN_GIB=12
sudo bash scripts/monitor/health-alert.sh --dry-run

# 6) 盘点 + 验收
sudo bash scripts/storage/storage-audit.sh
df -h /
```

---

## 8. 验收清单

| # | 检查 | 通过标准 |
|---|---|---|
| 1 | 日志上限 | `journalctl --disk-usage` ≤ 800 MB；nginx 日志按天轮转 |
| 2 | COS 冷备 | 远端对象数 ≥ 本地原有份数，每份有 `.sha256`；`cos-offload-status.json` `ok:true` |
| 3 | 本地收敛 | `/opt/liorvix-backups` 仅 2~3 份 dump，总量 ≤ 5 GiB |
| 4 | 磁盘余量 | `df -h /` 剩余 ≥ 15 GiB |
| 5 | 定时任务 | 两个 timer `active`，下次触发时间可见 |
| 6 | 红线告警 | `health-alert.sh` 的 `[3b]` 项正常；故意把 `DISK_FREE_WARN_GIB` 调大能触发提醒（验证后改回） |
| 7 | 备份可用 | 本地最新 dump `pg_restore -l` 可读；远端 dump 能被 `rclone copyto` 拉回 |
| 8 | 恢复演练 | 从 **COS 拉取**一份 dump 跑 `restore-drill.sh`，结果「通过」 |
| 9 | 无回归 | `/api/health`、`/jobs`、`/admin` 全 200；5 个 Supabase 容器 healthy |

从 COS 恢复演练命令：

```bash
sudo rclone copyto "cos:${COS_BUCKET}/liorvix/db-backups/<某一份>.dump" /tmp/restore-from-cos.dump
sudo DUMP_FILE=/tmp/restore-from-cos.dump NO_MAIL=1 bash /opt/liorvix/scripts/migrate/restore-drill.sh
sudo rm -f /tmp/restore-from-cos.dump
```

---

## 9. 回滚

全部改动都是**可逆且不破坏数据**的：

| 改动 | 回滚 |
|---|---|
| journald 限额 | 删 `/etc/systemd/journald.conf.d/liorvix.conf`，`systemctl restart systemd-journald` |
| logrotate | 删 `/etc/logrotate.d/liorvix` |
| COS 冷备 | `systemctl disable --now liorvix-cos-offload.timer`；删 `/etc/liorvix/cos.env` |
| 本地收敛 | 不动：`db-backup.sh` 仍按 `RETENTION_DAYS=3` 独立保留，冷备失败也不会丢唯一副本 |
| 巡检红线 | 从 `/etc/liorvix/monitor.env` 删掉 `DISK_FREE_*`，回到默认 6/12 |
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
| 每日 03:20 | 数据库全量备份 | `liorvix-db-backup.timer` |
| 每日 04:20 | 备份上 COS + 本地收敛 | `liorvix-cos-offload.timer` |
| 每日 05:10 | 容量盘点 + 趋势快照 | `liorvix-storage-audit.timer` |
| 每 3 分钟 | 基础设施/余量巡检 + 邮件告警 | `liorvix-monitor.timer` |
| 每月 1 日 04:30 | 恢复演练 | `liorvix-restore-drill.timer` |
| 每季度 | **从 COS 拉 dump 演练** + 复盘资源包用量 | §8 命令 |
| 每半年 | 轮换 COS 子账号密钥 | CAM 控制台 |

---

## 12. 交付物清单

| 文件 | 作用 |
|---|---|
| `docs/server-storage-capacity-plan.md` | 本文，执行主计划 |
| `scripts/storage/storage-audit.sh` | 只读盘点 + 趋势预测 + JSON 输出 |
| `scripts/storage/cos-offload.sh` | 备份上 COS（dry-run 默认、校验后才清本地） |
| `deploy/cos.env.example` | COS 配置模板（600） |
| `deploy/systemd/liorvix-cos-offload.{service,timer}` | 每日冷备 |
| `deploy/systemd/liorvix-storage-audit.{service,timer}` | 每日容量盘点 |
| `deploy/journald/liorvix.conf` | journald 上限 |
| `deploy/logrotate/liorvix` | 文件日志轮转 |
| `scripts/migrate/healthcheck.sh` | 新增「绝对余量红线」（`[3b]`） |
| `scripts/migrate/db-backup.sh` | 新增「空间不足 5 GiB 拒绝备份」闸门 |
| `deploy/monitor.env.example` | 新增 `DISK_FREE_*` 阈值说明 |
