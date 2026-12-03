// 渲染官网并截图（桌面首屏 / 整页 / 手机）
import { chromium } from 'playwright'
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

const OUT = join(process.env['USERPROFILE'] ?? '.', 'Desktop', '官网预览')
mkdirSync(OUT, { recursive: true })
const url = 'file:///' + resolve('site/index.html').replace(/\\/g, '/')

const browser = await chromium.launch()
try {
  // 桌面首屏
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 })
  await page.goto(url, { waitUntil: 'load' })
  await page.waitForTimeout(900)
  await page.screenshot({ path: join(OUT, '1-首屏.png') })
  console.log('首屏 ok')

  // 整页
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.waitForTimeout(300)
  await page.screenshot({ path: join(OUT, '2-整页.png'), fullPage: true })
  console.log('整页 ok')

  // 深色段 + 下载段
  await page.locator('#principles').scrollIntoViewIfNeeded()
  await page.waitForTimeout(900)
  await page.screenshot({ path: join(OUT, '3-原则段.png') })
  await page.locator('#download').scrollIntoViewIfNeeded()
  await page.waitForTimeout(900)
  await page.screenshot({ path: join(OUT, '4-下载段.png') })
  console.log('分段 ok')

  // 手机
  const m = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })
  await m.goto(url, { waitUntil: 'load' })
  await m.waitForTimeout(700)
  await m.screenshot({ path: join(OUT, '5-手机首屏.png') })
  console.log('手机 ok')

  // 基本自检：没有横向滚动条、关键文案在
  const check = await page.evaluate(() => ({
    overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
    hasH1: !!document.querySelector('h1'),
    imgs: [...document.images].map((i) => ({ src: i.getAttribute('src'), ok: i.naturalWidth > 0 })),
  }))
  console.log('自检:', JSON.stringify(check))
} finally {
  await browser.close()
}
console.log('输出目录:', OUT)
