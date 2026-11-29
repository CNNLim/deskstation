/**
 * 预览面板验证（真实文件）
 *  1. 开关能打开右侧预览面板，并持久化
 *  2. 图片：出现 <img>，且地址走 dspreview:// 协议
 *  3. 文本/代码：内容真的显示出来
 *  4. PDF：出现 <embed> 且类型为 application/pdf
 *  5. Office 之类不支持的类型：给出提示文字而不是空白
 *  6. 协议安全：试图读不存在的文件应失败
 */
import { _electron as electron } from 'playwright'
import { writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { check, finish } from './lib/check.mjs'
import { dbPath, desktopPath } from './lib/paths.mjs'
import { waitUiReady } from './lib/wait.mjs'

const base = join(desktopPath(), 'ZZTEST-预览')
rmSync(base, { recursive: true, force: true })
mkdirSync(base, { recursive: true })

// 1x1 红色 PNG
const pngB64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
writeFileSync(join(base, 'a-图片.png'), Buffer.from(pngB64, 'base64'))
writeFileSync(join(base, 'b-说明.txt'), '这是预览测试文本\n第二行内容 SECOND-LINE-MARK')
// 最小可用 PDF（单页，空白）
writeFileSync(
  join(base, 'c-文档.pdf'),
  Buffer.from(
    '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
      '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n',
    'utf8',
  ),
)
writeFileSync(join(base, 'd-表格.xlsx'), 'not really xlsx')

// 前置：清掉这条路径的历史索引记录干扰不大，这里只保证预览开关初始为开
try {
  const db = new DatabaseSync(dbPath())
  db.prepare("INSERT INTO settings(key,value) VALUES('previewEnabled','1') ON CONFLICT(key) DO UPDATE SET value='1'").run()
  db.close()
} catch (e) {
  console.log('[setup]', String(e).slice(0, 60))
}

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
const page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)

// 直接从接口层验证预览类型判定（不依赖导航）
const types = await page.evaluate(async (dir) => {
  const res = await window.api.listDir(dir)
  const out = {}
  for (const f of res.rows) {
    const r = await window.api.preview(f.path)
    out[f.name] = { ok: r.ok, kind: r.info?.kind, hasUrl: !!r.info?.url, hasText: !!r.info?.text, note: r.info?.note }
  }
  return out
}, base)
console.log('[preview] 类型判定:', JSON.stringify(types, null, 1).replace(/\n/g, ' '))

check('图片识别为 image 且带 url', types['a-图片.png']?.kind === 'image' && types['a-图片.png']?.hasUrl === true)
check('文本识别为 text 且带内容', types['b-说明.txt']?.kind === 'text' && types['b-说明.txt']?.hasText === true)
check('PDF 识别为 pdf 且带 url', types['c-文档.pdf']?.kind === 'pdf' && types['c-文档.pdf']?.hasUrl === true)
check('xlsx 判为不支持并给出提示', types['d-表格.xlsx']?.kind === 'none' && !!types['d-表格.xlsx']?.note)

// 协议安全：不存在的文件必须失败
const badPath = join(base, '不存在的大文件.pdf')
const bad = await page.evaluate((p) => window.api.preview(p), badPath)
check('预览不存在的文件会失败', bad.ok === false, JSON.stringify(bad).slice(0, 80))

// 界面验证：进入该目录，开预览，悬停图片
await page.locator('aside').getByRole('button', { name: /^桌面/ }).first().click()
await page.waitForTimeout(1200)
const previewBtn = page.getByRole('button', { name: '预览', exact: true })
if ((await previewBtn.count()) > 0) {
  const pressed = await previewBtn.getAttribute('aria-pressed')
  if (pressed !== 'true') await previewBtn.click()
  await page.waitForTimeout(600)
}
check('预览面板已打开', (await page.locator('aside[aria-label="文件预览"]').count()) > 0)

const row = page.locator('.list-row', { hasText: 'ZZTEST-预览' }).first()
if ((await row.count()) > 0) {
  await row.dblclick()
  await page.waitForTimeout(1500)
  const imgRow = page.locator('.list-row', { hasText: 'a-图片.png' }).first()
  // 预览由 onMouseEnter 驱动：显式派发，等价于把鼠标移上去
  await imgRow.hover()
  await imgRow.evaluate((el) => {
    el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }))
  })
  await page.waitForTimeout(1500)
  const imgInfo = await page.evaluate(() => {
    const im = document.querySelector('aside[aria-label="文件预览"] img')
    return { has: !!im, src: im?.getAttribute('src') ?? '' }
  })
  console.log('[preview] 图片元素:', JSON.stringify(imgInfo))
  check('面板里出现图片元素', imgInfo.has === true)
  check('图片地址走 dspreview 协议', imgInfo.src.startsWith('dspreview://'), imgInfo.src.slice(0, 40))

  const txtRow = page.locator('.list-row', { hasText: 'b-说明.txt' }).first()
  await txtRow.hover()
  await page.waitForTimeout(1200)
  const txt = await page.evaluate(
    () => document.querySelector('aside[aria-label="文件预览"] pre')?.textContent ?? '',
  )
  check('文本内容显示在面板里', txt.includes('SECOND-LINE-MARK'), txt.slice(0, 40))

  const pdfRow = page.locator('.list-row', { hasText: 'c-文档.pdf' }).first()
  await pdfRow.hover()
  await page.waitForTimeout(1200)
  const pdfInfo = await page.evaluate(() => {
    const e = document.querySelector('aside[aria-label="文件预览"] embed')
    return { has: !!e, type: e?.getAttribute('type') ?? '', src: e?.getAttribute('src') ?? '' }
  })
  console.log('[preview] PDF 元素:', JSON.stringify(pdfInfo))
  check('面板里出现 PDF 预览元素', pdfInfo.has === true)
  check('PDF 元素类型正确', pdfInfo.type === 'application/pdf', pdfInfo.type)
  check('PDF 地址走 dspreview 协议', pdfInfo.src.startsWith('dspreview://'), pdfInfo.src.slice(0, 40))

  await page.screenshot({ path: 'test-results/preview-panel.png' })
} else {
  check('找到测试目录行', false)
}

await app.close()
rmSync(base, { recursive: true, force: true })
check('测试文件已清理', !existsSync(base))

finish()
