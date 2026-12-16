<#
.SYNOPSIS
  Load the real production sample into the local 5439/55434 dev copy of jobs_v3,
  then optionally apply 0189 (v8) and run the verification script.

.DESCRIPTION
  Local-only writes: target is the isolated `liorvix-dev` stack
  (deploy/supabase-dev/.env -> DB 127.0.0.1:55434). It refuses to run against any
  other port unless -Force is passed, and it never reads the production proxy
  (.env.local / port 5439).

  Import path:
    1. staging table public.ai_match_realdata_stage (14 exported columns)
    2. \copy from the CSV (client-side read; the server path can be anywhere)
    3. insert into public.jobs_v3 -> the 7 jobs_v3 triggers compute
       ai_match_search (title+direction+requirements+description),
       matches_target_region, lane/closure_evidence and job_ai_match_scopes
    4. analyze
    5. parity checks: per-market/direction counts, empty ai_match_search,
       and the jobs_v3 region backfill equivalent (0 mismatches expected)

.EXAMPLE
  pwsh -File scripts/load-ai-match-realdata.ps1
  pwsh -File scripts/load-ai-match-realdata.ps1 -ApplyV8
#>
[CmdletBinding()]
param(
  [string]$CsvPath = 'tmp/ai-match-realdata/export/ai_match_samples.csv',
  [int]$Port = 55434,
  [switch]$ApplyV8,
  [switch]$Force
)

$ErrorActionPreference = 'Stop'
if ($Port -ne 55434 -and -not $Force) {
  throw "port $Port is not the isolated dev instance (55434). Pass -Force if you really mean it."
}
$csvSource = (Resolve-Path $CsvPath).Path
# psql on Windows cannot open a path containing non-ASCII characters (fopen gets
# the ANSI code page bytes); the workspace path has Chinese characters, so hand
# \copy an ASCII-only temp copy. While copying, drop a leading psql command tag
# (`SET`) if the artifact was produced before the export switched to PGOPTIONS.
$csv = Join-Path $env:TEMP 'liorvix-ai-match-samples.csv'
$bytes = [System.IO.File]::ReadAllBytes($csvSource)
$offset = 0
$nl = [Array]::IndexOf($bytes, [byte]10)
if ($nl -gt 0) {
  $head = [System.Text.Encoding]::UTF8.GetString($bytes, 0, $nl).TrimEnd([char]13)
  if ($head -notlike 'market,id,*') { $offset = $nl + 1 }
}
$src = [System.IO.File]::OpenRead($csvSource)
try {
  $dst = [System.IO.File]::Open($csv, [System.IO.FileMode]::Create)
  try {
    $src.Position = $offset
    $src.CopyTo($dst)
  } finally { $dst.Close() }
} finally { $src.Close() }
$csv = $csv.Replace('\', '/')
$devEnv = 'deploy/supabase-dev/.env'
if (-not (Test-Path $devEnv)) { throw "missing $devEnv" }
$password = (Get-Content $devEnv | Where-Object { $_ -match '^POSTGRES_PASSWORD=' }) -replace '^POSTGRES_PASSWORD=', ''
if (-not $password) { throw 'POSTGRES_PASSWORD missing from deploy/supabase-dev/.env' }
$env:PGPASSWORD = $password
$psql = 'C:\Program Files\PostgreSQL\17\bin\psql.exe'
if (-not (Test-Path $psql)) { $psql = 'psql' }

$base = @('-h', '127.0.0.1', '-p', "$Port", '-U', 'postgres', '-d', 'postgres', '-X', '-v', 'ON_ERROR_STOP=1')
function Invoke-Sql([string]$sql) {
  $tmp = Join-Path $env:TEMP ("ai-match-load-" + [guid]::NewGuid().ToString('N') + '.sql')
  [System.IO.File]::WriteAllText($tmp, $sql, (New-Object System.Text.UTF8Encoding($false)))
  & $psql @base -f $tmp
  if ($LASTEXITCODE -ne 0) { throw "psql failed: $tmp" }
  Remove-Item $tmp -ErrorAction SilentlyContinue
}

Write-Host '[load] 1/5 staging table'
Invoke-Sql @'
drop table if exists public.ai_match_realdata_stage;
create table public.ai_match_realdata_stage (
  market text,
  id integer primary key,
  title text,
  company text,
  region text,
  direction text,
  audience text,
  job_type text,
  experience_min_years numeric,
  description text,
  requirements text,
  is_closed boolean,
  display_status text,
  is_active boolean,
  created_at timestamptz
);
'@

Write-Host '[load] 2/5 \copy from CSV'
$copy = "\copy public.ai_match_realdata_stage from '$csv' with (format csv, header true)"
Invoke-Sql $copy

Write-Host '[load] 3/5 insert into public.jobs_v3 (triggers compute ai_match_search / scope)'
Invoke-Sql @'
insert into public.jobs_v3
  (id, title, company, region, direction, audience, job_type, experience_min_years,
   description, requirements, is_closed, display_status, is_active, created_at)
select id, title, company, region, direction, audience, job_type, experience_min_years,
       description, requirements, is_closed, display_status, is_active, created_at
  from public.ai_match_realdata_stage
on conflict (id) do nothing;
'@

Write-Host '[load] 4/5 analyze + region backfill parity'
Invoke-Sql @'
analyze public.jobs_v3;
analyze public.job_ai_match_scopes;
-- jobs-region-backfill.sql targets public.jobs, which 0164/0165 dropped; on the
-- v3-only schema the same reconciliation is `set region = region` so the
-- BEFORE triggers re-run. Expect 0 rows (fresh inserts already used the new scope fn).
update public.jobs_v3 j
   set region = j.region
 where j.matches_target_region is distinct from public.job_region_matches_target(j.region);
'@

Write-Host '[load] 5/5 parity report'
Invoke-Sql @'
\pset pager off
select 'stage_rows' as k, count(*)::text as v from public.ai_match_realdata_stage
union all
select 'jobs_v3_rows', count(*)::text from public.jobs_v3
union all
select 'empty_ai_match_search', count(*)::text from public.jobs_v3
 where ai_match_search is null or ai_match_search = ''::tsvector
union all
select 'scope_rows', count(*)::text from public.job_ai_match_scopes
union all
select 'region_mismatches', count(*)::text from public.jobs_v3
 where matches_target_region is distinct from public.job_region_matches_target(region);

select s.market, s.direction, count(*) as staged,
       count(j.id) as loaded,
       count(*) filter (where j.ai_match_search is null) as empty_search
  from public.ai_match_realdata_stage s
  left join public.jobs_v3 j on j.id = s.id
 group by 1, 2 order by 1, 3 desc;
'@

if ($ApplyV8) {
  Write-Host '[load] apply 0189 (v8 + two indexes)'
  Invoke-Sql (Get-Content -Raw 'supabase/migrations/0189_ai_match_retrieval_v8.sql')
  Write-Host '[load] run scripts/verify-ai-match-retrieval-v8-index.sql'
  Invoke-Sql (Get-Content -Raw 'scripts/verify-ai-match-retrieval-v8-index.sql')
}
Write-Host '[load] done'
