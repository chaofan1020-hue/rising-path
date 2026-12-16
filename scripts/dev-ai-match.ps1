<#
.SYNOPSIS
  Bring up (or re-check) the isolated `liorvix-dev` Supabase stack used by the
  R-1b-local real-data validation: DB 127.0.0.1:55434, gateway 5441, mailpit 8026.

.DESCRIPTION
  Mirrors `scripts/test-env/test-env.mjs up`, but against deploy/supabase-dev and
  with the migration ledger pinned to 0167 (production parity: 0168-0188 are
  intentionally not applied, and 0189 is applied separately by
  scripts/load-ai-match-realdata.ps1 -ApplyV8).

  Idempotent: re-running skips the image init, re-aligns role passwords, and the
  migration runner skips already-applied files. It never touches the test stack
  (5440 / 55433) or production.
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$composeDir = 'deploy/supabase-dev'
$composeFile = "$composeDir/docker-compose.yml"
$envFile = "$composeDir/.env"
$compose = @('compose', '-f', $composeFile)
if (-not (Test-Path $envFile)) {
  Copy-Item "$composeDir/.env.example" $envFile
  node scripts/migrate/generate-selfhost-secrets.mjs --write $envFile
  if ($LASTEXITCODE -ne 0) { throw 'failed to generate deploy/supabase-dev/.env' }
}
$envMap = @{}
Get-Content $envFile | Where-Object { $_ -match '^[A-Z0-9_]+=' } | ForEach-Object { $k, $v = $_ -split '=', 2; $envMap[$k] = $v }
$pgPassword = $envMap['POSTGRES_PASSWORD']
if (-not $pgPassword) { throw 'POSTGRES_PASSWORD missing from deploy/supabase-dev/.env' }
$port = $envMap['DB_PORT']; if (-not $port) { $port = '55434' }
$psql = 'C:\Program Files\PostgreSQL\17\bin\psql.exe'
if (-not (Test-Path $psql)) { $psql = 'psql' }
$adminUrl = "postgresql://supabase_admin:$([uri]::EscapeDataString($pgPassword))@127.0.0.1:$port/postgres"

function Invoke-Sql([string]$connection, [string]$sql) {
  $tmp = Join-Path $env:TEMP ('liorvix-dev-' + [guid]::NewGuid().ToString('N') + '.sql')
  [System.IO.File]::WriteAllText($tmp, $sql, (New-Object System.Text.UTF8Encoding($false)))
  & $psql $connection -X -v ON_ERROR_STOP=1 -f $tmp
  if ($LASTEXITCODE -ne 0) { throw "psql failed: $tmp" }
  Remove-Item $tmp -ErrorAction SilentlyContinue
}

Write-Host "[dev] 1/6 database container"
docker @compose up -d --wait --wait-timeout 300 db
if ($LASTEXITCODE -ne 0) { throw 'compose up db failed' }

Write-Host '[dev] 2/6 image init check'
# POSTGRES_HOST=0.0.0.0 makes the image's own entrypoint init skip; run it once by hand
# (it creates the postgres role, auth schema and auth.users). Probe as the image's
# default superuser because `postgres` may not exist yet.
$init = ((docker @compose exec -T -e PGHOST=/var/run/postgresql db psql -U supabase_admin -d postgres -X -At -F '|' -c "select to_regrole('postgres') is not null, to_regclass('auth.users') is not null;" 2>$null) -join "`n").Trim()
if ($init -ne 't|t') {
  docker @compose exec -T -e PGHOST=/var/run/postgresql db sh /docker-entrypoint-initdb.d/migrate.sh
  if ($LASTEXITCODE -ne 0) { throw 'image init failed' }
}

Write-Host '[dev] 3/6 role bootstrap'
$roles = (Get-Content -Raw 'deploy/supabase/bootstrap/10-liorvix-roles.sh').Replace("`r`n", "`n")
$tmpRoles = Join-Path $env:TEMP 'liorvix-dev-roles.sh'
[System.IO.File]::WriteAllText($tmpRoles, $roles, (New-Object System.Text.UTF8Encoding($false)))
docker cp $tmpRoles liorvix-dev-db:/tmp/liorvix-roles.sh | Out-Null
docker @compose exec -T -e "POSTGRES_PASSWORD=$pgPassword" db bash /tmp/liorvix-roles.sh
if ($LASTEXITCODE -ne 0) { throw 'role bootstrap failed' }

Write-Host '[dev] 4/6 other services'
docker @compose up -d --wait --wait-timeout 300
if ($LASTEXITCODE -ne 0) { throw 'compose up failed' }

Write-Host '[dev] 5/6 wait for auth.users + storage.buckets, default privileges'
$env:PGPASSWORD = $pgPassword
$deadline = (Get-Date).AddSeconds(180)
do {
  $row = & $psql -h 127.0.0.1 -p $port -U postgres -d postgres -X -At -F '|' -c "select to_regclass('auth.users') is not null, to_regclass('storage.buckets') is not null;" 2>$null
  if ($LASTEXITCODE -eq 0 -and $row.Trim() -eq 't|t') { break }
  Start-Sleep -Seconds 3
} while ((Get-Date) -lt $deadline)
if ($row.Trim() -ne 't|t') { throw "auth/storage schemas not ready: $row" }

Invoke-Sql $adminUrl @'
do $$
declare creator text;
begin
  foreach creator in array array['supabase_admin', 'postgres'] loop
    execute format('alter default privileges for role %I in schema public grant all on tables to postgres, anon, authenticated, service_role', creator);
    execute format('alter default privileges for role %I in schema public grant all on functions to postgres, anon, authenticated, service_role', creator);
    execute format('alter default privileges for role %I in schema public grant all on sequences to postgres, anon, authenticated, service_role', creator);
  end loop;
end $$;
'@

Write-Host '[dev] 6/6 migrations 0001 -> 0167 (production ledger parity)'
$env:DOTENV_CONFIG_PATH = $envFile
$env:SUPABASE_DB_URL = $adminUrl
node node_modules/tsx/dist/cli.mjs scripts/migrate-supabase.ts --from=0 --to=167 `
  --set=liorvix.c6_confirm=yes --set=liorvix.c6_drop_confirm=yes --set=liorvix.c6_drop_allow_empty=yes
if ($LASTEXITCODE -ne 0) { throw 'migrations failed' }

Invoke-Sql $adminUrl @'
do $$
declare r record;
begin
  for r in
    select c.oid from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and pg_get_userbyid(c.relowner) = 'supabase_admin'
       and (c.relkind in ('r','p','v','m','f')
            or (c.relkind = 'S' and not exists (select 1 from pg_depend d where d.objid = c.oid and d.classid = 'pg_class'::regclass and d.deptype in ('a','i'))))
  loop execute format('alter table %s owner to postgres', r.oid::regclass); end loop;
  for r in
    select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and pg_get_userbyid(p.proowner) = 'supabase_admin'
  loop execute format('alter routine %s owner to postgres', r.oid::regprocedure); end loop;
  for r in
    select t.oid from pg_type t join pg_namespace n on n.oid = t.typnamespace
     where n.nspname = 'public' and t.typtype in ('e','d') and pg_get_userbyid(t.typowner) = 'supabase_admin'
  loop execute format('alter type %s owner to postgres', r.oid::regtype); end loop;
  for r in
    select distinct t.oid as table_oid
      from pg_class s
      join pg_depend d on d.objid = s.oid and d.classid = 'pg_class'::regclass and d.deptype in ('a','i')
      join pg_class t on t.oid = d.refobjid
     where s.relkind = 'S' and pg_get_userbyid(s.relowner) = 'supabase_admin' and pg_get_userbyid(t.relowner) = 'postgres'
  loop
    execute format('alter table %s owner to supabase_admin', r.table_oid::regclass);
    execute format('alter table %s owner to postgres', r.table_oid::regclass);
  end loop;
end $$;
'@

& $psql -h 127.0.0.1 -p $port -U postgres -d postgres -X -At -F '|' -c "select 'ledger_max', max(migration_key) from public.liorvix_migration_history; select 'jobs_v3_rows', count(*) from public.jobs_v3; select 'v7', to_regprocedure('public.search_ai_match_candidates_v7(text[],text[],text[],integer)') is not null; select 'v8', to_regprocedure('public.search_ai_match_candidates_v8(text[],text[],text[],integer)') is not null;"
Write-Host "[dev] ready: db 127.0.0.1:$port, gateway http://127.0.0.1:$($envMap['GATEWAY_PORT']), mailpit http://127.0.0.1:$($envMap['MAILPIT_UI_PORT'])"
