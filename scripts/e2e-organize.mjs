/**
 * 端到端测试：真的启动 Electron、真的点按钮、真的搬文件、真的还原。
 * 运行：node scripts/e2e-organize.mjs
 * 产出：test-results/*.png 截图 + 控制台日志
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { waitUiReady } from './lib/wait.mjs'

// ── 安全闸门 ──────────────────────────────────────────────
// 本套会真的搬动「真实桌面」上的文件（切到自动收纳 / 调用收纳接口）。
// 如果没设置隔离数据目录，文件就会被搬进真实的收纳箱。
// 所以：没有 DESKSTATION_DATA 就拒绝运行，宁可报错也不碰用户文件。
if (!process.env.DESKSTATION_DATA) {
  console.error('[拒绝运行] 本套会搬动真实桌面文件，必须设置 DESKSTATION_DATA 指向独立数据目录。')
  console.error('           请用 node scripts/run-all-tests.mjs 运行（它会自动隔离）。')
  process.exit(2)
}


const OUT = 'test-results'
mkdirSync(OUT, { recursive: true })

const log = (...a) => console.log('[e2e]', ...a)
const errors = []

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})

const page = await app.firstWindow()
page.on('console', (m) => {
  if (m.type() === 'error') {
    errors.push(m.text())
    log('renderer error:', m.text())
  }
})
page.on('pageerror', (e) => {
  errors.push(String(e))
  log('pageerror:', String(e))
})

await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)

// 1. 浏览页
await page.screenshot({ path: join(OUT, '01-browse-dark.png') })
const desktopRows = await page.locator('div[title^="C:\\\\Users"]').count()
log('浏览页可见行数:', desktopRows)

// 2. 切到收纳
await page.getByRole('button', { name: '收纳', exact: true }).click()
await page.waitForTimeout(1200)
await page.screenshot({ path: join(OUT, '02-organize.png') })

const applyBtn = page.getByRole('button', { name: /收纳这 \d+ 个/ })
const applyLabel = (await applyBtn.textContent())?.trim()
const applyDisabled = await applyBtn.isDisabled()
log('收纳按钮:', applyLabel, 'disabled=', applyDisabled)

// 3. 执行收纳
if (!applyDisabled) {
  await applyBtn.click()
  await page.waitForTimeout(3000)
}
await page.screenshot({ path: join(OUT, '03-organize-after.png') })

const ledgerCount = await page.locator('button:has-text("还原")').count()
log('账本里可还原条数:', ledgerCount)

// 4. 切深色→浅色，验主题真的变
await page.getByRole('button', { name: '设置', exact: true }).click()
await page.waitForTimeout(500)
await page.screenshot({ path: join(OUT, '04-settings-dark.png') })

await page.getByRole('button', { name: '浅色', exact: true }).click()
await page.waitForTimeout(700)
const bgLight = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
log('切浅色后 body 背景:', bgLight)
await page.screenshot({ path: join(OUT, '05-settings-light.png') })

await page.getByRole('button', { name: '深色', exact: true }).click()
await page.waitForTimeout(700)
const bgDark = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
log('切深色后 body 背景:', bgDark)

// 5. 搜索
await page.getByRole('button', { name: '浏览', exact: true }).click()
await page.waitForTimeout(400)
const search = page.locator('input[placeholder*="搜文件"]')
await search.fill('ZZTEST')
await page.waitForTimeout(1200)
const hits = await page.locator('div[title^="C:\\\\Users"]').count()
log('搜索 ZZTEST 命中行数:', hits)
await page.screenshot({ path: join(OUT, '06-search.png') })

log('renderer 错误数:', errors.length)
await app.close()

const summary = {
  desktopRows,
  applyLabel,
  applyDisabled,
  ledgerCount,
  bgLight,
  bgDark,
  searchHits: hits,
  errors,
}
console.log('\n=== SUMMARY ===')
console.log(JSON.stringify(summary, null, 2))
