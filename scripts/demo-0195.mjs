// 0.1.95 演示脚本：走一遍「重装后选择 → 新手引导 → 主界面」，每步截图留证。
import { chromium } from 'playwright'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

const OUT = join(process.env['USERPROFILE'] ?? '.', 'Desktop', '0.1.95-演示截图')
mkdirSync(OUT, { recursive: true })

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222')
const ctxs = browser.contexts()
let page
for (const c of ctxs) for (const p of c.pages()) {
  const t = await p.title().catch(() => '')
  console.log('page:', t, p.url())
  if (t.includes('桌面工作站')) page = p
}
if (!page) for (const c of ctxs) for (const p of c.pages()) { if ((await p.locator('body').innerText().catch(()=>'')).includes('重新安装好了')) page = p }
if (!page) throw new Error('找不到主窗口页面')

const shot = async (name) => {
  const f = join(OUT, name + '.png')
  await page.screenshot({ path: f })
  console.log('shot:', f)
}

await page.waitForTimeout(1200)
const body0 = await page.locator('body').innerText()
console.log('欢迎框:', body0.includes('重新安装好了') ? '是' : '否')
await shot('1-重装后询问')

// 选「沿用上次的使用习惯」
const keep = page.getByText('沿用上次的使用习惯').first()
if (await keep.count()) {
  await keep.click()
  console.log('已点击：沿用上次的使用习惯')
} else {
  console.log('未找到沿用按钮，当前正文：', body0.slice(0, 200))
}
await page.waitForTimeout(1500)
await shot('2-沿用后的第一个界面')

// 走新手引导
for (let i = 1; i <= 10; i += 1) {
  const txt = await page.locator('body').innerText()
  if (!txt.includes('下一步') && !txt.includes('开始使用')) break
  await shot(`3-引导第${i}步`)
  const next = page.getByRole('button', { name: /下一步|开始使用|完成/ }).first()
  if (!(await next.count())) break
  await next.click({ timeout: 5000 }).catch((e) => console.log('点击失败', e.message))
  await page.waitForTimeout(700)
}
await page.waitForTimeout(800)
await shot('4-引导结束后的主界面')
const stats = await page.evaluate(() => ({
  theme: document.documentElement.dataset.theme ?? '',
  w: window.innerWidth,
  h: window.innerHeight,
}))
console.log('主界面:', JSON.stringify(stats))
await browser.close()
console.log('done', OUT)
