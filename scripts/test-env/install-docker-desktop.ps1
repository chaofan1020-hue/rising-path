<#
.SYNOPSIS
  新机器一次性准备：WSL2（不装发行版）+ Docker Desktop（WSL2 后端）。

.DESCRIPTION
  给可写测试环境（deploy/supabase-test）用。需要管理员权限，未提权时会自动弹 UAC。
  启用 WSL2 系统功能后必须重启一次才生效。

  WSL 本体按下面的顺序尝试，装上即停：
    1) wsl --install --no-distribution   启用系统功能；下载得通的话顺带装上应用包
    2) -WslMsiPath 指定的离线 MSI        已手动下载好的 wsl.<版本>.0.x64.msi
    3) 从 GitHub Releases 下载最新 MSI   国内直连 GitHub 不通，需要 -Proxy，例如 http://127.0.0.1:7897
  MSI 一律校验 Authenticode 签名，不是 Microsoft 签发的就中止。

  日志：tmp/test-env/install-docker.log
  结果：tmp/test-env/install-result.json（供非管理员终端读取）

.EXAMPLE
  pwsh -File scripts/test-env/install-docker-desktop.ps1 -InstallerPath "<Docker Desktop Installer.exe>" -Proxy http://127.0.0.1:7897
  pwsh -File scripts/test-env/install-docker-desktop.ps1 -SkipDocker -WslMsiPath "<wsl.x.y.z.0.x64.msi>"
#>
param(
  [string]$InstallerPath = '',
  [string]$ExpectedSha256 = '',
  # WSL 发行版磁盘（镜像与数据卷都在这里，会持续变大）。默认放到非系统盘。
  [string]$DataRoot = 'D:\Docker\wsl',
  # 下载 WSL MSI 时走的 HTTP 代理
  [string]$Proxy = '',
  # 已下载好的 WSL MSI（wsl.<版本>.0.x64.msi），给了就不再下载
  [string]$WslMsiPath = '',
  [switch]$SkipDocker,
  [switch]$SkipWsl
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$logDir = Join-Path $root 'tmp/test-env'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$resultPath = Join-Path $logDir 'install-result.json'
$logPath = Join-Path $logDir 'install-docker.log'

# 提权后的子进程工作目录是 System32，先把相对路径换成绝对路径再透传
foreach ($name in 'InstallerPath', 'WslMsiPath') {
  $value = Get-Variable -Name $name -ValueOnly
  if ($value -and -not [System.IO.Path]::IsPathRooted($value)) {
    Set-Variable -Name $name -Value (Join-Path (Get-Location).Path $value)
  }
}

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
  # 自我提权：参数原样透传，等待子进程结束后把它的退出码带回
  $arguments = @(
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"",
    '-DataRoot', "`"$DataRoot`""
  )
  if ($InstallerPath) { $arguments += @('-InstallerPath', "`"$InstallerPath`"") }
  if ($ExpectedSha256) { $arguments += @('-ExpectedSha256', $ExpectedSha256) }
  if ($Proxy) { $arguments += @('-Proxy', $Proxy) }
  if ($WslMsiPath) { $arguments += @('-WslMsiPath', "`"$WslMsiPath`"") }
  if ($SkipDocker) { $arguments += '-SkipDocker' }
  if ($SkipWsl) { $arguments += '-SkipWsl' }
  $process = Start-Process -FilePath (Get-Process -Id $PID).Path -Verb RunAs -ArgumentList $arguments -Wait -PassThru
  exit $process.ExitCode
}

function Test-WslInstalled {
  $appx = Get-AppxPackage -Name 'MicrosoftCorporationII.WindowsSubsystemForLinux' -ErrorAction SilentlyContinue
  if ($appx) { return $true }
  $uninstallKeys = @(
    'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
  )
  $msi = Get-ItemProperty $uninstallKeys -ErrorAction SilentlyContinue |
    Where-Object { $_.DisplayName -match 'Subsystem for Linux' }
  return [bool]$msi
}

function Install-WslMsi([string]$Msi) {
  $signature = Get-AuthenticodeSignature -LiteralPath $Msi
  if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'Microsoft') {
    throw "WSL MSI 的签名校验未通过（Status=$($signature.Status)，签名者=$($signature.SignerCertificate.Subject)），已中止。"
  }
  Write-Host "[install] WSL MSI 签名校验通过：$($signature.SignerCertificate.Subject)"
  $process = Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', "`"$Msi`"", '/qn', '/norestart') -Wait -PassThru
  Write-Host "[install] msiexec 退出码：$($process.ExitCode)（0 = 成功，3010 = 成功但需要重启）"
  if ($process.ExitCode -ne 0 -and $process.ExitCode -ne 3010) { throw "WSL MSI 安装失败，退出码 $($process.ExitCode)" }
}

function Get-LatestWslMsi([string]$DownloadProxy, [string]$Destination) {
  $curlProxy = @()
  if ($DownloadProxy) { $curlProxy = @('-x', $DownloadProxy) }
  # releases/latest 会跳转到带版本号的页面；不走 GitHub API（有匿名限流）
  $finalUrl = & curl.exe -sSL -o NUL -w '%{url_effective}' @curlProxy 'https://github.com/microsoft/WSL/releases/latest'
  if ($LASTEXITCODE -ne 0 -or $finalUrl -notmatch '/tag/(\d+\.\d+\.\d+)$') {
    throw "解析 WSL 最新版本失败（$finalUrl）。请检查 -Proxy，或手动下载 MSI 后用 -WslMsiPath 指定。"
  }
  $tag = $Matches[1]
  $msiUrl = "https://github.com/microsoft/WSL/releases/download/$tag/wsl.$tag.0.x64.msi"
  Write-Host "[install] 下载 WSL $tag 的 MSI：$msiUrl"
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Destination) | Out-Null
  & curl.exe -fSL --retry 3 -o $Destination @curlProxy $msiUrl
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $Destination)) {
    throw "下载 WSL MSI 失败。请检查 -Proxy，或手动下载后用 -WslMsiPath 指定。"
  }
  return $Destination
}

Start-Transcript -Path $logPath -Force | Out-Null
$exitCode = 1
try {
  $result = [ordered]@{ ok = $true; rebootRequired = $false }
  $result.dataRoot = $DataRoot

  if (-not $SkipWsl) {
    if (Test-WslInstalled) {
      Write-Host '[install] WSL 本体已安装，跳过。'
      $result.wslPackageInstalled = $true
    } else {
      Write-Host '[install] 启用 WSL2 系统功能（不安装发行版）…'
      # wsl.exe 输出 UTF-16；原生命令的 stderr 在 Stop 模式下会被当成终止错误，这里临时放宽
      $previousEncoding = [Console]::OutputEncoding
      [Console]::OutputEncoding = [System.Text.Encoding]::Unicode
      $ErrorActionPreference = 'Continue'
      $wslOutput = (& wsl.exe --install --no-distribution 2>&1 | Out-String)
      $wslExit = $LASTEXITCODE
      $ErrorActionPreference = 'Stop'
      [Console]::OutputEncoding = $previousEncoding
      Write-Host ($wslOutput -replace "`0", '')
      Write-Host "[install] wsl --install 退出码：$wslExit"

      if (Test-WslInstalled) {
        Write-Host '[install] WSL 本体已由 wsl --install 装好。'
        $result.wslPackageInstalled = $true
      } else {
        # 只启用了系统功能、应用包没装上（常见于下载源不通）：改走离线 MSI
        $msi = $WslMsiPath
        if (-not $msi) {
          if (-not $Proxy) {
            throw 'wsl --install 没有装上 WSL 本体（多为下载源不通）。请加 -Proxy http://127.0.0.1:端口 重试，或手动下载 MSI 后用 -WslMsiPath 指定。'
          }
          $msi = Get-LatestWslMsi -DownloadProxy $Proxy -Destination (Join-Path $logDir 'wsl-msi/wsl.x64.msi')
        }
        Install-WslMsi $msi
        if (-not (Test-WslInstalled)) {
          throw 'WSL MSI 安装后仍未检测到 WSL 本体。若系统功能刚启用，请先重启电脑再运行一次本脚本（加 -SkipDocker）。'
        }
        $result.wslPackageInstalled = $true
      }
      $result.rebootRequired = $true
    }
  }

  if (-not $SkipDocker) {
    if (-not $InstallerPath) { throw '安装 Docker Desktop 需要 -InstallerPath（只处理 WSL 请加 -SkipDocker）。' }
    $installer = (Resolve-Path -LiteralPath $InstallerPath).Path
    Write-Host "[install] Docker Desktop 安装包：$installer"
    if ($ExpectedSha256) {
      $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $installer).Hash.ToLower()
      if ($actual -ne $ExpectedSha256.ToLower()) {
        throw "安装包 SHA256 不匹配（期望 $($ExpectedSha256.ToLower())，实际 $actual），已中止。"
      }
      Write-Host '[install] 安装包 SHA256 校验通过。'
    }
    if (Test-Path 'C:\Program Files\Docker\Docker\Docker Desktop.exe') {
      Write-Host '[install] Docker Desktop 已安装，跳过。'
    } else {
      New-Item -ItemType Directory -Force -Path $DataRoot | Out-Null
      $installArguments = @(
        'install', '--quiet', '--accept-license', '--backend=wsl-2',
        "--wsl-default-data-root=$DataRoot"
      )
      Write-Host "[install] 静默安装 Docker Desktop：$($installArguments -join ' ')"
      $setup = Start-Process -FilePath $installer -ArgumentList $installArguments -Wait -PassThru
      Write-Host "[install] Docker Desktop 安装器退出码：$($setup.ExitCode)（0 = 成功，3010 = 成功但需要重启）"
      $result.dockerInstallerExitCode = $setup.ExitCode
      if ($setup.ExitCode -ne 0 -and $setup.ExitCode -ne 3010) { throw "Docker Desktop 安装失败，退出码 $($setup.ExitCode)" }
      $result.rebootRequired = $true
    }
    $result.dockerDesktopExeExists = Test-Path 'C:\Program Files\Docker\Docker\Docker Desktop.exe'
  }

  $result.finishedAt = (Get-Date).ToString('o')
  $result | ConvertTo-Json | Set-Content -Path $resultPath -Encoding UTF8
  $exitCode = 0
  if ($result.rebootRequired) {
    Write-Host '[install] 完成。请重启电脑，重启后打开 Docker Desktop。'
  } else {
    Write-Host '[install] 完成。'
  }
} catch {
  [ordered]@{
    ok = $false
    error = $_.Exception.Message
    finishedAt = (Get-Date).ToString('o')
  } | ConvertTo-Json | Set-Content -Path $resultPath -Encoding UTF8
  Write-Host "[install] 失败：$($_.Exception.Message)"
  $exitCode = 1
} finally {
  Stop-Transcript | Out-Null
}
exit $exitCode
