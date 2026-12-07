#!/usr/bin/env bash
# =============================================================================
# Liorvix · 数据库备份 → 腾讯云 COS 冷备
# =============================================================================
# 职责：把 /opt/liorvix-backups 里的 liorvix-*.dump（以及伴生 .pre.sql / .sha256）
#       推到 COS，校验通过后再清理本地超出保留份数的旧备份。
#
# 默认 dry-run（DRY_RUN=1）。只有 systemd 单元里显式设置 DRY_RUN=0 才会真正上传/删除。
#
# 保证：
#   1. 先上传 → 再校验（远端大小 + 旁证 sha256）→ 校验通过才允许删本地；
#   2. 幂等：远端已存在且大小一致则跳过上传；
#   3. 失败不静默：写状态文件并（可选）发告警邮件；
#   4. 只删 $LOCAL_DIR 下本脚本自己命名的 liorvix-*.dump / .pre.sql / .sha256，不动别的文件。
#
# 依赖：rclone（支持 TencentCOS provider，https://rclone.org）
# 配置：/etc/liorvix/cos.env（600），模板见 deploy/cos.env.example
#
# 用法：
#   DRY_RUN=1 bash scripts/storage/cos-offload.sh          # 预演（默认）
#   DRY_RUN=0 bash scripts/storage/cos-offload.sh          # 真正执行
#   RETAIN_LOCAL=2 DRY_RUN=0 bash scripts/storage/cos-offload.sh
# =============================================================================
set -Eeuo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"

COS_ENV_FILE="${COS_ENV_FILE:-/etc/liorvix/cos.env}"
if [ -f "$COS_ENV_FILE" ]; then
  # shellcheck disable=SC1090
  set -a; . "$COS_ENV_FILE"; set +a
fi

COS_BUCKET="${COS_BUCKET:-}"
COS_REGION="${COS_REGION:-na-siliconvalley}"
COS_PREFIX="${COS_PREFIX:-liorvix/db-backups}"
LOCAL_DIR="${LOCAL_DIR:-/opt/liorvix-backups}"
# 该路径是指向 /data/backups 的软链接，统一按真实路径处理
LOCAL_DIR="$(readlink -f "${LOCAL_DIR}" 2>/dev/null || printf '%s' "${LOCAL_DIR}")"
RETAIN_LOCAL="${RETAIN_LOCAL:-2}"
DRY_RUN="${DRY_RUN:-1}"
MAIL_ON_FAIL="${MAIL_ON_FAIL:-1}"
STATE_DIR="${STATE_DIR:-/var/lib/liorvix-storage}"
LOG="${LOG_FILE:-${STATE_DIR}/cos-offload.log}"
STATUS_FILE="${STATE_DIR}/cos-offload-status.json"

# 规范化前缀：去掉首尾斜杠，避免出现 // 或空段
COS_PREFIX="${COS_PREFIX#/}"; COS_PREFIX="${COS_PREFIX%/}"

mkdir -p "$STATE_DIR" 2>/dev/null || true

UPLOADED=0; SKIPPED=0; FAILED=0; PRUNED=0

log() { printf '[offload %s] %s\n' "$(date '+%F %T')" "$*" | tee -a "$LOG" >&2; }

write_status() {
  local ok="${1:-0}" msg="${2:-}"
  printf '{"checked_at":"%s","ok":%s,"bucket":"%s","prefix":"%s","uploaded":%s,"skipped":%s,"failed":%s,"local_pruned":%s,"message":"%s"}\n' \
    "$(date -Iseconds)" \
    "$([ "$ok" = "1" ] && printf true || printf false)" \
    "${COS_BUCKET:-}" "${COS_PREFIX:-}" \
    "$UPLOADED" "$SKIPPED" "$FAILED" "$PRUNED" \
    "$(printf '%s' "$msg" | tr '"' "'")" > "${STATUS_FILE}.tmp" 2>/dev/null \
    && mv -f "${STATUS_FILE}.tmp" "$STATUS_FILE" 2>/dev/null || true
}

notify_fail() {
  [ "$MAIL_ON_FAIL" = "1" ] || return 0
  local mailer="${REPO_ROOT}/scripts/monitor/send-mail.py"
  [ -f "$mailer" ] || return 0
  command -v python3 >/dev/null 2>&1 || return 0
  python3 "$mailer" --subject "COS 冷备失败：$1" \
    --body "时间：$(date '+%F %T %Z')
主机：$(hostname)
Bucket：${COS_BUCKET:-未配置}/${COS_PREFIX:-}
本地目录：${LOCAL_DIR}
错误：$1

排查：
  tail -50 ${LOG}
  df -h /
  rclone lsf cos:${COS_BUCKET:-bucket}/${COS_PREFIX:-prefix}/ | tail" \
    >/dev/null 2>&1 || true
}

die() { log "ERROR: $*"; write_status 0 "$*"; notify_fail "$*"; exit 1; }

# ---- 前置校验 -------------------------------------------------------------
[ -n "$COS_BUCKET" ]            || die "COS_BUCKET 未配置（${COS_ENV_FILE}）"
[ -n "${COS_SECRET_ID:-}" ]     || die "COS_SECRET_ID 未配置（${COS_ENV_FILE}）"
[ -n "${COS_SECRET_KEY:-}" ]    || die "COS_SECRET_KEY 未配置（${COS_ENV_FILE}）"
command -v rclone >/dev/null 2>&1 || die "rclone 未安装（https://rclone.org/install/）"
[ -d "$LOCAL_DIR" ]             || die "本地备份目录不存在：${LOCAL_DIR}"

export RCLONE_CONFIG_COS_TYPE="s3"
# TencentCOS 需要 rclone >= 1.60；发行版旧包可用 COS_RCLONE_PROVIDER=Other 兼容
export RCLONE_CONFIG_COS_PROVIDER="${COS_RCLONE_PROVIDER:-TencentCOS}"
export RCLONE_CONFIG_COS_ACCESS_KEY_ID="$COS_SECRET_ID"
export RCLONE_CONFIG_COS_SECRET_ACCESS_KEY="$COS_SECRET_KEY"
export RCLONE_CONFIG_COS_ENDPOINT="${COS_RCLONE_ENDPOINT:-https://cos.${COS_REGION}.myqcloud.com}"

REMOTE_BASE="cos:${COS_BUCKET}/${COS_PREFIX}"

remote_size() {
  rclone lsf --s3-no-check-bucket --files-only --format "sp" "${REMOTE_BASE}/" 2>/dev/null \
    | awk -F';' -v n="$1" '$2 == n { print $1; exit }'
}

remote_sha() {
  rclone cat --s3-no-check-bucket "${REMOTE_BASE}/$1.sha256" 2>/dev/null | awk 'NR==1 { print $1 }'
}

put() {  # $1=local  $2=remote name
  # 用 rcat 流式上传而不是 copyto：COS 对 HeadObject 回 400 Bad Request，而 copyto 在上传前
  # （即使带 --no-check-dest）也会先 HEAD 目标，导致 100% 失败。rcat 不做目标探测，
  # 且本脚本自己用 remote_size()/remote_sha() 做大小 + sha256 校验，不依赖 rclone 的检查。
  # --s3-no-check-bucket：COS 对 HeadBucket 同样回 400，rclone 会误判"桶不存在"并尝试
  # CreateBucket（又是 400）。桶由控制台建好，这里跳过检查。
  # 流式分片 32M：单对象上限约 312 GiB（10000 × 32M），远大于任何一份 dump。
  rclone rcat --s3-no-check-bucket --s3-chunk-size 32M \
    --retries 3 --low-level-retries 5 \
    "${REMOTE_BASE}/$2" < "$1" 2>>"$LOG"
}

DRY_TAG=""; [ "$DRY_RUN" = "1" ] && DRY_TAG="（dry-run，不会真的上传/删除）"
log "start ${COS_BUCKET}/${COS_PREFIX} from ${LOCAL_DIR} (region=${COS_REGION}, retain_local=${RETAIN_LOCAL}) ${DRY_TAG}"

# ---- 收集本地备份（按 mtime 倒序）----------------------------------------
DUMPS=()
if compgen -G "${LOCAL_DIR}/liorvix-*.dump" >/dev/null 2>&1; then
  while IFS= read -r line; do
    [ -n "$line" ] && DUMPS+=("$line")
  done < <(ls -1t "${LOCAL_DIR}"/liorvix-*.dump 2>/dev/null || true)
fi
if [ "${#DUMPS[@]}" -eq 0 ]; then
  log "没有找到 liorvix-*.dump，退出"
  write_status 1 "no local dumps"
  exit 0
fi

# ---- 逐份上传 + 校验 ------------------------------------------------------
declare -A VERIFIED=()
for f in "${DUMPS[@]}"; do
  [ -f "$f" ] || continue
  name="$(basename "$f")"
  size="$(stat -c %s "$f" 2>/dev/null || echo 0)"
  if [ "${size:-0}" -le 0 ]; then
    log "skip empty file: ${name}"
    FAILED=$((FAILED + 1))
    continue
  fi

  rsize="$(remote_size "$name" || true)"
  if [ "${rsize:-}" = "$size" ]; then
    log "skip (remote size match): ${name} (${size} bytes)"
    SKIPPED=$((SKIPPED + 1))
  elif [ "$DRY_RUN" = "1" ]; then
    log "[dry-run] would upload ${name} (${size} bytes) -> ${REMOTE_BASE}/${name}"
    UPLOADED=$((UPLOADED + 1))
  else
    if ! put "$f" "$name"; then
      log "upload failed: ${name}"
      FAILED=$((FAILED + 1))
      continue
    fi
    rsize="$(remote_size "$name" || true)"
    if [ "${rsize:-}" != "$size" ]; then
      log "size mismatch after upload: ${name} local=${size} remote=${rsize:-missing}"
      FAILED=$((FAILED + 1))
      continue
    fi
    UPLOADED=$((UPLOADED + 1))
  fi

  # 旁证 sha256：本地没有就生成；远端没有/不一致就上传
  side="${f}.sha256"
  if [ ! -f "$side" ]; then
    hash="$(sha256sum "$f" 2>/dev/null | awk '{ print $1 }')"
    [ -n "$hash" ] || { log "sha256sum failed: ${name}"; FAILED=$((FAILED + 1)); continue; }
    printf '%s  %s\n' "$hash" "$name" > "$side"
  fi
  local_sha="$(awk 'NR==1 { print $1 }' "$side")"

  if [ "$DRY_RUN" = "1" ]; then
    log "[dry-run] would verify sha256 ${name} (${local_sha})"
    VERIFIED["$name"]=1
    continue
  fi

  rsha="$(remote_sha "$name" || true)"
  if [ "${rsha:-}" != "$local_sha" ]; then
    if ! put "$side" "${name}.sha256"; then
      log "sidecar upload failed: ${name}.sha256"
      FAILED=$((FAILED + 1))
      continue
    fi
    rsha="$(remote_sha "$name" || true)"
  fi
  if [ "${rsha:-}" != "$local_sha" ]; then
    log "sha256 verify failed: ${name} local=${local_sha} remote=${rsha:-missing}"
    FAILED=$((FAILED + 1))
    continue
  fi
  log "verified: ${name} (${size} bytes, sha256 ok)"
  VERIFIED["$name"]=1

  # 伴生 .pre.sql：`--schema=` 过滤的 dump 不含 CREATE EXTENSION，恢复前必须先执行它，
  # 否则从 COS 裸机恢复会在第一个依赖扩展（pg_trgm / pgcrypto / uuid-ossp）的对象上报错。
  # 本地收敛会把 .pre.sql 连同旧 dump 一起删掉，所以它必须在删除前就上云。
  pre="${f%.dump}.pre.sql"
  if [ -f "$pre" ]; then
    pre_name="$(basename "$pre")"
    pre_size="$(stat -c %s "$pre" 2>/dev/null || echo 0)"
    rsize_pre="$(remote_size "$pre_name" || true)"
    if [ "${rsize_pre:-}" = "$pre_size" ]; then
      :
    elif [ "$DRY_RUN" = "1" ]; then
      log "[dry-run] would upload ${pre_name} (${pre_size} bytes)"
    elif ! put "$pre" "$pre_name"; then
      log "pre.sql upload failed: ${pre_name}"
      FAILED=$((FAILED + 1))
      continue
    fi
  fi
done

# ---- 清理本地旧备份（只清理已远端校验通过的）-----------------------------
if [ "${#DUMPS[@]}" -gt "$RETAIN_LOCAL" ]; then
  if [ "$FAILED" -gt 0 ]; then
    log "有 ${FAILED} 项失败，跳过本地清理（避免唯一副本被删）"
  else
    idx=0
    for f in "${DUMPS[@]}"; do
      idx=$((idx + 1))
      [ "$idx" -gt "$RETAIN_LOCAL" ] || continue
      name="$(basename "$f")"
      if [ "${VERIFIED[$name]:-0}" != "1" ]; then
        log "keep local (not verified remotely): ${name}"
        continue
      fi
      if [ "$DRY_RUN" = "1" ]; then
        log "[dry-run] would prune local: ${name}"
        PRUNED=$((PRUNED + 1))
        continue
      fi
      rm -f "$f" "${f}.sha256" "${f%.dump}.pre.sql" 2>/dev/null || true
      PRUNED=$((PRUNED + 1))
      log "pruned local: ${name}"
    done
  fi
fi

# ---- 收尾 -----------------------------------------------------------------
if [ "$FAILED" -gt 0 ]; then
  write_status 0 "failed=${FAILED}"
  notify_fail "${FAILED} 个文件上传/校验失败"
  log "done with failures: uploaded=${UPLOADED} skipped=${SKIPPED} failed=${FAILED} pruned=${PRUNED}"
  exit 1
fi

write_status 1 "ok"
log "done: uploaded=${UPLOADED} skipped=${SKIPPED} failed=0 pruned=${PRUNED}"