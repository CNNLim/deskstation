# 把 Word 文档转换成 PDF。
# 单独写成脚本文件而不是内联命令：Word COM 在内联命令里传位置参数极易卡住/报类型错。
param(
  [Parameter(Mandatory=$true)][string]$Src,
  [Parameter(Mandatory=$true)][string]$Dst
)

$ErrorActionPreference = 'Stop'
$word = $null
$doc = $null
try {
  if (-not (Test-Path -LiteralPath $Src)) { throw "源文件不存在: $Src" }
  $word = New-Object -ComObject Word.Application
  $word.Visible = $false
  $word.DisplayAlerts = 0
  # 0 = msoAutomationSecurityForceDisable：不执行任何宏，最安全
  try { $word.AutomationSecurity = 3 } catch { }
  # Open(FileName, ConfirmConversions, ReadOnly, AddToRecentFiles, ...)
  $doc = $word.Documents.Open($Src, $false, $true, $false)
  # 17 = wdExportFormatPDF
  $doc.ExportAsFixedFormat($Dst, 17)
  $doc.Close(0)
  $doc = $null
  $word.Quit()
  $word = $null
  if (Test-Path -LiteralPath $Dst) {
    Write-Output "OK"
    exit 0
  }
  throw 'PDF 没有生成'
} catch {
  Write-Output ("ERR " + $_.Exception.Message)
  exit 1
} finally {
  if ($doc) { try { $doc.Close(0) } catch { } }
  if ($word) { try { $word.Quit() } catch { } }
}
