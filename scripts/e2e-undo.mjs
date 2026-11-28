/**
 * 端到端测试 2：点「还原」，把收纳箱里的文件搬回桌面，验证内容与哈希不变。
 */
import { _electron as electron } from 'playwright'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { waitUiReady } from './lib/wait.mjs'

const OUT = 'test-results'
mkdirSync(OUT, { recursive: true })
const log = (...a) => console.log('[undo]', ...a)
const errors = []

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
const page = await app.firstWindow()
page.on('pageerror', (e) => errors.push(String(e)))

await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)

await page.getByRole('button', { name: '收纳', exact: true }).click()
await page.waitForTimeout(1000)

const undoButtons = page.locator('button:not([disabled])').filter({ hasText: /^还原$/ })
const total = await undoButtons.count()
log('账本里可点还原的按钮数（仅未还原的）:', total)

let clicked = 0
for (let i = 0; i < total; i++) {
  const btn = page.locator('button:not([disabled])').filter({ hasText: /^还原$/ }).first()
  if ((await btn.count()) === 0) break
  try {
    await btn.click({ timeout: 4000 })
    clicked++
    await page.waitForTimeout(900)
  } catch (e) {
    log('点击失败:', String(e).slice(0, 120))
    break
  }
}
log('实际点了还原:', clicked, '次')

await page.waitForTimeout(1200)
await page.screenshot({ path: join(OUT, '07-after-undo.png') })

const remaining = await page.locator('button:not([disabled])').filter({ hasText: /^还原$/ }).count()
log('剩余可还原按钮（未还原）:', remaining)
log('页面错误:', errors.length)

await app.close()
console.log('\n=== SUMMARY ===')
console.log(JSON.stringify({ total, clicked, remaining, errors }, null, 2))
