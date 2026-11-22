<#
.SYNOPSIS
    启动 Docker Desktop 并拉起项目基础设施。

.DESCRIPTION
    Docker Desktop 是 GUI 程序，必须由用户手动启动（或本脚本尝试启动）。
    本脚本做三件事：
      1. 启动 Docker Desktop（如果没在跑）
      2. 等待 daemon 就绪（最多 120 秒）
      3. 拉起 postgres / redis / minio 并验证

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File scripts\start-docker.ps1
#>

$ErrorActionPreference = 'Continue'

$docker = "$env:ProgramFiles\Docker\Docker\resources\bin\docker.exe"
if (-not (Test-Path $docker)) {
  $docker = "docker"
}

Write-Host "`n=== 1/3 启动 Docker Desktop ===" -ForegroundColor Cyan

$running = Get-Process -Name "Docker Desktop" -ErrorAction SilentlyContinue
if ($running) {
  Write-Host "  [OK] Docker Desktop 已在运行" -ForegroundColor Green
} else {
  $exe = "$env:ProgramFiles\Docker\Docker\Docker Desktop.exe"
  if (Test-Path $exe) {
    Write-Host "  正在启动 Docker Desktop..."
    Start-Process -FilePath $exe
  } else {
    Write-Host "  [FAIL] 找不到 Docker Desktop.exe，请手动启动" -ForegroundColor Red
    exit 1
  }
}

Write-Host "`n=== 2/3 等待 daemon 就绪 ===" -ForegroundColor Cyan
$ready = $false
for ($i = 1; $i -le 60; $i++) {
  Start-Sleep -Seconds 2
  $null = & $docker version --format '{{.Server.Version}}' 2>&1
  if ($LASTEXITCODE -eq 0) {
    $ready = $true
    $v = & $docker version --format '{{.Server.Version}}'
    Write-Host "  [OK] daemon 就绪 (v$v)" -ForegroundColor Green
    break
  }
  if ($i % 10 -eq 0) {
    Write-Host "  等待中... ($($i * 2)s)" -ForegroundColor Gray
  }
}

if (-not $ready) {
  Write-Host "  [FAIL] daemon 120 秒内未就绪" -ForegroundColor Red
  Write-Host "  常见原因：WSL2 未安装 / BIOS 未开启虚拟化 / 需要注销重登" -ForegroundColor Yellow
  Write-Host "  排查：wsl -l -v 应能看到发行版且 VERSION 为 2" -ForegroundColor Gray
  exit 1
}

Write-Host "`n=== 3/3 启动项目基础设施 ===" -ForegroundColor Cyan
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
try {
  & $docker compose -f deploy/docker-compose.yml up -d 2>&1 | Out-String | Write-Host
  Start-Sleep -Seconds 5
  Write-Host "`n  容器状态：" -ForegroundColor Gray
  & $docker compose -f deploy/docker-compose.yml ps --format "table {{.Name}}\t{{.Status}}" 2>&1 | Out-String | Write-Host
} finally {
  Pop-Location
}

Write-Host "`n=== 完成 ===" -ForegroundColor Cyan
Write-Host "  数据库  : postgresql://shuzi:shuzi_dev_password@localhost:5432/shuzi" -ForegroundColor Gray
Write-Host "  Redis   : redis://:shuzi_redis_pass@localhost:6379" -ForegroundColor Gray
Write-Host "  MinIO   : http://localhost:9000 (控制台 :9001)" -ForegroundColor Gray
Write-Host ""
Write-Host "  接下来：" -ForegroundColor Gray
Write-Host "    pnpm db:migrate && pnpm db:seed" -ForegroundColor Gray
Write-Host "    pnpm dev" -ForegroundColor Gray
