# 把 Excel 工作簿转换成 PDF（脚本文件方式，避免内联 COM 参数坑）
param(
  [Parameter(Mandatory=$true)][string]$Src,
  [Parameter(Mandatory=$true)][string]$Dst
)

$ErrorActionPreference = 'Stop'
$excel = $null
$wb = $null
try {
  if (-not (Test-Path -LiteralPath $Src)) { throw "源文件不存在: $Src" }
  $excel = New-Object -ComObject Excel.Application
  $excel.Visible = $false
  $excel.DisplayAlerts = $false
  try { $excel.AutomationSecurity = 3 } catch { }
  # Open(Filename, UpdateLinks=0, ReadOnly=true)
  $wb = $excel.Workbooks.Open($Src, 0, $true)
  # ExportAsFixedFormat(Type=0(xlTypePDF), Filename)
  $wb.ExportAsFixedFormat(0, $Dst)
  $wb.Close($false)
  $wb = $null
  $excel.Quit()
  $excel = $null
  if (Test-Path -LiteralPath $Dst) {
    Write-Output "OK"
    exit 0
  }
  throw 'PDF 没有生成'
} catch {
  Write-Output ("ERR " + $_.Exception.Message)
  exit 1
} finally {
  if ($wb) { try { $wb.Close($false) } catch { } }
  if ($excel) { try { $excel.Quit() } catch { } }
}
