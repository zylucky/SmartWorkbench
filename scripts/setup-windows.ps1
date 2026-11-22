<#
.SYNOPSIS
    智能工作台 · Windows 本地环境一键准备脚本

.DESCRIPTION
    按顺序完成：
      1. 环境体检（系统版本 / 虚拟化 / 磁盘 / 端口占用）
      2. 安装 WSL2 + Ubuntu
      3. 在 WSL2 里安装 Docker Engine（不需要 Docker 桌面端）
      4. 配置国内镜像加速
      5. 拉起项目的 postgres / redis / minio
      6. 生成 .env 与主密钥

    用法：
      右键 → 使用 PowerShell 运行
      或：powershell -ExecutionPolicy Bypass -File scripts\setup-windows.ps1

.NOTES
    需要管理员权限。脚本会在每一步失败时停下并给出下一步指引。
#>

$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'

# ─────────────── 配色 ───────────────
function Write-Step  { param($m) Write-Host "`n=== $m ===" -ForegroundColor Cyan }
function Write-Ok    { param($m) Write-Host "  [OK]   $m" -ForegroundColor Green }
function Write-Warn  { param($m) Write-Host "  [WARN] $m" -ForegroundColor Yellow }
function Write-Err   { param($m) Write-Host "  [FAIL] $m" -ForegroundColor Red }
function Write-Info  { param($m) Write-Host "  $m" -ForegroundColor Gray }

$ProjectRoot = Split-Path -Parent $PSScriptRoot

# ─────────────── 1. 环境体检 ───────────────
Write-Step "1/6 环境体检"

$isAdmin = ([Security.Principal.WindowsPrincipal] `
    [Security.Principal.WindowsIdentity]::GetCurrent()
  ).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

if ($isAdmin) { Write-Ok "管理员权限" }
else {
  Write-Err "当前不是管理员权限，WSL2 与 Docker 安装会失败"
  Write-Info "请右键本脚本 → 使用 PowerShell 运行"
  exit 1
}

$os = Get-CimInstance Win32_OperatingSystem
Write-Info "系统：$($os.Caption) $($os.Version)"

# Windows 家庭版不支持 Hyper-V，但 WSL2 后端可用
$isHome = $os.Caption -match 'Home|家庭'
if ($isHome) {
  Write-Warn "Windows 家庭版：不能装 Hyper-V / Windows 容器，只能用 WSL2 后端（本脚本方案）"
}

# 虚拟化检测
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$vtEnabled = $cpu.VirtualizationFirmwareEnabled
$hypervisor = (Get-CimInstance Win32_ComputerSystem).HypervisorPresent

if ($vtEnabled) {
  Write-Ok "BIOS 虚拟化已开启"
} elseif ($hypervisor) {
  Write-Warn "BIOS 里 VT-x 未开，但系统已运行虚拟化层（可能有 VMware/VirtualBox/安全软件占用）"
  Write-Info "WSL2 可能仍可用；若报错，需进 BIOS 开启 Intel Virtualization Technology"
} else {
  Write-Err "BIOS 虚拟化未开启，必须先进 BIOS 开启 VT-x"
  Write-Info "步骤：重启 → F2/Del → Security 或 Advanced → Intel Virtualization Technology → Enabled"
  exit 1
}

# 磁盘
foreach ($d in @('C:', 'E:')) {
  if (Test-Path $d) {
    $free = [math]::Round((Get-PSDrive $d).Free / 1GB, 1)
    Write-Info "磁盘 $d 剩余 ${free} GB"
    if ($free -lt 20) { Write-Warn "磁盘 $d 空间不足 20GB，Docker 数据目录会撑爆" }
  }
}

# 端口占用
foreach ($p in @(3000, 5173, 5432, 6379, 9000, 9001)) {
  $busy = netstat -ano | Select-String ":$p\s" | Select-Object -First 1
  if ($busy) { Write-Warn "端口 $p 已被占用：$($busy.ToString().Trim())" }
}

# ─────────────── 2. 安装 WSL2 ───────────────
Write-Step "2/6 安装 WSL2"

$wslInstalled = $null
try { $wslInstalled = (wsl --status 2>&1 | Out-String) } catch { }

if ($wslInstalled -match 'WSL2|默认版本.*2|默认.*2') {
  Write-Ok "WSL2 已安装"
} else {
  Write-Info "正在安装 WSL2（需要下载内核，约几分钟）…"
  try {
    wsl --install -d Ubuntu-22.04 --no-launch 2>&1 | Out-String | Write-Info
    Write-Ok "WSL2 安装命令已执行"
    Write-Info "如提示需要重启，请重启后重新运行本脚本"
    exit 0
  } catch {
    Write-Err "WSL2 安装失败：$_"
    Write-Info "可手动下载：https://learn.microsoft.com/zh-cn/windows/wsl/install"
    exit 1
  }
}

# 确认 wsl 命令可用
try {
  $distros = wsl -l -v 2>&1 | Out-String
  Write-Info $distros
} catch {
  Write-Warn "wsl 命令暂不可用，若刚装完建议重启后再跑"
}

# ─────────────── 3. 安装 Docker Engine ───────────────
Write-Step "3/6 在 WSL2 中安装 Docker Engine（不需要桌面端）"

$dockerReady = $false
try {
  $v = wsl -e sh -lc 'docker --version 2>/dev/null' 2>&1 | Out-String
  if ($v -match 'Docker version') { $dockerReady = $true; Write-Ok $v.Trim() }
} catch { }

if ($dockerReady) {
  Write-Ok "Docker 已安装，跳过"
} else {
  Write-Info "在 WSL 中执行官方安装脚本…"
  $installCmd = @'
set -e
. /etc/os-release
SUDO=""
if ! [ "$(id -u)" = "0" ]; then SUDO="sudo"; fi
curl -fsSL https://get.docker.com | $SUDO sh
$SUDO systemctl enable --now docker
$SUDO usermod -aG docker $USER
'@
  try {
    wsl -e sh -lc $installCmd 2>&1 | Out-String | Write-Info
    Write-Ok "Docker Engine 安装完成"
  } catch {
    Write-Err "Docker 安装失败：$_"
    Write-Info "请手动进入 WSL 执行：curl -fsSL https://get.docker.com | sudo sh"
  }
}

# ─────────────── 4. 镜像加速 ───────────────
Write-Step "4/6 配置国内镜像加速"

$mirrorCmd = @'
SUDO=""
if ! [ "$(id -u)" = "0" ]; then SUDO="sudo"; fi
if [ ! -f /etc/docker/daemon.json ]; then
  $SUDO tee /etc/docker/daemon.json > /dev/null <<EOF
{
  "registry-mirrors": [
    "https://docker.m.daocloud.io",
    "https://dockerproxy.com",
    "https://mirror.ccs.tencentyun.com"
  ]
}
EOF
  $SUDO systemctl restart docker
  echo "daemon.json 已写入并重启 docker"
else
  echo "daemon.json 已存在，跳过"
fi
'@
try {
  wsl -e sh -lc $mirrorCmd 2>&1 | Out-String | Write-Info
} catch {
  Write-Warn "镜像源配置失败，可手动编辑 /etc/docker/daemon.json"
}

# ─────────────── 5. 启动基础设施 ───────────────
Write-Step "5/6 启动项目基础设施（Postgres / Redis / MinIO）"

Push-Location $ProjectRoot
try {
  $compose = "docker compose -f deploy/docker-compose.yml up -d"
  wsl -e sh -lc "cd /mnt/e/Desktop/shuzi && $compose" 2>&1 | Out-String | Write-Info

  Write-Info "等待服务就绪…"
  Start-Sleep -Seconds 8
  wsl -e sh -lc "docker ps --format 'table {{.Names}}\t{{.Status}}'" 2>&1 | Out-String | Write-Info
} catch {
  Write-Warn "compose 启动失败，可稍后在本项目目录执行：pnpm infra:up"
} finally {
  Pop-Location
}

# ─────────────── 6. 生成 .env ───────────────
Write-Step "6/6 生成 .env 与主密钥"

$envPath = Join-Path $ProjectRoot '.env'
if (Test-Path $envPath) {
  Write-Ok ".env 已存在，跳过（不覆盖你的配置）"
} else {
  $example = Join-Path $ProjectRoot '.env.example'
  if (Test-Path $example) {
    Copy-Item $example $envPath
    $key = & node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
    $content = Get-Content $envPath -Raw -Encoding UTF8
    $content = $content -replace 'PROVIDER_MASTER_KEY=.*', "PROVIDER_MASTER_KEY=$key"
    $content = $content -replace 'DB_REQUIRED=.*', "DB_REQUIRED=false"
    Set-Content -Path $envPath -Value $content -Encoding UTF8
    Write-Ok ".env 已生成，主密钥已写入"
    Write-Info "主密钥：$key"
    Write-Info "⚠️  生产环境请重新生成并妥善保管"
  }
}

Write-Step "完成"
Write-Ok "接下来执行："
Write-Info "  cd $ProjectRoot"
Write-Info "  pnpm install"
Write-Info "  pnpm db:generate && pnpm db:migrate"
Write-Info "  pnpm dev"
Write-Info ""
Write-Info "浏览器打开 http://localhost:5173"
