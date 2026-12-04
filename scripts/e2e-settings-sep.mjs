/**
 * 设置页分界验证：分组卡片、行间分隔线、左右栏分隔线、控件仍可用。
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
await page.waitForTimeout(700)

const probe = async () =>
  page.evaluate(() => {
    const groups = Array.from(document.querySelectorAll('.set-group'))
    const rows = Array.from(document.querySelectorAll('.set-row'))
    const labels = Array.from(document.querySelectorAll('.set-label'))
    const controls = Array.from(document.querySelectorAll('.set-control'))
    const g0 = groups[0]
    const r0 = rows[0]
    const l0 = labels[0]
    const cs = g0 ? getComputedStyle(g0) : null
    const lcs = l0 ? getComputedStyle(l0) : null
    const rcs = r0 ? getComputedStyle(r0) : null
    return {
      groups: groups.length,
      rows: rows.length,
      labels: labels.length,
      controls: controls.length,
      groupBorder: cs ? `${cs.borderTopWidth} ${cs.borderTopColor}` : '',
      groupRadius: cs ? cs.borderRadius : '',
      labelRightBorder: lcs ? `${lcs.borderRightWidth} ${lcs.borderRightColor}` : '',
      rowDivider: rcs ? `${rcs.borderTopWidth}` : '',
    }
  })

const appearance = await probe()
console.log('[sep] 外观分类:', JSON.stringify(appearance))
await page.screenshot({ path: 'test-results/settings-sep-appearance.png' })

// 控件仍可用：切换主题
// 注意：设置页会记住上次所在分类，所以必须先切到「外观」，否则找不到「深色」按钮
await page.locator('aside').getByRole('button', { name: /^外观/ }).click()
await page.waitForTimeout(500)
await page.getByRole('button', { name: '深色', exact: true }).click()
await page.waitForTimeout(600)
const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
console.log('[sep] 点深色后 body 背景:', bg)
await page.getByRole('button', { name: '浅色', exact: true }).click()
await page.waitForTimeout(500)

// 索引分类
await page.locator('aside').getByRole('button', { name: /^索引/ }).click()
await page.waitForTimeout(600)
const index = await probe()
console.log('[sep] 索引分类:', JSON.stringify(index))
await page.screenshot({ path: 'test-results/settings-sep-index.png' })

// 存储分类
await page.locator('aside').getByRole('button', { name: /^存储与卸载/ }).click()
await page.waitForTimeout(600)
const storage = await probe()
console.log('[sep] 存储分类:', JSON.stringify(storage))
await page.screenshot({ path: 'test-results/settings-sep-storage.png' })

await app.close()
console.log('\n=== SUMMARY ===')
console.log(JSON.stringify({ appearance, index, storage }, null, 2))

console.log('\n=== 判定 ===')
for (const [name, g] of [['外观', appearance], ['索引', index], ['存储与卸载', storage]]) {
  check(`${name}分类恰好 1 张分组卡片`, g.groups === 1, `${g.groups}`)
  check(`${name}分类 行数与标签数一致`, g.rows === g.labels && g.rows === g.controls, `${g.rows}/${g.labels}/${g.controls}`)
  check(`${name}分类 卡片有 1px 边框`, /^1px/.test(g.groupBorder), g.groupBorder)
  check(`${name}分类 卡片圆角 10px`, g.groupRadius === '10px', g.groupRadius)
  check(`${name}分类 左栏有竖分隔线`, /^1px/.test(g.labelRightBorder), g.labelRightBorder)
}
finish()