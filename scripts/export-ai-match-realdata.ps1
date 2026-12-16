<#
.SYNOPSIS
  Read-only export of a real jobs_v3 subset + schema artefacts from production for
  local v7/v8 AI-match comparison (task R-1b-local).

.DESCRIPTION
  Connects with the same SSH path the rest of the repo uses (.deploy.env ->
  PROD_HOST / PROD_SSH_KEY -> `sudo -n docker exec liorvix-supabase-db psql`),
  runs ONLY SELECT / pg_dump / COPY ... TO STDOUT, writes everything under /tmp/
  on the server, then pulls it back with scp.

  The sample SQL lives next to this script: scripts/export-ai-match-realdata.sql.
  Re-runnable: every step overwrites its own artefact; nothing on the server or in
  production is modified. A SHA256SUMS manifest is produced on both sides.

.EXAMPLE
  pwsh -File scripts/export-ai-match-realdata.ps1
  pwsh -File scripts/export-ai-match-realdata.ps1 -OutDir tmp/ai-match-realdata/export
#>
[CmdletBinding()]
param(
  [string]$OutDir = 'tmp/ai-match-realdata/export',
  [string]$RemoteDir = '/tmp/ai-match-export',
  [switch]$SkipData,
  # Re-download the artefacts already sitting in $RemoteDir without re-exporting
  # (useful when a transfer dies, or to rebuild a local copy).
  [switch]$PullOnly
)

$ErrorActionPreference = 'Stop'
$workspace = (Get-Location).Path
$exportSql = Join-Path $workspace 'scripts/export-ai-match-realdata.sql'
if (-not (Test-Path $exportSql)) { throw "missing $exportSql" }

# ---- credentials from .deploy.env (never printed) ----
$deployEnv = Join-Path $workspace '.deploy.env'
if (-not (Test-Path $deployEnv)) { throw "missing $deployEnv (PROD_HOST / PROD_SSH_KEY)" }
$config = @{}
Get-Content $deployEnv | Where-Object { $_ -match '^[A-Z0-9_]+=' } | ForEach-Object {
  $k, $v = $_ -split '=', 2
  $config[$k] = $v.Trim()
}
$prodHost = $config['PROD_HOST']
$prodKey = $config['PROD_SSH_KEY']
if (-not $prodHost -or -not $prodKey) { throw '.deploy.env 缺少 PROD_HOST 或 PROD_SSH_KEY' }
if (-not (Test-Path $prodKey)) { throw "SSH key not found: $prodKey" }

$sshArgs = @('-i', $prodKey, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', '-o', 'StrictHostKeyChecking=accept-new')
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

# ---- remote script (literal: no PowerShell interpolation) ----
$remote = @'
set -euo pipefail
OUT="__OUT__"
SKIP_DATA="__SKIP_DATA__"
mkdir -p "$OUT"
# statement_timeout goes through PGOPTIONS: `set statement_timeout` would print a
# "SET" command tag on stdout and corrupt the CSV's first line.
PSQL=(sudo -n docker exec -i -e PGOPTIONS=-c\ statement_timeout=300s liorvix-supabase-db psql -U postgres -d postgres -X -v ON_ERROR_STOP=1)

echo "[remote] functions / triggers / indexes / columns"
"${PSQL[@]}" -At -c "select pg_get_functiondef('public.ai_match_region_scope(text)'::regprocedure);" > "$OUT/fn_ai_match_region_scope.sql"
"${PSQL[@]}" -At -c "select pg_get_functiondef('public.job_region_matches_target(text)'::regprocedure);" > "$OUT/fn_job_region_matches_target.sql"
"${PSQL[@]}" -At -c "select pg_get_functiondef('public.search_ai_match_candidates_v7(text[],text[],text[],integer)'::regprocedure);" > "$OUT/fn_search_ai_match_candidates_v7.sql"
"${PSQL[@]}" -At -c "select pg_get_functiondef('public.jobs_v3_sync_search()'::regprocedure);" > "$OUT/fn_jobs_v3_sync_search.sql"
"${PSQL[@]}" -At -F '|' -c "select tgname, pg_get_triggerdef(oid) from pg_trigger where tgrelid='public.jobs_v3'::regclass and not tgisinternal order by tgname;" > "$OUT/jobs_v3_triggers.txt"
"${PSQL[@]}" -At -c "select indexdef from pg_indexes where schemaname='public' and tablename='jobs_v3' order by 1;" > "$OUT/jobs_v3_indexes.txt"
"${PSQL[@]}" -At -F '|' -c "select column_name, data_type, is_nullable, coalesce(column_default,'') from information_schema.columns where table_schema='public' and table_name='jobs_v3' order by ordinal_position;" > "$OUT/jobs_v3_columns.txt"
sudo -n docker exec -i liorvix-supabase-db pg_dump -U postgres -d postgres --schema-only --table=public.jobs_v3 > "$OUT/jobs_v3_schema.sql"

echo "[remote] production 1200-window snapshot"
"${PSQL[@]}" -At -F '|' -c "
with w as (
  select direction, created_at from public.jobs_v3
   where is_active and is_closed is not true and display_status in ('listed','enriched')
     and public.ai_match_region_scope(region::text) = 'us'
   order by created_at desc, id desc limit 1200
)
select 'total', count(*)::text, min(created_at)::text, max(created_at)::text from w
union all
select 'direction', direction, count(*)::text, '' from w group by direction order by 1, 3 desc;" > "$OUT/window_1200_us.txt"

if [ "$SKIP_DATA" = "false" ]; then
  echo "[remote] COPY ... TO STDOUT stratified sample (may take ~1 min)"
  # psql runs inside the db container, so the host path only works via stdin.
  "${PSQL[@]}" -f - < "$OUT/export-ai-match-realdata.sql" > "$OUT/ai_match_samples.csv"
  echo "[remote] rows-ish: $(wc -l < "$OUT/ai_match_samples.csv") physical lines, $(du -h "$OUT/ai_match_samples.csv" | cut -f1)"
fi

cd "$OUT"
# Explicit list on purpose: a leftover chunk_* from an interrupted transfer must
# never end up inside the archive.
ARTEFACTS="ai_match_samples.csv fn_ai_match_region_scope.sql fn_job_region_matches_target.sql fn_search_ai_match_candidates_v7.sql fn_jobs_v3_sync_search.sql jobs_v3_columns.txt jobs_v3_indexes.txt jobs_v3_schema.sql jobs_v3_triggers.txt window_1200_us.txt"
sha256sum $ARTEFACTS > SHA256SUMS
rm -f ai-match-export.tar.gz chunk_*.part
tar czf ai-match-export.tar.gz $ARTEFACTS SHA256SUMS
ls -lh ai-match-export.tar.gz
'@

$remote = $remote.Replace('__OUT__', $RemoteDir).Replace('__SKIP_DATA__', $(if ($SkipData) { 'true' } else { 'false' }))

$tmpRemote = Join-Path $env:TEMP 'ai-match-remote-export.sh'
[System.IO.File]::WriteAllText($tmpRemote, ($remote -replace "`r`n", "`n"), (New-Object System.Text.UTF8Encoding($false)))

if (-not $PullOnly) {
  Write-Host "[export] 1/4 upload helper + sample SQL to ${prodHost}:$RemoteDir"
  & ssh @sshArgs $prodHost "mkdir -p $RemoteDir"
  if ($LASTEXITCODE -ne 0) { throw 'ssh mkdir failed' }
  & scp -C -i $prodKey -o BatchMode=yes $tmpRemote "${prodHost}:$RemoteDir/remote_export.sh"
  & scp -C -i $prodKey -o BatchMode=yes $exportSql "${prodHost}:$RemoteDir/export-ai-match-realdata.sql"
  if ($LASTEXITCODE -ne 0) { throw 'scp upload failed' }

  Write-Host '[export] 2/4 run read-only export on the server'
  & ssh @sshArgs $prodHost "bash $RemoteDir/remote_export.sh"
  if ($LASTEXITCODE -ne 0) { throw 'remote export failed' }
} else {
  Write-Host '[export] 1-2/4 skipped (PullOnly): reusing the artefacts already on the server'
}

# This link throttles scp to a few KB/s and intermittently stalls a stream mid-file.
# ServerAlive* turns a stall into an error, and the loop re-tries the whole file
# instead of hanging forever (observed: one 10 MB pull stalled at ~4.8 MB).
Write-Host '[export] 3/4 pull the tarball (single stream, keepalive, 3 attempts)'
$tarPath = Join-Path $OutDir 'ai-match-export.tar.gz'
$pulled = $false
for ($attempt = 1; $attempt -le 3 -and -not $pulled; $attempt++) {
  if ($attempt -gt 1) { Write-Host "  retry $attempt/3" }
  & scp -C -i $prodKey -o BatchMode=yes -o ConnectTimeout=20 `
    -o ServerAliveInterval=15 -o ServerAliveCountMax=3 `
    "${prodHost}:$RemoteDir/ai-match-export.tar.gz" $tarPath
  $pulled = ($LASTEXITCODE -eq 0) -and (Test-Path $tarPath) -and ((Get-Item $tarPath).Length -gt 0)
}
if (-not $pulled) { throw 'scp download failed after 3 attempts' }

Write-Host '[export] 4/4 extract + manifest'
& tar xzf $tarPath -C $OutDir
if ($LASTEXITCODE -ne 0) { throw 'tar failed' }
$manifest = Get-Content (Join-Path $OutDir 'SHA256SUMS') -Raw
$manifest | Set-Content -Encoding utf8 (Join-Path $OutDir 'SHA256SUMS.local.txt')
Get-ChildItem $OutDir -File | Where-Object { $_.Name -ne 'ai-match-export.tar.gz' } |
  Select-Object Name, Length | Sort-Object Name | Format-Table -AutoSize
Write-Host "[export] done -> $OutDir"
Write-Host '[export] NOTE: production writes: none (SELECT / pg_dump / COPY TO STDOUT only)'
