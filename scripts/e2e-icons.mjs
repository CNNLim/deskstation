/**
 * 系统真实图标验证：
 *  - 行内出现 <img src="data:image/png...">
 *  - 同目录里多个 .lnk 的图标互不相同（这正是「分不出来」的症结）
 *  - 取不到图标时不出现空白（回退到扩展名徽章）
 */
import { _electron as electron } from 'playwright'
import { waitUiReady } from './lib/wait.mjs'

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
const page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)

// 用「示例项目」目录：里面有 3 个 .lnk，正是用户截图里分不清的那些
await page.locator('aside').getByRole('button', { name: '示例项目', exact: false }).first().click()
await page.waitForTimeout(2500)

const info = await page.evaluate(() => {
  const imgs = Array.from(document.querySelectorAll('img'))
    .filter((i) => i.src.startsWith('data:image'))
    .map((i) => ({ src: i.src, w: i.width, h: i.height }))
  return {
    totalImgs: imgs.length,
    distinctSrc: new Set(imgs.map((i) => i.src)).size,
    sizes: imgs.slice(0, 5).map((i) => `${i.w}x${i.h}`),
    text: document.body.innerText.slice(0, 400),
  }
})
console.log('[icons] 行内真实图标数:', info.totalImgs, '| 去重后:', info.distinctSrc)
console.log('[icons] 图标尺寸样本:', JSON.stringify(info.sizes))
await page.screenshot({ path: 'test-results/icons-list.png' })

// 图标视图也一样
await page.getByRole('button', { name: '图标', exact: true }).click()
await page.waitForTimeout(2500)
const iconView = await page.evaluate(() => {
  const imgs = Array.from(document.querySelectorAll('img')).filter((i) => i.src.startsWith('data:image'))
  return { count: imgs.length, distinct: new Set(imgs.map((i) => i.src)).size }
})
console.log('[icons] 图标视图:', JSON.stringify(iconView))
await page.screenshot({ path: 'test-results/icons-grid.png' })

// 左侧桌面清单里的图标
await page.locator('aside').getByRole('button', { name: /^桌面/ }).first().click()
await page.waitForTimeout(2000)
const sideIcons = await page.evaluate(() => {
  const aside = document.querySelector('aside')
  if (!aside) return 0
  return Array.from(aside.querySelectorAll('img')).filter((i) => i.src.startsWith('data:image')).length
})
console.log('[icons] 左栏桌面清单图标数:', sideIcons)

// 直接验证 3 个 lnk 的图标是否互不相同
const lnkIcons = await page.evaluate(async () => {
  const paths = ['C:\\Users\\<用户名>\\Desktop\\示例项目']
  const list = await window.api.listDir(paths[0])
  const lnks = list.filter((f) => f.ext === '.lnk').map((f) => f.path)
  const icons = await window.api.icons(lnks, 'normal')
  const srcs = lnks.map((p) => icons[p] || '')
  return {
    lnkCount: lnks.length,
    gotIcons: srcs.filter(Boolean).length,
    distinct: new Set(srcs.filter(Boolean)).size,
    names: lnks.map((p) => p.split('\\').pop()),
  }
})
console.log('[icons] 快捷方式:', JSON.stringify(lnkIcons))

await app.close()
console.log('\n=== SUMMARY ===')
console.log(
  JSON.stringify(
    {
      rowIcons: info.totalImgs,
      distinctRowIcons: info.distinctSrc,
      iconViewCount: iconView.count,
      sidebarIcons: sideIcons,
      lnkCount: lnkIcons.lnkCount,
      lnkGotIcons: lnkIcons.gotIcons,
      lnkDistinct: lnkIcons.distinct,
      lnkNames: lnkIcons.names,
    },
    null,
    2,
  ),
)
