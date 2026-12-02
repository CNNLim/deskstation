# 桌面上那个「桌面工作站（开发板）.lnk」其实是安装版的快捷方式，名字里的「板」是错字，
# 也正是「我电脑怎么还有开发版」的来源。这里换成正确的名字，并确保指向安装目录。
$ErrorActionPreference = 'Stop'
$d = [Environment]::GetFolderPath('Desktop')
$target = Join-Path $env:LOCALAPPDATA 'Programs\DeskStation\DeskStation.exe'

# 1) 清掉所有名字像「桌面工作…」但不对的旧快捷方式
Get-ChildItem $d -Filter '*.lnk' | Where-Object { $_.BaseName -like '桌面工作*' -and $_.BaseName -ne '桌面工作站' } | ForEach-Object {
  Remove-Item $_.FullName -Force
  Write-Output ("removed: " + $_.Name)
}

# 2) 没有「桌面工作站.lnk」就建一个，指向安装版
$lnk = Join-Path $d '桌面工作站.lnk'
if (-not (Test-Path $lnk)) {
  $sh = New-Object -ComObject WScript.Shell
  $s = $sh.CreateShortcut($lnk)
  $s.TargetPath = $target
  $s.WorkingDirectory = Split-Path $target
  $s.IconLocation = "$target,0"
  $s.Description = '桌面工作站'
  $s.Save()
  Write-Output ('created: ' + $lnk)
} else {
  Write-Output ('exists: ' + $lnk)
}

Get-ChildItem $d -Filter '*.lnk' | Where-Object { $_.BaseName -like '桌面工作*' } | ForEach-Object {
  $t = (New-Object -ComObject WScript.Shell).CreateShortcut($_.FullName).TargetPath
  Write-Output ("final: " + $_.Name + " -> " + $t)
}
