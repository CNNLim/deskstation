# 造三个最小 Office 文档用于测试（Word / Excel / PowerPoint）。
# 单独脚本文件：内联 COM 命令在 PowerShell 里传位置参数会报类型错或卡死。
param([Parameter(Mandatory=$true)][string]$Dir)

$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $Dir)) { New-Item -ItemType Directory -Path $Dir -Force | Out-Null }

$docx = Join-Path $Dir 'ZZTEST-文档.docx'
$xlsx = Join-Path $Dir 'ZZTEST-表格.xlsx'
$pptx = Join-Path $Dir 'ZZTEST-演示.pptx'
$okDocx = $false
$okXlsx = $false
$okPptx = $false

# ── Word ─────────────────────────────────────────────
$word = $null
try {
  $word = New-Object -ComObject Word.Application
  $word.Visible = $false
  $word.DisplayAlerts = 0
  $doc = $word.Documents.Add()
  $doc.Content.Text = "ZZTEST 预览测试文档`r`n第二行：这是 Word 转 PDF 预览的验证内容。"
  # 16 = wdFormatDocumentDefault（.docx）
  # 不用 SaveAs([ref]...) —— PowerShell 里那个 ref 参数必报类型错；
  # SaveAs2 在 Word 2010+ 上稳定可用。
  $doc.SaveAs2($docx, 16)
  $doc.Close(0)
  $word.Quit()
  $word = $null
  $okDocx = Test-Path -LiteralPath $docx
} catch {
  Write-Output ("WARN word: " + $_.Exception.Message)
} finally {
  if ($word) { try { $word.Quit() } catch { } }
}

# ── Excel ────────────────────────────────────────────
$excel = $null
try {
  $excel = New-Object -ComObject Excel.Application
  $excel.Visible = $false
  $excel.DisplayAlerts = $false
  $wb = $excel.Workbooks.Add()
  $sh = $wb.Sheets.Item(1)
  $sh.Cells.Item(1,1).Value2 = '项目'
  $sh.Cells.Item(1,2).Value2 = '数值'
  $sh.Cells.Item(2,1).Value2 = 'ZZTEST 表格'
  $sh.Cells.Item(2,2).Value2 = 2026
  # 51 = xlOpenXMLWorkbook（.xlsx）
  $wb.SaveAs($xlsx, 51)
  $wb.Close($false)
  $excel.Quit()
  $excel = $null
  $okXlsx = Test-Path -LiteralPath $xlsx
} catch {
  Write-Output ("WARN excel: " + $_.Exception.Message)
} finally {
  if ($excel) { try { $excel.Quit() } catch { } }
}

# ── PowerPoint ───────────────────────────────────────
$ppt = $null
try {
  $ppt = New-Object -ComObject PowerPoint.Application
  $pres = $ppt.Presentations.Add(0)   # 0 = msoFalse（不显示窗口）
  $slide = $pres.Slides.Add(1, 1)     # 1 = ppLayoutTitle
  $slide.Shapes.Title.TextFrame.TextRange.Text = 'ZZTEST 演示'
  $slide.Shapes.Item(2).TextFrame.TextRange.Text = 'PowerPoint 转 PDF 预览验证'
  # 24 = ppSaveAsOpenXMLPresentation（.pptx）
  $pres.SaveAs($pptx, 24)
  $pres.Close()
  $ppt.Quit()
  $ppt = $null
  $okPptx = Test-Path -LiteralPath $pptx
} catch {
  Write-Output ("WARN ppt: " + $_.Exception.Message)
} finally {
  if ($ppt) { try { $ppt.Quit() } catch { } }
}

# 最后一行输出 JSON，方便调用方解析
$result = [ordered]@{ docx = $okDocx; xlsx = $okXlsx; pptx = $okPptx }
Write-Output ($result | ConvertTo-Json -Compress)
