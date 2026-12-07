#!/bin/sh
# Read-only jobs_v3 integrity and feed freshness watchdog.
# Runs from a systemd timer on the US host. It never writes job data.
#
# History: until 2026-11-30 this compared the `public.jobs` write table against
# the `jobs_v3` shadow. C6/C7 retired `public.jobs`, so the checks below are the
# single-table invariants that replace the cross-table diff. The old script kept
# querying `public.jobs` and therefore failed on every tick for five hours
# without emitting a single alert, because `set -e` aborted before the alert
# branch. A failed query now raises its own alert.
#
# A mismatch/stale feed exits non-zero and, when JOBS_ALERT_WEBHOOK_URL is set,
# posts a generic JSON alert to that webhook.
set -eu

DB="docker exec liorvix-supabase-db psql -U postgres -d postgres -At -F | -v ON_ERROR_STOP=1"
if [ "$(id -u)" -ne 0 ]; then
  DB="sudo -n $DB"
fi

alert() {
  # $1 = reason tokens (space separated), $2 = JSON body
  echo "ALERT$1" >&2
  if [ -n "${JOBS_ALERT_WEBHOOK_URL:-}" ] && command -v curl >/dev/null 2>&1; then
    if ! curl -fsS --max-time 10 -H 'Content-Type: application/json' \
        -d "$2" "$JOBS_ALERT_WEBHOOK_URL" >/dev/null; then
      echo "ALERT webhook delivery failed" >&2
    fi
  fi
}

SQL="$(cat <<'EOSQL'
select
  -- Published (active) and total rows on the single write table.
  (select count(*) from public.jobs_v3 where is_active),
  (select count(*) from public.jobs_v3),
  (select count(*) from public.jobs_v3 where is_active and lane = 'ats'),
  (select count(*) from public.jobs_v3 where is_active and lane = 'legacy'),
  -- lane must follow source_key: ATS rows carry one, legacy rows do not.
  (select count(*) from public.jobs_v3
    where (source_key is null) <> (lane = 'legacy')),
  -- Duplicate natural keys would mean two feeds writing the same posting.
  (select coalesce(sum(n - 1), 0) from (
     select count(*) as n from public.jobs_v3
      where source_key is not null and external_job_id is not null
      group by source_key, external_job_id having count(*) > 1) d),
  -- An ATS row without its natural key cannot be deduped or closed correctly.
  (select count(*) from public.jobs_v3
    where lane = 'ats' and (source_key is null or external_job_id is null)),
  -- Rows we would publish but cannot render.
  (select count(*) from public.jobs_v3
    where is_active and (title is null or company is null or job_url is null)),
  (select count(*) from public.jobs_v3 where not is_active),
  -- Every close must carry evidence (0141 close gate).
  (select count(*) from public.jobs_v3
    where not is_active and (closure_evidence is null or closure_evidence = '{}'::jsonb)),
  -- Active rows the feed has not re-seen for 7 days: a lane may have stalled.
  -- Reported only; the alert thresholds below are deliberately conservative.
  (select count(*) from public.jobs_v3
    where is_active and last_seen_at is not null and last_seen_at < now() - interval '7 days'),
  (select coalesce(extract(epoch from now() - last_incremental_success_at) / 60, 9999)
    from public.job_sync_state where source_system = 'collector_feed'),
  (select coalesce(consecutive_failures, 0)
    from public.job_sync_state where source_system = 'collector_feed'),
  -- Only the collector feed run describes feed health. Official-detail and
  -- per-company enrichment runs share the table but routinely report a skipped
  -- row, and counting those here produced false ALERTs (2026-11-25).
  (select coalesce(r.row_failures, 0)
    from public.job_sync_runs r
    where r.source_system = 'collector_feed'
    order by r.id desc limit 1),
  -- Denominator for the row-failure threshold below. A single permanently
  -- unusable upstream posting is re-rejected on every run (2026-11-30: one
  -- Ashby record with invalid JSON); alerting on any non-zero count would page
  -- every five minutes forever.
  (select coalesce(r.received, 0)
    from public.job_sync_runs r
    where r.source_system = 'collector_feed'
    order by r.id desc limit 1),
  -- Read-path index parity. A filtered listing was 12x slower without these
  -- (930ms vs 75ms on the pre-0157 shadow). A restore or a table rebuild must
  -- not quietly lose them.
  (select count(*) from (values
      ('jobs_v3_active_market_created_idx'),
      ('jobs_v3_active_market_feed_idx'),
      ('jobs_v3_active_region_group_created_idx'),
      ('jobs_v3_active_region_group_feed_idx'),
      ('jobs_v3_active_updated_created_id_idx'),
      ('jobs_v3_active_created_idx'),
      ('jobs_v3_target_active_created_idx'),
      ('jobs_v3_target_active_feed_idx'),
      ('jobs_v3_active_job_type_feed_idx'),
      ('jobs_v3_active_title_trgm_idx'),
      ('jobs_v3_active_company_trgm_idx')
    ) as req(name)
    where not exists (
      select 1 from pg_indexes i
      where i.schemaname = 'public' and i.tablename = 'jobs_v3' and i.indexname = req.name))
EOSQL
)"

err_file="$(mktemp)"
if ! row="$($DB -c "$SQL" 2>"$err_file")"; then
  detail="$(tr '\n' ' ' < "$err_file" | tr -d '"\\' | cut -c1-180)"
  rm -f "$err_file"
  alert " db_query_failed" "{\"event\":\"liorvix_jobs_v3_alert\",\"reasons\":\"db_query_failed\",\"detail\":\"$detail\"}"
  exit 1
fi
rm -f "$err_file"

IFS='|' read -r active v3_total ats legacy bad_lane dup_keys bad_ats_key bad_required \
  closed missing_evidence stale_7d feed_age_minutes consecutive_failures row_failures \
  run_received read_index_gaps <<EOF
$row
EOF

echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) active=$active v3_total=$v3_total ats=$ats legacy=$legacy bad_lane=$bad_lane dup_keys=$dup_keys bad_ats_key=$bad_ats_key bad_required=$bad_required closed=$closed missing_evidence=$missing_evidence stale_7d=$stale_7d feed_age_minutes=$feed_age_minutes consecutive_failures=$consecutive_failures row_failures=$row_failures run_received=$run_received read_index_gaps=$read_index_gaps"

reasons=""
if [ "$bad_lane" -ne 0 ] || [ "$dup_keys" -ne 0 ] || [ "$bad_ats_key" -ne 0 ] \
  || [ "$bad_required" -ne 0 ] || [ "$missing_evidence" -ne 0 ]; then
  reasons="$reasons v3_integrity_mismatch"
fi
max_age="${JOBS_FEED_ALERT_MAX_AGE_MINUTES:-15}"
if awk -v age="$feed_age_minutes" -v max="$max_age" 'BEGIN { exit !(age > max) }'; then
  reasons="$reasons feed_stale_${feed_age_minutes}_minutes"
fi
if [ "$consecutive_failures" -ne 0 ]; then
  reasons="$reasons feed_consecutive_failures_${consecutive_failures}"
fi
# A handful of permanently unusable upstream records is expected; a growing
# share of failures is not. Threshold: more than 0.1% of the run, minimum 10.
max_row_failures="${JOBS_FEED_ALERT_MAX_ROW_FAILURES:-10}"
if [ "$row_failures" -gt "$max_row_failures" ]; then
  reasons="$reasons latest_run_row_failures_${row_failures}_of_${run_received}"
fi
if [ "$read_index_gaps" -ne 0 ]; then
  reasons="$reasons v3_read_index_gaps_${read_index_gaps}"
fi

if [ -n "$reasons" ]; then
  payload="$(printf '{"event":"liorvix_jobs_v3_alert","reasons":"%s","active":%s,"v3_total":%s,"bad_lane":%s,"dup_keys":%s,"bad_ats_key":%s,"bad_required":%s,"missing_evidence":%s,"feed_age_minutes":%s,"consecutive_failures":%s,"row_failures":%s,"run_received":%s,"read_index_gaps":%s}' \
    "$reasons" "$active" "$v3_total" "$bad_lane" "$dup_keys" "$bad_ats_key" "$bad_required" \
    "$missing_evidence" "$feed_age_minutes" "$consecutive_failures" "$row_failures" \
    "$run_received" "$read_index_gaps")"
  alert "$reasons" "$payload"
  exit 1
fi
