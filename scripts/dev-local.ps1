<#
.SYNOPSIS
  一键在本地跑起来：只读 Supabase 代理 + Next dev server。

.DESCRIPTION
  1) 启动 scripts/dev-supabase-proxy.mjs（127.0.0.1:5439，只放行读操作）
  2) 用 .env.local 启动 next dev / 自定义 server（默认 http://localhost:5200）
  3) 退出时自动关掉代理

  打开浏览器请用 http://localhost:5200 （不要用 127.0.0.1 以外的主机名以外的写法：
  Next 16 会把非 allowedDevOrigins 的 dev 资源当跨域拦掉，页面会白屏）。

.EXAMPLE
  pwsh -File scripts/dev-local.ps1
  pwsh -File scripts/dev-local.ps1 -Port 5210
#>
param(
  [int]$Port = 5200,
  [switch]$NoProxy
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$root = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path (Join-Path $root 'package.json'))) {
  throw "找不到项目根目录（应从仓库内运行）：$root"
}
Set-Location $root

$env:PORT = "$Port"
$env:JOBS_AUTO_WORKER = 'false'
$env:APPLICATION_PROFILE_AUTO_WORKER = 'false'

$proxy = $null

function Test-PortOpen([int]$p) {
  try {
    $client = New-Object System.Net.Sockets.TcpClient
    $iar = $client.BeginConnect('127.0.0.1', $p, $null, $null)
    $ok = $iar.AsyncWaitHandle.WaitOne(300)
    if ($ok -and $client.Connected) { $client.Close(); return $true }
    $client.Close()
    return $false
  } catch { return $false }
}

try {
  if (-not $NoProxy) {
    if (Test-PortOpen 5439) {
      Write-Host '[dev-local] 5439 已有代理在跑，复用。' -ForegroundColor DarkGray
    } else {
      Write-Host '[dev-local] 启动只读 Supabase 代理（5439）…' -ForegroundColor Cyan
      $proxy = Start-Process -FilePath 'node' -ArgumentList @('scripts/dev-supabase-proxy.mjs') -WorkingDirectory $root -PassThru
      for ($i = 0; $i -lt 60; $i++) {
        if (Test-PortOpen 5439) { break }
        Start-Sleep -Milliseconds 250
      }
      if (-not (Test-PortOpen 5439)) { throw '只读代理没能在 15 秒内起来（看 node 输出）' }
    }
  }

  Write-Host ''
  Write-Host "[dev-local] 打开 http://localhost:$Port 开始测试（本地写操作被代理拦截，属正常现象）" -ForegroundColor Green
  Write-Host ''
  & pnpm dev
} finally {
  if ($proxy) {
    Write-Host '[dev-local] 关闭只读代理…' -ForegroundColor DarkGray
    Stop-Process -Id $proxy.Id -Force -ErrorAction SilentlyContinue
  }
}