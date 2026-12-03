// 验证：在最下面一行图标上真右键，量菜单矩形是否完整落在窗口内。
import { chromium } from 'playwright'
import { join } from 'node:path'

const OUT = join(process.env['USERPROFILE'] ?? '.', 'Desktop', '0.1.96-右键菜单修复验证.png')

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222')
let page
for (const c of browser.contexts()) {
  for (const p of c.pages()) {
    const t = await p.title().catch(() => '')
    if (t.includes('桌面工作站') && !t.includes('小窗')) page = p
  }
}
if (!page) throw new Error('找不到主窗口')

await page.getByText('收纳文件夹').first().click().catch(() => {})
await page.waitForTimeout(600)
await page.getByRole('button', { name: '图标' }).first().click().catch(() => {})
await page.waitForTimeout(600)

const vp = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }))
console.log('视口', JSON.stringify(vp))

await page.mouse.move(vp.w / 2, vp.h / 2)
await page.mouse.wheel(0, 5000)
await page.waitForTimeout(800)

const hit = await page.evaluate(() => {
  const els = [...document.querySelectorAll('[title]')].filter((el) => {
    const t = el.getAttribute('title') ?? ''
    if (!t.includes('\\')) return false
    const r = el.getBoundingClientRect()
    return r.width > 50 && r.height > 50 && r.top > 90 && r.bottom < innerHeight
  })
  if (!els.length) return null
  const el = els.sort((a, b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom)[0]
  const r = el.getBoundingClientRect()
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), name: el.getAttribute('title') }
})
if (!hit) throw new Error('没找到可右键的图标')
console.log('目标', JSON.stringify(hit))

await page.mouse.click(hit.x, hit.y, { button: 'right' })
await page.waitForTimeout(700)

const menu = page.locator('[role="menu"]').last()
const box = (await menu.count()) ? await menu.boundingBox() : null
if (!box) throw new Error('右键没有弹出菜单')

const bottom = Math.round(box.y + box.height)
const items = await menu.locator('.menu-item, button').count()
console.log('菜单', JSON.stringify({ x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.width), h: Math.round(box.height) }))
console.log('菜单底部', bottom, '窗口高', vp.h, '菜单项数', items)

const ok = bottom <= vp.h + 0.5 && box.y >= -0.5
console.log(ok ? 'PASS 菜单完整在窗口内' : 'FAIL 菜单仍被裁掉')

await page.screenshot({ path: OUT })
console.log('截图', OUT)
await browser.close()
if (!ok) process.exitCode = 1
