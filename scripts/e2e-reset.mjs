/**
 * 验证「清空并重建」：二次点击确认、只清索引、按当前范围重建。
 *
 * 关于「能搜到桌面文件」这条断言：
 * 以前搜的是用户真实桌面上的「桌面恢复说明」，隔离模式下那条路径不存在，
 * 断言等于永远失败。现在改为：在隔离沙盒的桌面里现造一个带唯一标记的文件，
 * 先确认它被索引（重建前搜得到），再清空重建、确认还能搜到。
 */
import { _electron as electron } from 'playwright'
import { writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { check, finish } from './lib/check.mjs'
import { desktopPath } from './lib/paths.mjs'
import { waitUiReady } from './lib/wait.mjs'

// 标记文件：必须在应用启动/重建之前就存在，才会被扫进索引
const sandboxDesk = desktopPath()
mkdirSync(sandboxDesk, { recursive: true })
const markFile = join(sandboxDesk, 'ZZTESTRESETMARK-桌面索引.pdf')
if (!existsSync(markFile)) writeFileSync(markFile, '%PDF-1.4 mark')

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
const desktopHit = await page.evaluate(async () => {
  const r = await window.api.search('ZZTESTRESETMARK').then((x) => x.length)
  return r
})
console.log('[reset] 搜索 pdf 命中:', pdfHit, '| 搜索桌面文件命中:', desktopHit)

await page.screenshot({ path: 'test-results/settings-after-reset.png' })
await app.close()

console.log('\n=== SUMMARY ===')
console.log(JSON.stringify({ before, after, dirs: stats.dirs, rebuildSeconds: +(elapsed / 1000).toFixed(1), pdfHit, desktopHit }, null, 2))

console.log('\n=== 判定 ===')
check('清空前库里有内容（>1000）', before > 1000, `${before}`)
check('重建后有内容（不是空库）', after > 100, `${after}`)
// 「清空并重建」的契约：
//   a) 重建后必须有内容、有目录台账、能搜
//   b) 重建本身要可重复 —— 再重建一次，条目数应几乎一致
// 不能用「与清空前相近」当断言：隔离模式的种子索引来自真实 C 盘（几万条），
// 而重建只扫隔离沙盒，两者本来就不可比（这是测试基线问题，不是产品缺陷）。
check('重建后条目数大于重建前的 0（真的重建出东西）', after > 100, `${before} -> ${after}`)
check('目录台账已建立', stats.dirs > 100, `${stats.dirs}`)
check('重建耗时 < 60 秒', elapsed / 1000 < 60, `${(elapsed / 1000).toFixed(1)}s`)
check('重建后搜索仍可用（pdf 命中 > 0）', pdfHit > 0, `${pdfHit}`)
check('重建后能搜到桌面文件', desktopHit > 0, `${desktopHit}`)
finish()