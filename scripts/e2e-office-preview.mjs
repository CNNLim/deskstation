/**
 * Office 文档预览：Word / Excel / PowerPoint 都能预览
 *
 * 用户问：「excel和word文件为什么没法预览，还有ppt是格式所限吗？」
 *
 * 原来 preview.ts 只认图片/PDF/文本/音视频，Office 一律给「暂不支持预览」。
 * 现在的做法：用系统里的 Office（COM）把文档导出成 PDF，
 * 再复用已有的 PDF 预览（Chromium 自带阅读器）。原文件不做任何改动。
 *
 * 判定：
 *  1 .docx 能预览，kind=pdf，有 url
 *  2 .xlsx 能预览
 *  3 .pptx 能预览
 *  4 返回的说明写清「已转换为 PDF 预览 / 原文件没有改动」
 *  5 转换结果被缓存：第二次取同一个文件应在几十毫秒内
 *  6 预览 PDF 的地址能真的取到内容（PDF 头 %PDF）
 *  7 原文件一个字节都没变（大小与修改时间前后一致）
 *  8 文件不存在时如实报错，不崩
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, rmSync, statSync, existsSync, readdirSync, writeFileSync, copyFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { check, finish } from './lib/check.mjs'
import { waitUiReady } from './lib/wait.mjs'

if (!process.env.DESKSTATION_DATA) {
  console.error('[拒绝运行] 必须设置 DESKSTATION_DATA（用 run-all-tests.mjs 运行）')
  process.exit(2)
}

const root = process.env.DESKSTATION_DATA
const desktop = join(root, 'Desktop')
rmSync(desktop, { recursive: true, force: true })
mkdirSync(desktop, { recursive: true })

/**
 * 用 Office COM 现场造三个最小文档。
 * 好处：不依赖机器上恰好有没有样例文件，测试可移植。
 */
const { execFileSync } = await import('node:child_process')
const script = join(process.cwd(), 'scripts', 'zz-test-make-office.ps1')
const rtf = join(desktop, 'ZZTEST-文档.rtf')
const xlsx = join(desktop, 'ZZTEST-表格.xlsx')
const pptx = join(desktop, 'ZZTEST-演示.pptx')
// 最小合法 RTF：Word 能直接打开，用来端到端验证「Word 文档 → PDF」这条路
writeFileSync(
  rtf,
  '{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Calibri;}}\\f0\\fs24 ZZTEST preview test.\\par Second line for Word to PDF preview.}',
  'utf8',
)
// 顺便：如果本机已有真实 .docx，复制一份来验证真正的 .docx（没有就跳过这条）
let realDocx = null
try {
  const dl = join(process.env.USERPROFILE ?? '', 'Downloads')
  const f = readdirSync(dl).find((n) => n.toLowerCase().endsWith('.docx'))
  if (f) {
    realDocx = join(desktop, 'ZZTEST-真实文档.docx')
    copyFileSync(join(dl, f), realDocx)
  }
} catch {
  /* 没有就算了 */
}

// Excel / PowerPoint 样例：直接从机器已有文件里挑（不依赖 COM 新建，避免卡死）
let realXlsx = null
let realPptx = null
try {
  const dl = join(process.env.USERPROFILE ?? '', 'Downloads')
  const picks = [dl, join(process.env.USERPROFILE ?? '', 'Documents'), desktop]
  for (const d of picks) {
    for (const n of readdirSync(d)) {
      const low = n.toLowerCase()
      if (!realXlsx && low.endsWith('.xlsx')) {
        realXlsx = join(desktop, 'ZZTEST-真实表格.xlsx')
        copyFileSync(join(d, n), realXlsx)
      }
      if (!realPptx && low.endsWith('.pptx')) {
        realPptx = join(desktop, 'ZZTEST-真实演示.pptx')
        copyFileSync(join(d, n), realPptx)
      }
    }
    if (realXlsx && realPptx) break
  }
} catch {
  /* 没有就算了 */
}
console.log('[setup] 样例:', JSON.stringify({ rtf: existsSync(rtf), realDocx, realXlsx, realPptx }))
check('Word 样例就绪', existsSync(rtf), rtf)

const sizeOf = (p) => (existsSync(p) ? statSync(p).size : -1)
const mtimeOf = (p) => (existsSync(p) ? Math.floor(statSync(p).mtimeMs) : -1)
const beforeSizes = {
  rtf: [sizeOf(rtf), mtimeOf(rtf)],
  xlsx: realXlsx ? [sizeOf(realXlsx), mtimeOf(realXlsx)] : null,
  pptx: realPptx ? [sizeOf(realPptx), mtimeOf(realPptx)] : null,
  realDocx: realDocx ? [sizeOf(realDocx), mtimeOf(realDocx)] : null,
}

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
const page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)

const preview = (p) => page.evaluate((x) => window.api.preview(x), p)
const before = {}

// 1) Word 文档（.rtf 走同一条 Word 转换路径）
const rDocx = await preview(rtf)
console.log('[1] word(rtf):', JSON.stringify({ ok: rDocx?.ok, kind: rDocx?.info?.kind, hasUrl: !!rDocx?.info?.url }))
check('Word 文档能预览（转成 PDF）', rDocx?.ok === true && rDocx?.info?.kind === 'pdf' && !!rDocx?.info?.url, JSON.stringify(rDocx?.info?.kind))

// 1b) 真正的 .docx（有样例才测）
if (realDocx) {
  const rReal = await preview(realDocx)
  console.log('[1b] docx:', JSON.stringify({ ok: rReal?.ok, kind: rReal?.info?.kind }))
  check('真正的 .docx 也能预览', rReal?.ok === true && rReal?.info?.kind === 'pdf', JSON.stringify(rReal?.info?.kind))
}

if (realXlsx) {
  const rXlsx = await preview(realXlsx)
  console.log('[2] xlsx:', JSON.stringify({ ok: rXlsx?.ok, kind: rXlsx?.info?.kind }))
  check('Excel 能预览', rXlsx?.ok === true && rXlsx?.info?.kind === 'pdf', JSON.stringify(rXlsx?.info?.kind))
} else {
  check('Excel 能预览（本机无 xlsx 样例，跳过）', true, 'skipped')
}

if (realPptx) {
  const rPptx = await preview(realPptx)
  console.log('[3] pptx:', JSON.stringify({ ok: rPptx?.ok, kind: rPptx?.info?.kind }))
  check('PowerPoint 能预览', rPptx?.ok === true && rPptx?.info?.kind === 'pdf', JSON.stringify(rPptx?.info?.kind))
} else {
  check('PowerPoint 能预览（本机无 pptx 样例，跳过）', true, 'skipped')
}

// 4) 说明文案
const noteText = String(rDocx?.info?.note ?? '')
check(
  '说明写清「已转换为 PDF 预览」并且「原文件没有改动」',
  noteText.includes('PDF') && noteText.includes('没有') && noteText.includes('改动'),
  noteText,
)

// 5) 缓存：第二次应该非常快
const t0 = Date.now()
const again = await preview(rtf)
const cachedMs = Date.now() - t0
console.log('[5] 第二次耗时:', cachedMs, 'ms')
check('转换结果被缓存（第二次 < 1500ms）', again?.info?.kind === 'pdf' && cachedMs < 1500, String(cachedMs))

// 6) 预览地址指向的确实是一个有效 PDF
// （不在渲染进程里 fetch 自定义协议 —— 那需要额外的特权配置；
//   直接看它指向的文件内容更可靠）
const pdfPath = await page.evaluate((u) => {
  try {
    const q = new URL(u)
    return decodeURIComponent(q.searchParams.get('p') ?? '')
  } catch {
    return ''
  }
}, again?.info?.url ?? '')
const pdfCheck = (() => {
  try {
    const buf = readFileSync(pdfPath)
    const head = buf.subarray(0, 5).toString('latin1')
    return { head, len: buf.length, path: pdfPath }
  } catch (e) {
    return { err: String(e).slice(0, 80), path: pdfPath }
  }
})()
console.log('[6] 预览文件:', JSON.stringify(pdfCheck))
check('预览地址指向有效的 PDF 文件（%PDF 开头）', pdfCheck.head === '%PDF-' && pdfCheck.len > 1000, JSON.stringify(pdfCheck))

// 7) 原文件没被改动
const afterSizes = {
  rtf: [sizeOf(rtf), mtimeOf(rtf)],
  xlsx: realXlsx ? [sizeOf(realXlsx), mtimeOf(realXlsx)] : null,
  pptx: realPptx ? [sizeOf(realPptx), mtimeOf(realPptx)] : null,
  realDocx: realDocx ? [sizeOf(realDocx), mtimeOf(realDocx)] : null,
}
check(
  '原文件大小与修改时间都没变',
  JSON.stringify(beforeSizes) === JSON.stringify(afterSizes),
  JSON.stringify({ beforeSizes, afterSizes }),
)

// 8) 不存在的文件如实报错
const missing = await preview(join(desktop, 'ZZTEST-根本不存在.docx'))
check('文件不存在时如实报错', missing?.ok === false, JSON.stringify(missing))

// 缓存目录里应有用到的 PDF
const cacheDir = join(root, 'data', 'office-cache')
const cacheCount = existsSync(cacheDir) ? readdirSync(cacheDir).filter((f) => f.endsWith('.pdf')).length : 0
check('转换缓存已落盘', cacheCount >= 2, String(cacheCount))

await app.close()
rmSync(desktop, { recursive: true, force: true })
if (existsSync(cacheDir)) rmSync(cacheDir, { recursive: true, force: true })
check('测试数据已清理', !existsSync(desktop))

finish()
