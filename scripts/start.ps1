# 启动已构建的版本（先跑 build.ps1）
# 用法：.\scripts\start.ps1

$ErrorActionPreference = 'Stop'

Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
Set-Location (Split-Path $PSScriptRoot -Parent)

$exe = Join-Path (Get-Location) 'node_modules\electron\dist\electron.exe'
if (-not (Test-Path $exe)) {
  Write-Host "找不到 Electron 二进制。请先执行：" -ForegroundColor Yellow
  Write-Host "  node node_modules\electron\install.js" -ForegroundColor Yellow
  Write-Host "（若 GitHub 连不上，先设 `$env:ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'）" -ForegroundColor Yellow
  exit 1
}

if (-not (Test-Path (Join-Path (Get-Location) 'out\main\index.js'))) {
  Write-Host "还没构建。正在构建…" -ForegroundColor Cyan
  $env:PATH = "C:\Program Files\nodejs;" + $env:PATH
  & "C:\Program Files\nodejs\npm.cmd" run build
}

Write-Host "启动桌面工作站…" -ForegroundColor Cyan
& $exe '.'
