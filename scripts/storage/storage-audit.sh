#!/usr/bin/env bash
# =============================================================================
# Liorvix · 服务器文件存储盘点（只读）
# =============================================================================
# 回答三个问题：
#   1) 现在盘上谁在占空间（分区 / 目录 / 数据库 / 备份 / 日志）；
#   2) 按最近 30 天趋势，还剩多少天到「绝对余量警戒线」；
#   3) 冷备是否已经推到腾讯云 COS（配置了 /etc/liorvix/cos.env 才会查）。
#
# 用法：
#   bash scripts/storage/storage-audit.sh              # 人读报告
#   bash scripts/storage/storage-audit.sh --json       # 只输出 JSON（给看板/脚本）
#   STATE_DIR=/var/lib/liorvix-storage bash scripts/storage/storage-audit.sh
#
# 安全：
#   * 只读。不删除、不修改任何业务文件；唯一写入是 $STATE_DIR/usage.tsv 趋势快照。
#   * docker / psql / rclone / journalctl 任一缺失时自动降级，不报错退出。
#
# 退出码：
#   0 = 盘点完成（不代表容量健康）
#   1 = 已低于绝对余量红线（$WARN_FREE_GIB），给 timer/巡检用
# =============================================================================
set -uo pipefail

STATE_DIR="${STATE_DIR:-/var/lib/liorvix-storage}"
SNAP="${STATE_DIR}/usage.tsv"
SUPABASE_DIR="${SUPABASE_DIR:-/opt/supabase}"
BACKUP_DIR="${BACKUP_DIR:-/opt/liorvix-backups}"
# 该路径是指向 /data/backups 的软链接；du / find 不跟随软链接，先解析成真实路径
BACKUP_DIR="$(readlink -f "${BACKUP_DIR}" 2>/dev/null || printf '%s' "${BACKUP_DIR}")"
ARCHIVE_DIR="${ARCHIVE_DIR:-/opt/liorvix-archive}"
APP_DIR="${APP_DIR:-/opt/liorvix}"
COS_ENV_FILE="${COS_ENV_FILE:-/etc/liorvix/cos.env}"
WARN_FREE_GIB="${WARN_FREE_GIB:-12}"
TREND_DAYS="${TREND_DAYS:-30}"
JSON_ONLY=0
[ "${1:-}" = "--json" ] && JSON_ONLY=1

mkdir -p "$STATE_DIR" 2>/dev/null || true

out() { [ "$JSON_ONLY" = "1" ] || printf '%s\n' "$*"; }

kib_to_h() {
  local kib="${1:-0}"
  if command -v numfmt >/dev/null 2>&1; then
    numfmt --to=iec --suffix=B --from-unit=1024 "$kib" 2>/dev/null || printf '%s KiB' "$kib"
  else
    awk -v k="$kib" 'BEGIN { printf "%.1f GiB", k / 1048576 }'
  fi
}

dir_kib() {
  if [ -d "$1" ]; then
    du -xsk "$1" 2>/dev/null | awk 'NR==1 { print $1 }'
  fi
}

compose_psql() {
  [ -f "${SUPABASE_DIR}/docker-compose.yml" ] || return 1
  command -v docker >/dev/null 2>&1 || return 1
  docker compose -f "${SUPABASE_DIR}/docker-compose.yml" --env-file "${SUPABASE_DIR}/.env" \
    exec -T db psql -U supabase_admin -h 127.0.0.1 -d postgres -tAc "$1" 2>/dev/null | tr -d '[:space:]'
}

# ---- 当前容量 -------------------------------------------------------------
root_avail_kib=0
root_used_kib=0
root_total_kib=0
root_pct="?"
if df -Pk / >/dev/null 2>&1; then
  read -r root_avail_kib root_used_kib root_total_kib root_pct < <(
    df -Pk / 2>/dev/null | awk 'NR==2 { pct=$(NF-1); gsub(/%/, "", pct); print $(NF-2), $(NF-3), $(NF-4), pct }'
  )
fi
: "${root_avail_kib:=0}"; : "${root_used_kib:=0}"; : "${root_total_kib:=0}"
# df 输出异常时（例如 fs 名含空格被拆列）兜底为 0，避免后面算术报错/JSON 非法
case "$root_avail_kib" in ''|*[!0-9]*) root_avail_kib=0 ;; esac
case "$root_used_kib"  in ''|*[!0-9]*) root_used_kib=0 ;; esac
case "$root_total_kib" in ''|*[!0-9]*) root_total_kib=0 ;; esac

# 数据盘 /data（2026-12-03 起）：PGDATA、备份、Storage 文件都迁到了这块盘上，
# 所以"还剩多少天触线"要看它，而不是系统盘。
DATA_WARN_FREE_GIB="${DATA_WARN_FREE_GIB:-20}"
STORAGE_FILES_DIR="${STORAGE_FILES_DIR:-/data/supabase/storage}"
data_avail_kib=0; data_used_kib=0; data_total_kib=0; data_pct="?"
if findmnt -n -o TARGET /data >/dev/null 2>&1; then
  read -r data_avail_kib data_used_kib data_total_kib data_pct < <(
    df -Pk /data 2>/dev/null | awk 'NR==2 { pct=$(NF-1); gsub(/%/, "", pct); print $(NF-2), $(NF-3), $(NF-4), pct }'
  )
fi
case "$data_avail_kib" in ''|*[!0-9]*) data_avail_kib=0 ;; esac
case "$data_used_kib"  in ''|*[!0-9]*) data_used_kib=0 ;; esac
case "$data_total_kib" in ''|*[!0-9]*) data_total_kib=0 ;; esac
storage_files_kib=$(dir_kib "$STORAGE_FILES_DIR"); storage_files_kib="${storage_files_kib:-0}"

db_bytes=$(compose_psql "select pg_database_size('postgres')" || true)
v3_bytes=$(compose_psql "select pg_total_relation_size('public.jobs_v3')" || true)
old_jobs_bytes=$(compose_psql "select pg_total_relation_size('public.jobs')" || true)

# 备份目录总量与文件数
backup_kib=$(dir_kib "$BACKUP_DIR"); backup_kib="${backup_kib:-0}"
dump_count=0
if compgen -G "${BACKUP_DIR}/liorvix-*.dump" >/dev/null 2>&1; then
  dump_count=$(find "$BACKUP_DIR" -maxdepth 1 -type f -name 'liorvix-*.dump' 2>/dev/null | wc -l | tr -d ' ')
fi
newest_dump=""
if [ "$dump_count" -gt 0 ]; then
  newest_dump=$(ls -1t "${BACKUP_DIR}"/liorvix-*.dump 2>/dev/null | head -1)
fi

app_kib=$(dir_kib "$APP_DIR"); app_kib="${app_kib:-0}"
archive_kib=$(dir_kib "$ARCHIVE_DIR"); archive_kib="${archive_kib:-0}"
log_kib=$(dir_kib "/var/log"); log_kib="${log_kib:-0}"

journal_usage=""
if command -v journalctl >/dev/null 2>&1; then
  journal_usage=$(journalctl --disk-usage 2>/dev/null | sed -n 's/^Archived and active journals take up \(.*\) in the file system\.$/\1/p')
fi

# ---- COS 侧（只读，配置缺失就跳过）----------------------------------------
cos_objects=""
cos_size=""
if [ -f "$COS_ENV_FILE" ] && command -v rclone >/dev/null 2>&1; then
  # shellcheck disable=SC1090
  set -a; . "$COS_ENV_FILE" 2>/dev/null || true; set +a
  if [ -n "${COS_BUCKET:-}" ] && [ -n "${COS_SECRET_ID:-}" ] && [ -n "${COS_SECRET_KEY:-}" ]; then
    export RCLONE_CONFIG_COS_TYPE="s3"
    export RCLONE_CONFIG_COS_PROVIDER="${COS_RCLONE_PROVIDER:-TencentCOS}"
    export RCLONE_CONFIG_COS_ACCESS_KEY_ID="$COS_SECRET_ID"
    export RCLONE_CONFIG_COS_SECRET_ACCESS_KEY="$COS_SECRET_KEY"
    export RCLONE_CONFIG_COS_ENDPOINT="${COS_RCLONE_ENDPOINT:-https://cos.${COS_REGION:-na-siliconvalley}.myqcloud.com}"
    cos_objects=$(rclone lsf --files-only "cos:${COS_BUCKET}/${COS_PREFIX:-liorvix/db-backups}/" 2>/dev/null | wc -l | tr -d ' ')
    cos_size=$(rclone size "cos:${COS_BUCKET}/${COS_PREFIX:-liorvix/db-backups}/" 2>/dev/null | tr '\n' ' ')
  fi
fi

# ---- 趋势：最近一次 ≥1 天前的快照 -----------------------------------------
now=$(date +%s)
trend_rate_kib=""
trend_days_left=""
trend_since=""
if [ -s "$SNAP" ]; then
  row=$(awk -F'\t' -v now="$now" -v cutoff="$(( now - TREND_DAYS * 86400 ))" '
    ($1 + 0) >= cutoff && (now - ($1 + 0)) >= 86400 { print; exit }' "$SNAP" 2>/dev/null)
  if [ -n "${row:-}" ]; then
    IFS=$'\t' read -r s_epoch s_free _s_db _s_v3 _s_bk <<< "$row"
    days=$(( (now - s_epoch) / 86400 ))
    [ "$days" -ge 1 ] || days=1
    trend_since=$(( (now - s_epoch) / 86400 ))
    trend_rate_kib=$(( (root_avail_kib - s_free) / days ))
    warn_kib=$(( WARN_FREE_GIB * 1024 * 1024 ))
    if [ "$trend_rate_kib" -lt 0 ]; then
      remain=$(( root_avail_kib - warn_kib ))
      [ "$remain" -gt 0 ] || remain=0
      trend_days_left=$(( remain / (-trend_rate_kib) ))
    fi
  fi
fi

# 数据盘趋势：快照第 6 列是 /data 可用量（旧快照没有这一列，跳过即可）
data_trend_rate_kib=""
data_trend_days_left=""
if [ -n "${row:-}" ] && [ -n "${days:-}" ]; then
  s_data=$(printf '%s\n' "$row" | awk -F'\t' '{ print $6 }')
  case "$s_data" in ''|*[!0-9]*) ;; *)
    data_trend_rate_kib=$(( (data_avail_kib - s_data) / days ))
    if [ "$data_trend_rate_kib" -lt 0 ]; then
      remain=$(( data_avail_kib - DATA_WARN_FREE_GIB * 1024 * 1024 ))
      [ "$remain" -gt 0 ] || remain=0
      data_trend_days_left=$(( remain / (-data_trend_rate_kib) ))
    fi
  ;; esac
fi

# 追加快照 + 只保留 120 天
printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$now" "$root_avail_kib" "${db_bytes:-0}" "${v3_bytes:-0}" "${backup_kib:-0}" "$data_avail_kib" >> "$SNAP" 2>/dev/null || true
if [ -f "$SNAP" ]; then
  awk -F'\t' -v cutoff="$(( now - 120 * 86400 ))" '($1 + 0) >= cutoff' "$SNAP" > "${SNAP}.tmp" 2>/dev/null \
    && mv -f "${SNAP}.tmp" "$SNAP"
fi

# ---- 输出 -----------------------------------------------------------------
if [ "$JSON_ONLY" = "1" ]; then
  printf '{"checked_at":"%s","root":{"avail_kib":%s,"used_kib":%s,"total_kib":%s,"used_pct":"%s","avail_gib":%s},"data":{"mounted":%s,"avail_kib":%s,"used_kib":%s,"total_kib":%s,"used_pct":"%s","avail_gib":%s,"warn_free_gib":%s,"rate_kib_per_day":"%s","days_to_warn":"%s"},"db":{"database_bytes":%s,"jobs_v3_bytes":%s,"jobs_bytes":%s},"backup":{"dir_kib":%s,"dump_count":%s,"newest":"%s"},"app_kib":%s,"archive_kib":%s,"log_kib":%s,"storage_files_kib":%s,"cos":{"objects":"%s","size":"%s"},"trend":{"since_days":"%s","rate_kib_per_day":"%s","days_to_warn":"%s","warn_free_gib":%s}}\n' \
    "$(date -Iseconds)" \
    "${root_avail_kib:-0}" "${root_used_kib:-0}" "${root_total_kib:-0}" "${root_pct:-?}" \
    "$(awk -v k="${root_avail_kib:-0}" 'BEGIN { printf "%.1f", k / 1048576 }')" \
    "$([ "$data_total_kib" -gt 0 ] && printf true || printf false)" \
    "${data_avail_kib:-0}" "${data_used_kib:-0}" "${data_total_kib:-0}" "${data_pct:-?}" \
    "$(awk -v k="${data_avail_kib:-0}" 'BEGIN { printf "%.1f", k / 1048576 }')" \
    "$DATA_WARN_FREE_GIB" "${data_trend_rate_kib:-}" "${data_trend_days_left:-}" \
    "${db_bytes:-0}" "${v3_bytes:-0}" "${old_jobs_bytes:-0}" \
    "${backup_kib:-0}" "${dump_count:-0}" "${newest_dump:-}" \
    "${app_kib:-0}" "${archive_kib:-0}" "${log_kib:-0}" "${storage_files_kib:-0}" \
    "${cos_objects:-}" "${cos_size:-}" \
    "${trend_since:-}" "${trend_rate_kib:-}" "${trend_days_left:-}" "$WARN_FREE_GIB"
else
  out "=== Liorvix 文件存储盘点 $(date '+%F %T %Z') ==="
  out ""
  out "[系统盘]"
  out "  / 可用 $(kib_to_h "$root_avail_kib") / 总量 $(kib_to_h "$root_total_kib")（已用 ${root_pct}%）"
  out ""
  out "[数据盘 /data]"
  if [ "$data_total_kib" -gt 0 ]; then
    out "  可用 $(kib_to_h "$data_avail_kib") / 总量 $(kib_to_h "$data_total_kib")（已用 ${data_pct}%，警戒线 ${DATA_WARN_FREE_GIB} GiB）"
    out "  PGDATA、备份都在这块盘上；数据库体积见 [数据库]"
  else
    out "  未挂载：PGDATA 必须位于 /data（见 scripts/migrate/healthcheck.sh [3c]）"
  fi
  out ""
  out "[目录占用]"
  out "  /opt/liorvix（代码+构建产物）      $(kib_to_h "$app_kib")"
  out "  /opt/liorvix-backups（本地热备）    $(kib_to_h "$backup_kib")（${dump_count} 份 dump，实际位于 /data/backups）"
  out "  /opt/liorvix-archive（待上云暂存）  $(kib_to_h "$archive_kib")"
  out "  /data/supabase/storage（简历/图片） $(kib_to_h "$storage_files_kib")"
  out "  /var/log（系统+nginx）             $(kib_to_h "$log_kib")"
  [ -n "$journal_usage" ] && out "  journald                         ${journal_usage}"
  out ""
  out "[数据库]"
  if [ -n "${db_bytes:-}" ]; then
    out "  库总量          $(kib_to_h "$(( db_bytes / 1024 ))")"
    out "  jobs_v3（在架）  $(kib_to_h "$(( ${v3_bytes:-0} / 1024 ))")"
    out "  jobs（旧表）     $(kib_to_h "$(( ${old_jobs_bytes:-0} / 1024 ))")"
  else
    out "  跳过（docker / compose 不可用）"
  fi
  out ""
  out "[备份]"
  if [ -n "$newest_dump" ]; then
    out "  最新：$(basename "$newest_dump")  $(du -h "$newest_dump" 2>/dev/null | cut -f1)"
  else
    out "  未找到 liorvix-*.dump"
  fi
  out ""
  out "[COS 冷备]"
  if [ -n "${cos_objects:-}" ]; then
    out "  对象数 ${cos_objects}；${cos_size:-（大小不可读）}"
  else
    out "  未配置或 rclone 不可用（见 /etc/liorvix/cos.env）"
  fi
  out ""
  out "[趋势]"
  if [ -n "${trend_rate_kib:-}" ]; then
    if [ "$trend_rate_kib" -lt 0 ]; then
      out "  近 ${trend_since:-?} 天平均每天净减少 $(kib_to_h "$(( -trend_rate_kib ))")"
      if [ -n "${trend_days_left:-}" ]; then
        out "  预计 ${trend_days_left} 天后触及 ${WARN_FREE_GIB} GiB 警戒线"
      else
        out "  已低于 ${WARN_FREE_GIB} GiB 警戒线"
      fi
    else
      out "  近 ${trend_since:-?} 天空间未下降（每天 +$(kib_to_h "$trend_rate_kib")）"
    fi
  else
    out "  快照不足 1 天，下次运行后开始出趋势"
  fi
  out ""
  if [ "$data_total_kib" -gt 0 ]; then
    out ""
    out "[数据盘趋势]"
    if [ -n "${data_trend_rate_kib:-}" ]; then
      if [ "$data_trend_rate_kib" -lt 0 ]; then
        out "  近 ${trend_since:-?} 天平均每天净减少 $(kib_to_h "$(( -data_trend_rate_kib ))")"
        if [ -n "${data_trend_days_left:-}" ]; then
          out "  预计 ${data_trend_days_left} 天后触及 ${DATA_WARN_FREE_GIB} GiB 警戒线"
        else
          out "  已低于 ${DATA_WARN_FREE_GIB} GiB 警戒线"
        fi
      else
        out "  近 ${trend_since:-?} 天空间未下降（每天 +$(kib_to_h "$data_trend_rate_kib")）"
      fi
    else
      out "  快照不足 1 天，明天同一时间开始出趋势"
    fi
  fi
  out ""
  if [ "$root_avail_kib" -lt $(( WARN_FREE_GIB * 1024 * 1024 )) ] \
     || { [ "$data_total_kib" -gt 0 ] && [ "$data_avail_kib" -lt $(( DATA_WARN_FREE_GIB * 1024 * 1024 )) ]; }; then
    out "  结论：有分区低于警戒线，按 docs/server-storage-capacity-plan.md §6 处置"
  else
    out "  结论：各分区均高于警戒线"
  fi
fi

if [ "${root_avail_kib:-0}" -lt $(( WARN_FREE_GIB * 1024 * 1024 )) ] \
   || { [ "$data_total_kib" -gt 0 ] && [ "${data_avail_kib:-0}" -lt $(( DATA_WARN_FREE_GIB * 1024 * 1024 )) ]; }; then
  exit 1
fi
exit 0
