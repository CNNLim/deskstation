# 卸载安全性验证（可复现）
# 用法: powershell -NoProfile -ExecutionPolicy Bypass -File scripts\test-uninstall.ps1
#
# 验证主张：卸载只删「程序本体」，绝不碰
#   (1) 用户数据  %USERPROFILE%\DeskStation
#   (2) 开发源码  本项目目录（含 .git）
#   (3) 桌面上的用户文件
# 做法：卸载前后各取一次指纹，逐项比对。任何一项不符即判定失败。

$ErrorActionPreference = 'Stop'

# 清掉可能被继承的开关：它会让 electron 以纯 Node 运行，结果就是「启动后没有窗口」
Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue

$appDir   = Join-Path $env:LOCALAPPDATA 'Programs\DeskStation'
$uninst   = Join-Path $appDir 'Uninstall DeskStation.exe'
$dataRoot = Join-Path $env:USERPROFILE 'DeskStation'
$projRoot = 'C:\Users\<用户名>\Desktop\桌面管理工作站 V1.0'
$desk     = [Environment]::GetFolderPath('Desktop')
$git      = 'C:\Program Files\Git\cmd\git.exe'
$setup    = Join-Path $projRoot 'release\DeskStation-Setup-0.1.0.exe'

function Fail($msg) { Write-Host "  [FAIL] $msg" -ForegroundColor Red; $script:failed++ }
function Pass($msg) { Write-Host "  [ok]   $msg" -ForegroundColor Green }
$script:failed = 0

function Tree-Fingerprint([string]$root) {
  if (-not (Test-Path -LiteralPath $root)) { return @{ count = 0; hash = 'MISSING' } }
  $files = Get-ChildItem -LiteralPath $root -Recurse -File -Force -ErrorAction SilentlyContinue |
           Sort-Object FullName
  $sb = New-Object System.Text.StringBuilder
  foreach ($f in $files) {
    $rel = $f.FullName.Substring($root.Length)
    $h = (Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash
    [void]$sb.AppendLine("$rel|$($f.Length)|$h")
  }
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($sb.ToString())
  $sha = [System.Security.Cryptography.SHA256]::Create().ComputeHash($bytes)
  return @{ count = $files.Count; hash = (($sha | ForEach-Object { $_.ToString('x2') }) -join '') }
}

function Source-Fingerprint {
  $head = (& $git -C $projRoot rev-parse HEAD).Trim()
  $tracked = (& $git -C $projRoot ls-files | Measure-Object).Count
  $dirty = (& $git -C $projRoot status --porcelain | Measure-Object).Count
  $commits = (& $git -C $projRoot rev-list --count HEAD).Trim()
  $sb = New-Object System.Text.StringBuilder
  foreach ($rel in (& $git -C $projRoot ls-files)) {
    $p = Join-Path $projRoot $rel
    if (Test-Path -LiteralPath $p) {
      $h = (Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash
      [void]$sb.AppendLine("$rel|$h")
    } else {
      [void]$sb.AppendLine("$rel|MISSING")
    }
  }
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($sb.ToString())
  $sha = [System.Security.Cryptography.SHA256]::Create().ComputeHash($bytes)
  return @{
    head = $head
    tracked = $tracked
    dirty = $dirty
    commits = $commits
    fileHash = (($sha | ForEach-Object { $_.ToString('x2') }) -join '')
    gitDir = (Test-Path -LiteralPath (Join-Path $projRoot '.git'))
  }
}

function Desk-Fingerprint {
  # 注意：桌面工作站.lnk 是「程序本体」的快捷方式，卸载时本就应该消失，
  # 不能把它算进「用户文件必须不变」的指纹里，否则会误判成用户数据被删。
  $files = Get-ChildItem -LiteralPath $desk -Force -File -ErrorAction SilentlyContinue |
           Where-Object { $_.Name -notlike 'ZZTEST*' -and $_.Name -ne '桌面工作站.lnk' } | Sort-Object Name
  $sb = New-Object System.Text.StringBuilder
  foreach ($f in $files) {
    $h = if ($f.Length -gt 0) { (Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash } else { 'EMPTY' }
    [void]$sb.AppendLine("$($f.Name)|$($f.Length)|$h")
  }
  $dirs = (Get-ChildItem -LiteralPath $desk -Force -Directory -ErrorAction SilentlyContinue |
           Where-Object { $_.Name -notlike 'ZZTEST*' } | Sort-Object Name)
  foreach ($d in $dirs) { [void]$sb.AppendLine("DIR|$($d.Name)") }
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($sb.ToString())
  $sha = [System.Security.Cryptography.SHA256]::Create().ComputeHash($bytes)
  return @{
    files = $files.Count
    dirs = $dirs.Count
    names = ($files.Name -join ', ')
    hash = (($sha | ForEach-Object { $_.ToString('x2') }) -join '')
  }
}

Write-Host ''
Write-Host '=== 0. 前置检查 ===' -ForegroundColor Cyan
if (-not (Test-Path -LiteralPath $uninst)) { Write-Host "找不到卸载器: $uninst" -ForegroundColor Red; exit 1 }
if (-not (Test-Path -LiteralPath $setup))  { Write-Host "找不到安装包: $setup" -ForegroundColor Red; exit 1 }
Get-Process DeskStation -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 2
Write-Host "  卸载器: $uninst"

# 在三个区域各埋一枚「探针」，用来证明谁被删了、谁没被删
$probeApp  = Join-Path $appDir 'PROBE-should-be-deleted.txt'
$probeData = Join-Path $dataRoot 'PROBE-must-survive.txt'
$probeSrc  = Join-Path $projRoot 'PROBE-must-survive.txt'
'probe' | Set-Content -LiteralPath $probeApp  -Encoding utf8
'probe' | Set-Content -LiteralPath $probeData -Encoding utf8
'probe' | Set-Content -LiteralPath $probeSrc  -Encoding utf8
Write-Host '  已埋三枚探针：程序目录 / 用户数据 / 源码目录'

Write-Host ''
Write-Host '=== 1. 卸载前指纹 ===' -ForegroundColor Cyan
$before = @{
  program = (Tree-Fingerprint $appDir)
  data    = (Tree-Fingerprint $dataRoot)
  source  = (Source-Fingerprint)
  desk    = (Desk-Fingerprint)
}
Write-Host ("  程序本体  {0} 个文件" -f $before.program['count'])
Write-Host ("  用户数据  {0} 个文件  sha={1}" -f $before.data['count'], $before.data.hash.Substring(0,16))
Write-Host ("  开发源码  {0} 个跟踪文件  {1} 个提交  HEAD={2}" -f $before.source.tracked, $before.source.commits, $before.source.head.Substring(0,8))
Write-Host ("  桌面文件  {0} 个文件 + {1} 个文件夹" -f $before.desk.files, $before.desk.dirs)
Write-Host ("  桌面快捷方式存在: {0}" -f (Test-Path (Join-Path $desk '桌面工作站.lnk')))

Write-Host ''
Write-Host '=== 2. 执行静默卸载 (/S) ===' -ForegroundColor Cyan
$sw = [Diagnostics.Stopwatch]::StartNew()
Start-Process -FilePath $uninst -ArgumentList '/S' -Wait
# 等目录真正消失（NSIS 会自我复制到临时目录再删）
for ($i = 0; $i -lt 60; $i++) {
  if (-not (Test-Path -LiteralPath $appDir)) { break }
  Start-Sleep -Milliseconds 500
}
Write-Host ("  用时 {0:N1} 秒" -f $sw.Elapsed.TotalSeconds)

Write-Host ''
Write-Host '=== 3. 逐项核对 ===' -ForegroundColor Cyan
$after = @{
  data   = (Tree-Fingerprint $dataRoot)
  source = (Source-Fingerprint)
  desk   = (Desk-Fingerprint)
}

# (a) 程序本体必须消失
if (-not (Test-Path -LiteralPath $appDir)) { Pass '程序本体目录已删除' } else { Fail '程序本体目录仍然存在' }
if (-not (Test-Path -LiteralPath $probeApp)) { Pass '程序目录里的探针随之删除' } else { Fail '程序目录探针仍在' }

# (b) 快捷方式必须消失
if (-not (Test-Path (Join-Path $desk '桌面工作站.lnk'))) { Pass '桌面快捷方式已删除' } else { Fail '桌面快捷方式仍在' }
$sm = @(Get-ChildItem (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs') -Recurse -Filter '*桌面工作站*.lnk' -ErrorAction SilentlyContinue)
if ($sm.Count -eq 0) { Pass '开始菜单快捷方式已删除' } else { Fail "开始菜单仍有 $($sm.Count) 个快捷方式" }

# (c) 注册表卸载项必须消失
$reg = @(Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' -ErrorAction SilentlyContinue |
         Where-Object { (Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue).DisplayName -like '*DeskStation*' })
if ($reg.Count -eq 0) { Pass '注册表卸载项已移除' } else { Fail "注册表仍有 $($reg.Count) 个卸载项" }

# (d) 用户数据必须一字不差
if (Test-Path -LiteralPath $probeData) { Pass '用户数据目录里的探针存活' } else { Fail '用户数据目录被删了' }
if ($after.data.hash -eq $before.data.hash) {
  Pass ("用户数据指纹一致（{0} → {1} 个文件）" -f $before.data['count'], $after.data['count'])
} else {
  Fail ("用户数据指纹变了: $($before.data.hash.Substring(0,16)) → $($after.data.hash.Substring(0,16))")
}

# (e) 源码必须一字不差
if (Test-Path -LiteralPath $probeSrc) { Pass '源码目录里的探针存活' } else { Fail '源码目录被删了' }
if ($after.source.gitDir) { Pass '.git 仓库结构完好' } else { Fail '.git 不见了' }
if ($after.source.head -eq $before.source.head) {
  Pass ("HEAD 未变: {0}" -f $after.source.head.Substring(0,8))
} else {
  Fail ("HEAD 变了: $($before.source.head) → $($after.source.head)")
}
if ($after.source.fileHash -eq $before.source.fileHash) {
  Pass ("全部 {0} 个跟踪文件哈希一致" -f $after.source.tracked)
} else {
  Fail ("跟踪文件哈希变了（{0} vs {1} 个文件）" -f $before.source.tracked, $after.source.tracked)
}
if ($after.source.commits -eq $before.source.commits) {
  Pass ("提交数未变: {0}" -f $after.source.commits)
} else {
  Fail "提交数变了"
}

# (f) 桌面文件必须一字不差
if ($after.desk.hash -eq $before.desk.hash) {
  Pass ("桌面文件指纹一致（{0} 文件 + {1} 文件夹）" -f $after.desk.files, $after.desk.dirs)
} else {
  Fail '桌面文件指纹变了'
  Write-Host ("    前: {0}" -f $before.desk.names)
  Write-Host ("    后: {0}" -f $after.desk.names)
}

Write-Host ''
Write-Host '=== 4. 重新安装并验证可启动 ===' -ForegroundColor Cyan
Start-Process -FilePath $setup -ArgumentList '/S' -Wait
Start-Sleep -Seconds 3
if (Test-Path -LiteralPath (Join-Path $appDir 'DeskStation.exe')) { Pass '程序本体已重新安装' } else { Fail '重装失败' }
if (Test-Path (Join-Path $desk '桌面工作站.lnk')) { Pass '桌面快捷方式已恢复' } else { Fail '桌面快捷方式未恢复' }
$exe = Join-Path $appDir 'DeskStation.exe'
Start-Process -FilePath $exe | Out-Null
$win = $null
for ($i = 0; $i -lt 60; $i++) {
  Start-Sleep -Milliseconds 500
  $win = Get-Process DeskStation -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 }
  if ($win) { break }
}
if ($win) { Pass ("应用可启动，窗口标题: {0}（{1:N1} 秒）" -f $win[0].MainWindowTitle, ($i * 0.5)) } else { Fail '应用启动后 30 秒内没有窗口' }
Get-Process DeskStation -ErrorAction SilentlyContinue | Stop-Process -Force

# 清理探针（只删我们自己埋的）
foreach ($p2 in @($probeData, $probeSrc)) { if (Test-Path -LiteralPath $p2) { Remove-Item -LiteralPath $p2 -Force } }
Pass '探针已清理（程序目录那枚随卸载消失）'

Write-Host ''
Write-Host '=== 结论 ===' -ForegroundColor Cyan
if ($script:failed -eq 0) {
  Write-Host '  全部通过：只删了程序本体，用户数据 / 源码 / 桌面文件 一字未动' -ForegroundColor Green
  exit 0
} else {
  Write-Host ("  有 {0} 项失败，见上面的 [FAIL]" -f $script:failed) -ForegroundColor Red
  exit 1
}
