#!/usr/bin/env bash
# =============================================================================
# Liorvix · 把 Supabase 的有状态数据从系统盘迁到数据盘 /data（一次性迁移）
# =============================================================================
# 做什么：
#   1. 停应用与巡检 timer → 干净关闭 Supabase 栈（Postgres 正常 shutdown）；
#   2. rsync 把 named volume 里的 PGDATA 与 Storage 文件复制到 /data/supabase/{db-data,storage}；
#   3. 逐项核对文件数与字节数，完全一致后才切换 compose；
#   4. 用新 compose 起栈，等待 healthy，比对行数与文件可读性，再恢复应用与 timer。
#
# 安全：
#   * 旧 named volume 全程只读不动，任何一步失败都回到旧 compose + 旧卷（回滚不丢数据）；
#   * 新 compose 必须已放在 /opt/supabase/docker-compose.yml.new 并通过 `compose config`；
#   * 必须以 root 运行；需要约 5 分钟停机（以 13 GB PGDATA 计）。
#
# 用法：
#   sudo nohup bash scripts/migrate/move-volumes-to-data-disk.sh \
#     > /var/lib/liorvix-storage/migrate-$(date +%Y%m%d-%H%M%S).log 2>&1 &
#   tail -f /var/lib/liorvix-storage/migrate-*.log
# =============================================================================
set -Eeuo pipefail

SUPABASE_DIR=/opt/supabase
COMPOSE_FILE="${SUPABASE_DIR}/docker-compose.yml"
NEW_COMPOSE="${COMPOSE_FILE}.new"
ENV_FILE="${SUPABASE_DIR}/.env"
SRC_DB=/var/lib/docker/volumes/liorvix-supabase-db-data/_data
SRC_ST=/var/lib/docker/volumes/liorvix-supabase-storage-data/_data
DST_DB=/data/supabase/db-data
DST_ST=/data/supabase/storage
STATE_DIR=/var/lib/liorvix-storage
STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP_COMPOSE="${COMPOSE_FILE}.bak-${STAMP}-pre-data-disk"
APP_UNIT=liorvix.service
PAUSED_UNITS=(liorvix-monitor.timer liorvix-jobs-v3-reconcile.timer)
SWITCHED=0
STOPPED=0

log() { printf '[migrate %s] %s\n' "$(date '+%F %T')" "$*"; }
die() { log "ERROR: $*"; exit 1; }

compose() { docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" "$@"; }
psql_q() { docker exec -i liorvix-supabase-db psql -U supabase_admin -d postgres -tAc "$1"; }
count_files() { find "$1" -type f | wc -l | tr -d ' '; }
sum_bytes() { find "$1" -type f -printf '%s\n' | awk '{ s += $1 } END { printf "%d", s }'; }
counts_sql() { psql_q "select (select count(*) from public.jobs_v3) || ',' || (select count(*) from public.resumes) || ',' || (select count(*) from storage.objects) || ',' || (select count(*) from auth.users)"; }

resume_units() { systemctl start "${PAUSED_UNITS[@]}" >/dev/null 2>&1 || true; }

on_error() {
  local rc=$?
  log "FAILED at line $1 (exit ${rc})"
  if [ "${SWITCHED}" = "1" ]; then
    log "ROLLBACK: 恢复迁移前的 compose，回到旧 named volume"
    cat "${BACKUP_COMPOSE}" > "${COMPOSE_FILE}"
  fi
  if [ "${STOPPED}" = "1" ]; then
    compose up -d || true
    systemctl start "${APP_UNIT}" || true
    resume_units
    log "rollback done; app/timers restarted on the previous layout"
  fi
  exit "${rc}"
}
trap 'on_error $LINENO' ERR

# ---- 前置检查 ---------------------------------------------------------------
[ "$(id -u)" = "0" ] || die "must run as root"
[ "$(findmnt -n -o TARGET /data 2>/dev/null)" = "/data" ] || die "/data 不是一个独立挂载点"
[ -f "${NEW_COMPOSE}" ] || die "缺少 ${NEW_COMPOSE}"
[ -f "${COMPOSE_FILE}" ] || die "缺少 ${COMPOSE_FILE}"
[ -d "${SRC_DB}" ] && [ -d "${SRC_ST}" ] || die "源 named volume 不存在"
[ ! -e "${DST_DB}" ] && [ ! -e "${DST_ST}" ] || die "目标目录已存在（拒绝覆盖）"
mkdir -p "${STATE_DIR}"
docker compose -f "${NEW_COMPOSE}" --env-file "${ENV_FILE}" config -q || die "新 compose 校验失败"

SRC_KIB=$(du -sk "${SRC_DB}" "${SRC_ST}" | awk '{ s += $1 } END { print int(s / 1024) }')
AVAIL_GIB=$(df -Pk /data | awk 'NR==2 { print int($(NF-2) / 1048576) }')
[ "${AVAIL_GIB}" -ge $(( SRC_KIB / 1024 + 10 )) ] || die "/data 剩余 ${AVAIL_GIB} GiB 不足（需要约 $(( SRC_KIB / 1024 + 10 )) GiB）"
log "preflight ok: source ≈ $(( SRC_KIB / 1024 )) GiB, /data free ${AVAIL_GIB} GiB"

# ---- 1. 停应用与 timer，取停机后的行数基线 ----------------------------------
log "=== 停机开始 ==="
systemctl stop "${PAUSED_UNITS[@]}" || true
systemctl stop "${APP_UNIT}"
for _ in $(seq 1 30); do systemctl is-active -q "${APP_UNIT}" || break; sleep 1; done
systemctl is-active -q "${APP_UNIT}" && die "应用未能停止"

BASE_COUNTS="$(counts_sql)"
[ -n "${BASE_COUNTS}" ] || die "读取基线行数失败"
log "baseline (jobs_v3,resumes,storage.objects,auth.users) = ${BASE_COUNTS}"

# ---- 2. 干净关闭整栈 ---------------------------------------------------------
STOPPED=1
compose stop
for _ in $(seq 1 45); do
  [ "$(docker ps -q --filter name=liorvix-supabase | wc -l | tr -d ' ')" = "0" ] && break
  sleep 2
done
[ "$(docker ps -q --filter name=liorvix-supabase | wc -l | tr -d ' ')" = "0" ] || die "仍有容器在运行"
docker logs --tail 5 liorvix-supabase-db 2>&1 | tail -2 | sed 's/^/[pg] /'
log "stack stopped cleanly"

# ---- 3. 复制并逐字节核对 ------------------------------------------------------
mkdir -p /data/supabase && chmod 755 /data/supabase
log "rsync PGDATA -> ${DST_DB}"
rsync -aHAX --numeric-ids --info=progress2,stats2 "${SRC_DB}/" "${DST_DB}/" 2>&1 | tail -3 | sed 's/^/[rsync] /'
log "rsync storage files -> ${DST_ST}"
rsync -aHAX --numeric-ids "${SRC_ST}/" "${DST_ST}/"

for pair in "${SRC_DB}:${DST_DB}" "${SRC_ST}:${DST_ST}"; do
  s="${pair%%:*}"; d="${pair##*:}"
  sf="$(count_files "${s}")"; df_="$(count_files "${d}")"
  sb="$(sum_bytes "${s}")"; db="$(sum_bytes "${d}")"
  [ "${sf}" = "${df_}" ] || die "文件数不一致：${sf} vs ${df_}"
  [ "${sb}" = "${db}" ] || die "字节数不一致：${sb} vs ${db}"
  log "verified ${d}: files=${df_} bytes=${db} owner=$(stat -c '%u:%g %a' "${d}")"
done

# ---- 4. 切换 compose 并启动 ---------------------------------------------------
cp -a "${COMPOSE_FILE}" "${BACKUP_COMPOSE}"
cat "${NEW_COMPOSE}" > "${COMPOSE_FILE}"
compose config -q
SWITCHED=1
log "starting stack on /data (previous compose saved: ${BACKUP_COMPOSE})"
compose up -d

for _ in $(seq 1 60); do
  total="$(docker ps --filter name=liorvix-supabase -q | wc -l | tr -d ' ')"
  bad="$(docker ps --filter name=liorvix-supabase --format '{{.Status}}' | grep -vc '(healthy)' || true)"
  [ "${total}" = "5" ] && [ "${bad}" = "0" ] && break
  sleep 3
done
docker ps --filter name=liorvix-supabase --format '{{.Names}}\t{{.Status}}' | sed 's/^/[container] /'
[ "${total}" = "5" ] && [ "${bad}" = "0" ] || die "容器未在限定时间内全部 healthy"

docker exec liorvix-supabase-db psql -U supabase_admin -d postgres -tAc "select 'pgdata='||current_setting('data_directory')" | sed 's/^/[pg] /'

AFTER_COUNTS="$(counts_sql)"
[ "${AFTER_COUNTS}" = "${BASE_COUNTS}" ] || die "行数与基线不一致：${AFTER_COUNTS} vs ${BASE_COUNTS}"
log "row counts match baseline: ${AFTER_COUNTS}"

# Storage：通过 storage-api 真实读取一个对象验证文件可读。imgproxy 渲染不做硬性判定：
# 配了 IMGPROXY_KEY/SALT 时，未签名的转换请求会被拒绝（400 InvalidRequest），这是该
# 服务的默认安全行为，不是迁移问题。
OBJ="$(psql_q "select bucket_id||'/'||name from storage.objects where bucket_id='risingpath-assets' order by name limit 1")"
[ -n "${OBJ}" ] || die "storage.objects 里没有可用来验证的对象"
C1="$(curl -s -o /dev/null -m 15 -w '%{http_code}' "http://127.0.0.1:5100/object/public/${OBJ}")"
C2="$(curl -s -o /dev/null -m 20 -w '%{http_code}' "http://127.0.0.1:5100/render/image/public/${OBJ}?width=64")"
[ "${C1}" = "200" ] || die "storage 读取对象失败 HTTP ${C1}"
log "storage object readable (${C1}); imgproxy render HTTP ${C2}（未签名请求被拒绝属预期）: ${OBJ}"

# ---- 5. 恢复应用与 timer ------------------------------------------------------
systemctl start "${APP_UNIT}"
APP_OK=0
for _ in $(seq 1 30); do
  [ "$(curl -s -o /dev/null -m 5 -w '%{http_code}' http://127.0.0.1:5000/api/health)" = "200" ] && { APP_OK=1; break; }
  sleep 2
done
[ "${APP_OK}" = "1" ] || die "应用 /api/health 未恢复 200"
resume_units

trap - ERR
SWITCHED=0; STOPPED=0
log "=== 停机结束 === 旧 named volume 保留未动，可作回滚副本；稳定后用下面命令回收系统盘："
log "    docker volume rm liorvix-supabase-db-data liorvix-supabase-storage-data"
df -h / /data | sed 's/^/[df] /'
