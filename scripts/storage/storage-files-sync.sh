#!/usr/bin/env bash
# =============================================================================
# Liorvix · Supabase Storage 文件卷 → 腾讯云 COS 只增不删增量复制
# =============================================================================
# 职责：把 /data/supabase/storage 下的全部对象（学生简历、头像、公司 Logo）
#       增量复制到 COS 业务桶 liorvix-storage-<APPID>（走同地域 VPC 内网）。
#
# 保证：
#   1. 只增不删（append-only）：绝不删除 COS 上的历史或当前学生简历；
#   2. 幂等快速：一次 lsf 拉取远端清单，跳过大小一致的已有文件，仅上传新增/变化文件；
#   3. 零 HeadObject：采用 rcat --s3-no-check-bucket，避开 COS 对 HEAD 返回 400 的问题；
#   4. 写状态 JSON（/var/lib/liorvix-storage/storage-files-sync-status.json），失败可告警。
#
# 用法：
#   sudo bash scripts/storage/storage-files-sync.sh
#   DRY_RUN=1 sudo bash scripts/storage/storage-files-sync.sh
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

STORAGE_BUCKET="${COS_STORAGE_BUCKET:-}"
COS_REGION="${COS_REGION:-na-siliconvalley}"
STORAGE_PREFIX="${COS_STORAGE_PREFIX:-supabase-storage}"
STORAGE_PREFIX="${STORAGE_PREFIX#/}"; STORAGE_PREFIX="${STORAGE_PREFIX%/}"
LOCAL_DIR="${STORAGE_LOCAL_DIR:-/data/supabase/storage}"
DRY_RUN="${DRY_RUN:-0}"
MAIL_ON_FAIL="${MAIL_ON_FAIL:-1}"
STATE_DIR="${STATE_DIR:-/var/lib/liorvix-storage}"
LOG="${STORAGE_LOG_FILE:-${STATE_DIR}/storage-files-sync.log}"
STATUS_FILE="${STATE_DIR}/storage-files-sync-status.json"

mkdir -p "$STATE_DIR" 2>/dev/null || true

UPLOADED=0; SKIPPED=0; FAILED=0; TOTAL=0

log() { printf '[storage-sync %s] %s\n' "$(date '+%F %T')" "$*" | tee -a "$LOG" >&2; }

write_status() {
  local ok="${1:-0}" msg="${2:-}"
  printf '{"checked_at":"%s","ok":%s,"bucket":"%s","prefix":"%s","total":%s,"uploaded":%s,"skipped":%s,"failed":%s,"message":"%s"}\n' \
    "$(date -Iseconds)" \
    "$([ "$ok" = "1" ] && printf true || printf false)" \
    "${STORAGE_BUCKET:-}" "${STORAGE_PREFIX:-}" \
    "$TOTAL" "$UPLOADED" "$SKIPPED" "$FAILED" \
    "$(printf '%s' "$msg" | tr '"' "'")" > "${STATUS_FILE}.tmp" 2>/dev/null \
    && mv -f "${STATUS_FILE}.tmp" "$STATUS_FILE" 2>/dev/null || true
}

notify_fail() {
  [ "$MAIL_ON_FAIL" = "1" ] || return 0
  local mailer="${REPO_ROOT}/scripts/monitor/send-mail.py"
  [ -f "$mailer" ] || return 0
  command -v python3 >/dev/null 2>&1 || return 0
  python3 "$mailer" --subject "Storage 文件 COS 同步失败：$1" \
    --body "时间：$(date '+%F %T %Z')
主机：$(hostname)
Bucket：${STORAGE_BUCKET:-未配置}/${STORAGE_PREFIX:-}
本地目录：${LOCAL_DIR}
错误：$1" >/dev/null 2>&1 || true
}

die() { log "ERROR: $*"; write_status 0 "$*"; notify_fail "$*"; exit 1; }

[ -n "$STORAGE_BUCKET" ] || die "COS_STORAGE_BUCKET 未配置（${COS_ENV_FILE}）"
[ -n "${COS_SECRET_ID:-}" ] || die "COS_SECRET_ID 未配置"
[ -n "${COS_SECRET_KEY:-}" ] || die "COS_SECRET_KEY 未配置"
command -v rclone >/dev/null 2>&1 || die "rclone 未安装"
[ -d "$LOCAL_DIR" ] || die "本地存储目录不存在：${LOCAL_DIR}"

export RCLONE_CONFIG_COS_TYPE="s3"
export RCLONE_CONFIG_COS_PROVIDER="${COS_RCLONE_PROVIDER:-TencentCOS}"
export RCLONE_CONFIG_COS_ACCESS_KEY_ID="${COS_STORAGE_SECRET_ID:-$COS_SECRET_ID}"
export RCLONE_CONFIG_COS_SECRET_ACCESS_KEY="${COS_STORAGE_SECRET_KEY:-$COS_SECRET_KEY}"
export RCLONE_CONFIG_COS_ENDPOINT="${COS_RCLONE_ENDPOINT:-https://cos-internal.${COS_REGION}.tencentcos.cn}"

REMOTE_BASE="cos:${STORAGE_BUCKET}/${STORAGE_PREFIX}"

# 拉取一次远端已有对象清单（size;relpath）
declare -A REMOTE_SIZES=()
while IFS=';' read -r rsize rpath; do
  [ -n "${rpath:-}" ] || continue
  REMOTE_SIZES["$rpath"]="$rsize"
done < <(rclone lsf -R --s3-no-check-bucket --files-only --format "sp" "${REMOTE_BASE}/" 2>/dev/null || true)

while IFS= read -r -d '' file; do
  TOTAL=$((TOTAL + 1))
  rel="${file#${LOCAL_DIR}/}"
  size="$(stat -c %s "$file" 2>/dev/null || echo 0)"
  if [ "${REMOTE_SIZES[$rel]:-}" = "$size" ]; then
    SKIPPED=$((SKIPPED + 1))
    continue
  fi
  if [ "$DRY_RUN" = "1" ]; then
    log "[dry-run] would upload ${rel} (${size} bytes)"
    UPLOADED=$((UPLOADED + 1))
    continue
  fi
  if rclone rcat --s3-no-check-bucket --s3-chunk-size 16M --retries 3 --low-level-retries 5 \
      "${REMOTE_BASE}/${rel}" < "$file" 2>>"$LOG"; then
    UPLOADED=$((UPLOADED + 1))
  else
    log "upload failed: ${rel}"
    FAILED=$((FAILED + 1))
  fi
done < <(find "$LOCAL_DIR" -type f -print0)

if [ "$FAILED" -gt 0 ]; then
  write_status 0 "failed=${FAILED}"
  notify_fail "${FAILED} 个业务文件同步 COS 失败"
  log "done with failures: total=${TOTAL} uploaded=${UPLOADED} skipped=${SKIPPED} failed=${FAILED}"
  exit 1
fi

write_status 1 "ok"
if [ "$UPLOADED" -gt 0 ] || [ "$DRY_RUN" = "1" ]; then
  log "done: total=${TOTAL} uploaded=${UPLOADED} skipped=${SKIPPED} failed=0"
fi
