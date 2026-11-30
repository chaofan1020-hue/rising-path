$ErrorActionPreference = 'Stop'
# RETIRED 2026-11-30 (decision: stop this job).
# Reason: $envFile below (.env.production.local) points at the cloud Supabase
# project weqvdtdjdzmqflhwobec, which was retired when production moved to the
# self-hosted database on 2026-11-23. Every run since then wrote to a dead
# database and had no effect on the live catalogue. Citadel official details are
# now handled in production by the official-details-worker cycle.
# Re-enabling requires re-targeting the env file at the self-hosted database AND
# passing -CITADEL_DAILY_REENABLE=true explicitly.
$Root = Split-Path -Parent $PSScriptRoot
if (-not $Root) { $Root = (Get-Location).Path }
Set-Location $Root

$logDir = Join-Path $Root 'output'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$log = Join-Path $logDir 'citadel-daily-sync.log'
$stamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'

if ($env:CITADEL_DAILY_REENABLE -ne 'true') {
  Add-Content -Path $log -Value "[$stamp] retired - production official-details-worker owns Citadel sync (see scripts/citadel-daily-detail-sync.ps1 header)"
  Write-Output 'Retired 2026-11-30: production official-details-worker owns the Citadel sync. Nothing to do.'
  exit 0
}

$envFile = Join-Path $Root '.env.production.local'
if (-not (Test-Path $envFile)) {
  throw "Missing production env file: $envFile"
}

$stampFile = Join-Path $logDir 'citadel-daily-sync.lastrun'
$today = Get-Date -Format 'yyyy-MM-dd'
if ($env:CITADEL_DAILY_FORCE -ne 'true' -and (Test-Path $stampFile) -and ((Get-Content $stampFile -ErrorAction SilentlyContinue | Select-Object -First 1) -eq $today)) {
  Add-Content -Path $log -Value "[$stamp] skip already ran $today"
  exit 0
}
Add-Content -Path $log -Value "[$stamp] start"

$env:ENV_FILE = $envFile
$env:DOTENV_CONFIG_PATH = $envFile
$env:CITADEL_BROWSER_DETAIL_WRITE_ENABLED = 'true'
$env:CITADEL_BROWSER_PROFILE_DIR = Join-Path $env:LOCALAPPDATA 'liorvix\citadel-chrome-profile'

$pnpmArgs = @(
  'capture:citadel-browser-details',
  '--',
  '--write',
  '--limit=12'
)
if ($env:CITADEL_BROWSER_HEADLESS -eq 'true') {
  $pnpmArgs += '--headless'
}

# The child's own stdout/stderr used to go nowhere: the task log only ever held
# "ok exit=1", so a failing run left no evidence of why. Tee it into the log.
# The day stamp is also written only after a clean exit - it used to be written
# before the exit-code check, which turned any failure into "already ran today"
# and suppressed the retry.
try {
  & corepack pnpm @pnpmArgs *>&1 | Tee-Object -FilePath $log -Append
  $code = $LASTEXITCODE
  if ($code -ne 0) {
    Add-Content -Path $log -Value ("[{0}] failed exit={1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $code)
    exit $code
  }
  Set-Content -Path $stampFile -Value $today
  Add-Content -Path $log -Value ("[{0}] ok exit=0" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'))
} catch {
  Add-Content -Path $log -Value ("[{0}] error {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $_.Exception.Message)
  throw
}
