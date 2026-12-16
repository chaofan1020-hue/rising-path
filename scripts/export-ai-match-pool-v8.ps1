<#
  .SYNOPSIS
  Read-only export of the `search_ai_match_candidates_v8` candidate pool for the
  AI-match eval fixtures (task R-1c-prep).

  .DESCRIPTION
  The eval snapshot needs the official RPC's row order, quota and
  `lexical_score`, and the RPC is `SECURITY DEFINER` (PostgREST returns 42501),
  so psql is the only faithful path. This script:

    1. asks `scripts/build-ai-match-eval-fixtures.ts --emit-pool-sql` for the
       canonical per-profile RPC calls (terms / scopes / directions / limit are
       derived from `profiles.json`, so they cannot drift from the eval);
    2. rewrites `row_to_json(t)` into the same row with `description` truncated
       to 2500 chars server-side. The fixtures truncate at 2500 anyway, so no
       value that survives normalization changes — the transfer is just ~4x
       smaller;
    3. uploads the SQL + a small bash runner, executes
       `ssh -> sudo docker exec liorvix-supabase-db psql` (SELECT only, no DDL,
       no DML), gzips the TSV on the server and pulls it back;
    4. validates every line locally (`profileId<TAB>{json}` with parseable JSON)
       and prints per-profile row counts.

  The TSV is exactly what
  `pnpm tsx scripts/build-ai-match-eval-fixtures.ts --pool-export=<tsv>
   --rpc-name=search_ai_match_candidates_v8` consumes.

  .EXAMPLE
  pwsh -File scripts/export-ai-match-pool-v8.ps1 -Limit 240
  pwsh -File scripts/export-ai-match-pool-v8.ps1 -Limit 1200 -MeasureTiming
  # R-1c-window: 6000-tier light pool, bodies truncated to 1200 chars server-side.
  # Emits the inline equivalent of search_ai_match_candidates_v8_light so it runs
  # read-only against production even before 0194 is deployed there.
  pwsh -File scripts/export-ai-match-pool-v8.ps1 -Limit 6000 -LightPool -MeasureTiming
#>
[CmdletBinding()]
param(
  # p_limit passed to the RPC (v8: 1200 before 0194, 6000 after; light: 6000).
  [ValidateRange(1, 6000)]
  [int]$Limit = 240,
  # Local TSV path. Default: tmp/ai-match-pool/pool-v8-<Limit>.tsv
  [string]$OutFile = '',
  [string]$RpcName = 'search_ai_match_candidates_v8',
  # R-1c-window: emit the inline 6000 light pool (the light function's branches
  # with literal arguments + description/requirements left/truncated to
  # -BodyLimit server-side). Skips the --emit-pool-sql / truncation rewrite.
  [switch]$LightPool,
  # Server-side truncation of description + requirements in -LightPool mode.
  [int]$BodyLimit = 1200,
  [string]$RemoteDir = '/tmp/ai-match-pool',
  # Also time each profile's RPC call on the server ->
  # tmp/ai-match-pool/pool-v8-<Limit>.timing.txt
  [switch]$MeasureTiming,
  # Keep the remote SQL / runner / gz instead of deleting them after a pull.
  [switch]$KeepRemote
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$workspace = (Get-Location).Path
$poolDir = Join-Path $workspace 'tmp/ai-match-pool'
New-Item -ItemType Directory -Force -Path $poolDir | Out-Null

if ($Limit -lt 1 -or $Limit -gt 6000) { throw "-Limit 必须在 1..6000（0194 上限 6000），收到 $Limit" }
if ($LightPool -and $BodyLimit -lt 1) { throw "-BodyLimit 必须 >= 1，收到 $BodyLimit" }
$tag = if ($LightPool) { "v8-light-$Limit" } else { "v8-$Limit" }
if (-not $OutFile) { $OutFile = "tmp/ai-match-pool/pool-$tag.tsv" }

$sqlLocal = Join-Path $poolDir "pool-$tag.emit.sql"
$sqlUpload = Join-Path $poolDir "pool-$tag.remote.sql"
$runnerLocal = Join-Path $poolDir "pool-$tag.runner.sh"
$gzLocal = Join-Path $poolDir "pool-$tag.tsv.gz"
$timingLocal = Join-Path $poolDir "pool-$tag.timing.txt"
$remoteSql = "pool-$tag.sql"
$remoteGz = "pool-$tag.tsv.gz"
$remoteRunner = "pool-$tag.runner.sh"
$remoteTimingSql = "pool-$tag.timing.sql"
$remoteTimingOut = "pool-$tag.timing.txt"
$remoteTimingRunner = "pool-$tag.timing.sh"

# ---- 1. canonical RPC calls, straight from the eval fixture -------------------
if ($LightPool) {
  Write-Host "[pool] 1/5 emit inline light-pool SQL (p_limit=$Limit body_limit=$BodyLimit)"
  & pnpm tsx scripts/build-ai-match-eval-fixtures.ts "--emit-light-pool-sql=$sqlLocal" "--retrieval-limit=$Limit" "--body-limit=$BodyLimit"
} else {
  Write-Host "[pool] 1/5 emit RPC calls (rpc=$RpcName p_limit=$Limit)"
  & pnpm tsx scripts/build-ai-match-eval-fixtures.ts "--emit-pool-sql=$sqlLocal" "--rpc-name=$RpcName" "--retrieval-limit=$Limit"
}
if ($LASTEXITCODE -ne 0) { throw "emit SQL failed ($LASTEXITCODE)" }

# ---- 2. server-side description truncation -----------------------------------
$emitted = Get-Content -LiteralPath $sqlLocal -Raw -Encoding utf8
if ($LightPool) {
  # Truncation to -BodyLimit is already in the emitted SQL (server-side left()).
  $remoteSqlText = "-- light pool export (scripts/export-ai-match-pool-v8.ps1 -LightPool): description/requirements truncated to $BodyLimit by the emitted SQL`n$emitted"
} else {
  $needle = 'row_to_json(t)::text'
  if (-not $emitted.Contains($needle)) {
    throw "emit SQL 里找不到 $needle —— 构建脚本的导出语句变了，请同步改本脚本，不要绕过截断"
  }
  $truncated = '(to_jsonb(t) || jsonb_build_object(''description'', case when t.description is null then null else left(t.description, 2500) end))::text'
  $remoteSqlText = $emitted.Replace($needle, $truncated)
  $remoteSqlText = "-- rewritten by scripts/export-ai-match-pool-v8.ps1 (description truncated to 2500)`n$remoteSqlText"
}
[System.IO.File]::WriteAllText($sqlUpload, ($remoteSqlText -replace "`r`n", "`n"), $Utf8NoBom)

# ---- 3. credentials (.deploy.env: PROD_HOST / PROD_SSH_KEY, never printed) ---
$deployEnv = Join-Path $workspace '.deploy.env'
if (-not (Test-Path -LiteralPath $deployEnv)) { throw "missing $deployEnv (PROD_HOST / PROD_SSH_KEY)" }
$config = @{}
Get-Content -LiteralPath $deployEnv | Where-Object { $_ -match '^[A-Z0-9_]+=' } | ForEach-Object {
  $k, $v = $_ -split '=', 2
  $config[$k] = $v.Trim()
}
$prodHost = $config['PROD_HOST']
$prodKey = $config['PROD_SSH_KEY']
if (-not $prodHost -or -not $prodKey) { throw '.deploy.env 缺少 PROD_HOST 或 PROD_SSH_KEY' }
if (-not (Test-Path -LiteralPath $prodKey)) { throw "SSH key not found: $prodKey" }
$sshArgs = @('-i', $prodKey, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', '-o', 'StrictHostKeyChecking=accept-new')

# Literal here-string: every $ / quote is bash's, not PowerShell's.
$runner = @'
set -euo pipefail
cd __REMOTE_DIR__
# statement_timeout via PGOPTIONS: `set statement_timeout` would print a SET tag
# into the TSV. The 1200-row SDE branch reads 1200 TOASTed descriptions (~360ms),
# so 300s is generous without ever masking a hang.
PSQL=(sudo -n docker exec -i -e PGOPTIONS=-c\ statement_timeout=300s liorvix-supabase-db psql -U postgres -d postgres -X -At -f -)
gzip -9 -c <( "${PSQL[@]}" < __SQL__ ) > __GZ__
ls -l __GZ__
echo "rows=$(gzip -dc __GZ__ | wc -l)"
'@
$runnerText = $runner.Replace('__REMOTE_DIR__', $RemoteDir).Replace('__SQL__', $remoteSql).Replace('__GZ__', $remoteGz)
[System.IO.File]::WriteAllText($runnerLocal, ($runnerText -replace "`r`n", "`n"), $Utf8NoBom)

Write-Host "[pool] 2/5 upload SQL + runner to ${prodHost}:$RemoteDir"
& ssh @sshArgs $prodHost "mkdir -p $RemoteDir"
if ($LASTEXITCODE -ne 0) { throw 'ssh mkdir failed' }
& scp -C -i $prodKey -o BatchMode=yes -o ConnectTimeout=20 $sqlUpload "${prodHost}:$RemoteDir/$remoteSql"
if ($LASTEXITCODE -ne 0) { throw 'scp SQL upload failed' }
& scp -C -i $prodKey -o BatchMode=yes -o ConnectTimeout=20 $runnerLocal "${prodHost}:$RemoteDir/$remoteRunner"
if ($LASTEXITCODE -ne 0) { throw 'scp runner upload failed' }

Write-Host '[pool] 3/5 run the RPC export on the server (read-only SELECT)'
$sw = [System.Diagnostics.Stopwatch]::StartNew()
& ssh @sshArgs $prodHost "bash $RemoteDir/$remoteRunner"
if ($LASTEXITCODE -ne 0) { throw 'remote export failed' }
Write-Host ("[pool] server export took {0:n1}s" -f $sw.Elapsed.TotalSeconds)

# ---- 4. pull the gzip --------------------------------------------------------
Write-Host '[pool] 4/5 pull the gzipped TSV (retries: this link stalls mid-stream)'
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $OutFile) | Out-Null
$maxPullAttempts = 6
$pulled = $false
$expectedLines = $null
for ($attempt = 1; $attempt -le $maxPullAttempts -and -not $pulled; $attempt++) {
  if ($attempt -gt 1) { Write-Host "  retry $attempt/$maxPullAttempts"; Start-Sleep -Seconds ([Math]::Min(30, 5 * $attempt)) }
  if (Test-Path -LiteralPath $gzLocal) { Remove-Item -LiteralPath $gzLocal -Force -ErrorAction SilentlyContinue }
  & scp -C -i $prodKey -o BatchMode=yes -o ConnectTimeout=20 `
    -o ServerAliveInterval=15 -o ServerAliveCountMax=3 `
    "${prodHost}:$RemoteDir/$remoteGz" $gzLocal
  if ($LASTEXITCODE -ne 0) { continue }
  if (-not (Test-Path -LiteralPath $gzLocal)) { continue }
  if ((Get-Item -LiteralPath $gzLocal).Length -le 0) { continue }
  # A stalled transfer can leave a short file that still exists: verify the gzip
  # stream end-to-end (CRC + length) before accepting it as complete.
  try {
    $probeIn = [System.IO.File]::OpenRead($gzLocal)
    try {
      $probeGzip = [System.IO.Compression.GZipStream]::new($probeIn, [System.IO.Compression.CompressionMode]::Decompress)
      try {
        $probeBuf = New-Object byte[] 1048576
        while ($probeGzip.Read($probeBuf, 0, $probeBuf.Length) -gt 0) { }
      } finally { $probeGzip.Dispose() }
    } finally { $probeIn.Dispose() }
    $pulled = $true
  } catch {
    Write-Host "  gzip verification failed ($($_.Exception.Message)) — pulling again"
    $pulled = $false
  }
}
if (-not $pulled) { throw "scp download failed or stayed corrupt after $maxPullAttempts attempts" }

# Windows has no gzip in PATH; use the BCL stream.
$in = [System.IO.File]::OpenRead($gzLocal)
try {
  $gzip = [System.IO.Compression.GZipStream]::new($in, [System.IO.Compression.CompressionMode]::Decompress)
  try {
    $out = [System.IO.File]::Create($OutFile)
    try { $gzip.CopyTo($out) } finally { $out.Dispose() }
  } finally { $gzip.Dispose() }
} finally { $in.Dispose() }

Write-Host "[pool] 5/5 validate $OutFile"
$counts = New-Object 'System.Collections.Specialized.OrderedDictionary'
$bad = 0
$lines = 0
foreach ($line in [System.IO.File]::ReadLines((Resolve-Path -LiteralPath $OutFile))) {
  if (-not $line.Trim()) { continue }
  $tab = $line.IndexOf("`t")
  if ($tab -le 0) { $bad++; continue }
  $profileId = $line.Substring(0, $tab)
  $json = $line.Substring($tab + 1).Trim()
  if (-not ($json.StartsWith('{') -and $json.EndsWith('}'))) { $bad++; continue }
  try { $doc = [System.Text.Json.JsonDocument]::Parse($json); $doc.Dispose() } catch { $bad++; continue }
  if ($counts.Contains($profileId)) { $counts[$profileId] = [int]$counts[$profileId] + 1 } else { $counts[$profileId] = 1 }
  $lines++
}
if ($bad -gt 0) { throw "$OutFile 有 $bad 行不符合 profileId<TAB>{json}（有效行 $lines）" }
foreach ($entry in $counts.GetEnumerator()) { Write-Host "[pool]   $($entry.Key) = $($entry.Value) rows" }
$sizeMb = [Math]::Round((Get-Item -LiteralPath $OutFile).Length / 1MB, 2)
Write-Host "[pool] wrote $OutFile ($lines lines, $sizeMb MB, rpc=$RpcName p_limit=$Limit)"

# ---- optional: per-profile RPC timing (not part of the TSV) ------------------
if ($MeasureTiming) {
  Write-Host '[pool] timing pass (one RPC call per profile, psql \timing)'
  $timingHeader = '\timing on'
  $evaluator = [System.Text.RegularExpressions.MatchEvaluator] {
    param($m)
    "\echo PROFILE:$($m.Groups[1].Value)`nselect '$($m.Groups[1].Value)' as profile, count(*) as rows"
  }
  # NOTE: PowerShell does not treat `\` as an escape character, so the pattern
  # needs `\\t` (regex: literal backslash + t) to match psql's `E'\t'`.
  $timingBody = [regex]::Replace(
    $emitted,
    "(?m)^select '([^']+)' \|\| E'\\t' \|\| row_to_json\(t\)::text",
    $evaluator
  )
  if ($timingBody -notmatch 'count\(\*\) as rows') {
    throw '未能生成计时 SQL（导出语句格式变了），请检查本脚本的计时改写'
  }
  $timingText = "$timingHeader`n$timingBody"
  $timingUpload = Join-Path $poolDir "pool-v8-$Limit.timing.sql"
  [System.IO.File]::WriteAllText($timingUpload, ($timingText -replace "`r`n", "`n"), $Utf8NoBom)
  # Same reason as the export runner: a nested `bash -c '...'` through
  # ssh + sudo + docker loses the inner quoting, so ship a script instead.
  $timingRunner = @'
set -euo pipefail
cd __REMOTE_DIR__
PSQL=(sudo -n docker exec -i -e PGOPTIONS=-c\ statement_timeout=300s liorvix-supabase-db psql -U postgres -d postgres -X -At -f -)
"${PSQL[@]}" < __TIMING_SQL__ > __TIMING_OUT__ 2>&1
cat __TIMING_OUT__
'@
  $timingRunnerText = $timingRunner.Replace('__REMOTE_DIR__', $RemoteDir).Replace('__TIMING_SQL__', $remoteTimingSql).Replace('__TIMING_OUT__', $remoteTimingOut)
  $timingRunnerLocal = Join-Path $poolDir "pool-v8-$Limit.timing.sh"
  [System.IO.File]::WriteAllText($timingRunnerLocal, ($timingRunnerText -replace "`r`n", "`n"), $Utf8NoBom)
  & scp -C -i $prodKey -o BatchMode=yes $timingUpload "${prodHost}:$RemoteDir/$remoteTimingSql"
  if ($LASTEXITCODE -ne 0) { throw 'scp timing SQL failed' }
  & scp -C -i $prodKey -o BatchMode=yes $timingRunnerLocal "${prodHost}:$RemoteDir/$remoteTimingRunner"
  if ($LASTEXITCODE -ne 0) { throw 'scp timing runner failed' }
  & ssh @sshArgs $prodHost "bash $RemoteDir/$remoteTimingRunner" | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'remote timing run failed' }
  & scp -C -i $prodKey -o BatchMode=yes "${prodHost}:$RemoteDir/$remoteTimingOut" $timingLocal
  if ($LASTEXITCODE -ne 0) { throw 'scp timing pull failed' }
  Get-Content -LiteralPath $timingLocal | Where-Object { $_ -match '^(PROFILE:|\d+\||Time:)' } | ForEach-Object { Write-Host "[pool]   $_" }
  Write-Host "[pool] wrote $timingLocal"
}

if (-not $KeepRemote) {
  & ssh @sshArgs $prodHost "cd $RemoteDir && rm -f $remoteSql $remoteGz $remoteRunner $remoteTimingSql $remoteTimingRunner $remoteTimingOut"
}
Write-Host '[pool] NOTE: production writes: none (SELECT only)'
