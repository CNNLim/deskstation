# 开发模式启动（带热更新）
# 用法：右键 → 使用 PowerShell 运行，或在终端里 .\scripts\dev.ps1

$ErrorActionPreference = 'Stop'

# 1. npm 不在 PATH 快照里，显式补上
$env:PATH = "C:\Program Files\nodejs;" + $env:PATH

# 2. 必须清掉这个开关，否则 electron.exe 会以纯 Node 运行，报 electron.app is undefined
Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue

# 3. 切到项目根
Set-Location (Split-Path $PSScriptRoot -Parent)

Write-Host "启动开发模式…" -ForegroundColor Cyan
& "C:\Program Files\nodejs\npm.cmd" run dev
