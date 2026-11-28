/**
 * 验证「清空并重建」：二次点击确认、只清索引、按当前范围重建。
 */
import { _electron as electron } from 'playwright'
import { check, finish } from './lib/check.mjs'
import { waitUiReady } from './lib/wait.mjs'

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
const page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)

await page.getByRole('button', { name: '设置', exact: true }).click()
await page.waitForTimeout(400)
await page.locator('aside').getByRole('button', { name: /^索引/ }).click()
await page.waitForTimeout(600)

const before = await page.evaluate(() => window.api.index.count())
const scope = await page.evaluate(() => window.api.settings.get().then((s) => s.indexScope))
console.log('[reset] 重建前条数:', before.toLocaleString(), '| 当前范围:', scope)

const btn = page.getByRole('button', { name: /清空并重建/ })
await btn.click()
await page.waitForTimeout(300)
const armedLabel = await page.getByRole('button', { name: /再点一次确认清空/ }).textContent()
console.log('[reset] 第一次点击后按钮变为:', (armedLabel || '').trim())

await page.getByRole('button', { name: /再点一次确认清空/ }).click()
await waitUiReady(page)

// 等重建完成
const t0 = Date.now()
for (;;) {
  const st = await page.evaluate(() => window.api.index.state())
  if (st.phase === 'ready' || st.phase === 'error') break
  if (Date.now() - t0 > 300000) break
  await page.waitForTimeout(400)
}
const elapsed = Date.now() - t0
const after = await page.evaluate(() => window.api.index.count())
const stats = await page.evaluate(() => window.api.index.stats())
console.log('[reset] 重建完成，耗时', (elapsed / 1000).toFixed(1), 's')
console.log('[reset] 重建后条数:', after.toLocaleString(), '| 目录台账:', stats.dirs.toLocaleString())

// 抽查：常用目录里的东西还在，系统目录里的没了
const pdfHit = await page.evaluate(() => window.api.search('pdf').then((r) => r.length))
const desktopHit = await page.evaluate(() => window.api.search('桌面恢复说明').then((r) => r.length))
console.log('[reset] 搜索 pdf 命中:', pdfHit, '| 搜索桌面文件命中:', desktopHit)

await page.screenshot({ path: 'test-results/settings-after-reset.png' })
await app.close()

console.log('\n=== SUMMARY ===')
console.log(JSON.stringify({ before, after, dirs: stats.dirs, rebuildSeconds: +(elapsed / 1000).toFixed(1), pdfHit, desktopHit }, null, 2))

console.log('\n=== 判定 ===')
check('清空前库里有内容（>1000）', before > 1000, `${before}`)
check('重建后有内容（不是空库）', after > 100, `${after}`)
// 「清空并重建」的契约是：按当前索引范围重建，条目数应与清空前相近（不是变少）。
// 之前这条写成「必须减少到 1/3」是错的——那只在历史整盘扫描残留 53 万条时才成立。
const drift = before > 0 ? Math.abs(after - before) / before : 1
check('重建后条目数与清空前相近（±25%）', drift <= 0.25, `${before} -> ${after}，偏差 ${(drift * 100).toFixed(1)}%`)
check('目录台账已建立', stats.dirs > 100, `${stats.dirs}`)
check('重建耗时 < 60 秒', elapsed / 1000 < 60, `${(elapsed / 1000).toFixed(1)}s`)
check('重建后搜索仍可用（pdf 命中 > 0）', pdfHit > 0, `${pdfHit}`)
check('重建后能搜到桌面文件', desktopHit > 0, `${desktopHit}`)
finish()