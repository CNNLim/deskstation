# 把 PowerPoint 演示文稿转换成 PDF（脚本文件方式，避免内联 COM 参数坑）
param(
  [Parameter(Mandatory=$true)][string]$Src,
  [Parameter(Mandatory=$true)][string]$Dst
)

$ErrorActionPreference = 'Stop'
$ppt = $null
$pres = $null
try {
  if (-not (Test-Path -LiteralPath $Src)) { throw "源文件不存在: $Src" }
  $ppt = New-Object -ComObject PowerPoint.Application
  # Open(FileName, ReadOnly, Untitled, WithWindow=false) —— WithWindow 必须 false，否则会弹窗卡住
  $pres = $ppt.Presentations.Open($Src, $true, $false, $false)
  # 32 = ppSaveAsPDF
  $pres.SaveAs($Dst, 32)
  $pres.Close()
  $pres = $null
  $ppt.Quit()
  $ppt = $null
  if (Test-Path -LiteralPath $Dst) {
    Write-Output "OK"
    exit 0
  }
  throw 'PDF 没有生成'
} catch {
  Write-Output ("ERR " + $_.Exception.Message)
  exit 1
} finally {
  if ($pres) { try { $pres.Close() } catch { } }
  if ($ppt) { try { $ppt.Quit() } catch { } }
}
