<#
.SYNOPSIS
  一键启动本地测试环境（可写）：Docker 测试栈 + 后端 5200 + liorvix-web 前端 5300。

.DESCRIPTION
  1) 校验 .env.test.local 只指向本机测试栈（不是就拒绝启动）
  2) node scripts/test-env/test-env.mjs up —— 起栈、引导、迁移、自检（已就绪时十几秒）
  3) 后端：NODE_ENV=test pnpm dev。Next 在 test 模式下只读 .env.test.local，不会加载 .env.local
     （那里是经只读代理的生产凭据），所以两套模式互不污染
  4) 前端：liorvix-web 5300（把 /api、/admin、/_next 反代到 5200）
  Ctrl+C 退出时一并关掉前端；测试栈保留运行，数据保留（停栈：test-env.mjs stop）。

  打开（用户入口全部走新前端 5300；5200 只提供 API，不要打开它的旧页面）：
    http://127.0.0.1:5300          工作台（新前端）
    http://127.0.0.1:5300/login    登录 / 注册（新前端自建）
    http://127.0.0.1:5300/admin    管理后台（同域反代到后端）
    http://127.0.0.1:8025          收件箱：邮箱验证码 / 确认邮件都在这里

.EXAMPLE
  pwsh -File scripts/dev-test.ps1
  pwsh -File scripts/dev-test.ps1 -NoUp      # 测试栈已在跑，跳过引导与自检
  pwsh -File scripts/dev-test.ps1 -NoWeb     # 只起后端
#>
param(
  [int]$Port = 5200,
  [switch]$NoUp,
  [switch]$NoWeb
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$root = Split-Path -Parent $PSScriptRoot
$envFile = Join-Path $root '.env.test.local'
$webDir = Join-Path $root 'liorvix-web'
$loopbackHosts = '127.0.0.1', 'localhost', '::1', '[::1]'

function Read-DotEnv([string]$Path) {
  $map = @{}
  foreach ($line in Get-Content -LiteralPath $Path -Encoding UTF8) {
    if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$') {
      $map[$matches[1]] = $matches[2].Trim().Trim('"').Trim("'")
    }
  }
  return $map
}

# 测试模式只允许连本机测试栈。任何指向别处的地址都直接拒绝，不给「碰巧连上生产」的机会。
function Assert-TestEnv([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) {
    throw "找不到 .env.test.local。先生成配置：node scripts/test-env/test-env.mjs setup"
  }
  $map = Read-DotEnv $Path
  $required = 'SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_DB_URL',
    'AUTH_SITE_URL', 'ADMIN_SESSION_SECRET', 'ADMIN_BOOTSTRAP_PASSWORD'
  $missing = @($required | Where-Object { -not $map[$_] })
  if ($missing.Count -gt 0) {
    throw ".env.test.local 缺少：$($missing -join '、')。重新生成：node scripts/test-env/test-env.mjs setup --force"
  }
  foreach ($name in 'SUPABASE_URL', 'SUPABASE_DB_URL') {
    $uri = $null
    try { $uri = [Uri]$map[$name] } catch { $uri = $null }
    if (-not $uri -or -not $uri.Host) {
      throw "$name 不是合法地址，已拒绝启动。"
    }
    if ($loopbackHosts -notcontains $uri.Host) {
      throw "$name 指向 $($uri.Host)，不是本机地址。测试模式只连接本机 Docker 测试栈。"
    }
    if ($uri.Port -eq 5439) {
      throw "$name 指向 5439（只读生产代理）。测试栈的网关默认在 5440，请检查配置。"
    }
  }
  foreach ($name in 'UPSTREAM_SUPABASE_URL', 'PROXY_PORT') {
    if ($map[$name]) { throw ".env.test.local 不应包含 $name（它是只读生产代理专用变量）。" }
  }
}

function Resolve-Pnpm {
  # 注意：PowerShell 里 { ... } 是 scriptblock，不是哈希表；这里必须用 @{ }
  if (Get-Command pnpm -ErrorAction SilentlyContinue) { return @{ shim = 'pnpm' } }
  if (Get-Command corepack -ErrorAction SilentlyContinue) { return @{ shim = 'corepack' } }
  throw '找不到 pnpm 或 corepack。请先安装 pnpm：npm i -g pnpm，或启用 corepack。'
}

$pnpm = Resolve-Pnpm
function Invoke-Pnpm {
  if ($pnpm.shim -eq 'corepack') { & corepack pnpm @args } else { & pnpm @args }
}

Assert-TestEnv $envFile
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw '找不到 node。' }

if (-not $NoUp) {
  Write-Host '[dev-test] 确保测试栈就绪（首次会拉镜像并跑完全部迁移）…' -ForegroundColor Cyan
  & node scripts/test-env/test-env.mjs up
  if ($LASTEXITCODE -ne 0) { throw '测试栈自检未通过，已停止启动。看上面的 FAIL 项。' }

  # 岗位板读的是测试库；全新库 / reset 之后一条岗位都没有，页面看着像坏了。
  # 只在这个本地开发脚本里兜底：库里没岗位就写一批本地种子（已有的不动）。
  & node scripts/test-env/test-env.mjs seed --if-empty
  if ($LASTEXITCODE -ne 0) {
    Write-Host '[dev-test] 岗位种子写入失败。不影响启动，可稍后手动运行 pnpm test:env seed。' -ForegroundColor Yellow
  }
}

$web = $null
try {
  if (-not $NoWeb) {
    if (-not (Test-Path -LiteralPath (Join-Path $webDir 'server.mjs'))) {
      throw "找不到 liorvix-web/server.mjs（新前端是独立仓库，应位于 $webDir）。可加 -NoWeb 只起后端。"
    }
    $web = Start-Process -FilePath 'node' -ArgumentList @('server.mjs') -WorkingDirectory $webDir -NoNewWindow -PassThru -Environment @{
      PORT = '5300'
      HOST = '127.0.0.1'
      API_ORIGIN = "http://127.0.0.1:$Port"
    }
    Write-Host "[dev-test] 前端已启动：http://127.0.0.1:5300 (pid $($web.Id))" -ForegroundColor DarkGray
  }

  Write-Host ''
  Write-Host "[dev-test] 新前端 http://127.0.0.1:5300  ·  登录 http://127.0.0.1:5300/login  ·  后台 http://127.0.0.1:5300/admin" -ForegroundColor Green
  Write-Host "[dev-test] 收件箱 http://127.0.0.1:8025  ·  API :$Port（仅由 5300 反代，不用直接打开）" -ForegroundColor Green
  Write-Host '[dev-test] 这是可写的测试库，随便注册、上传、保存。Ctrl+C 退出。' -ForegroundColor Green
  Write-Host ''

  # Next 在 NODE_ENV=test 下只加载 .env.test.local；PORT 必须在真实环境变量里（server.ts 读得比 env 文件早）
  $env:PORT = "$Port"
  $env:NODE_ENV = 'test'
  $env:DOTENV_CONFIG_PATH = '.env.test.local'
  Invoke-Pnpm dev
} finally {
  if ($web -and -not $web.HasExited) {
    Write-Host '[dev-test] 关闭前端…' -ForegroundColor DarkGray
    Stop-Process -Id $web.Id -Force -ErrorAction SilentlyContinue
  }
}
