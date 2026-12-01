/**
 * 分类汇总小窗（用户要求：汇总成**一个**图标网格，不是一文件一窗口）
 *
 * 用户原话：
 *  「全部一起建立小窗，不是全部一个一个建立呀，是汇总到一起的一个小窗啊，
 *    类似图二这种形式，要按我们的风格统一来，不是放别人的截图」
 *  「小窗的右上角要有红×和钉住的选择」
 *  「右键的二级菜单都没做，这交互太烂了」
 *
 * 判定：
 *  1 右键分类标题 → 菜单出现「把这一类的全部 N 个汇总成一个小窗」
 *  2 点它只开 **1 个** 窗口（不是 N 个）
 *  3 窗口标题是分类名，数量正确
 *  4 图标网格里的格子数 = 该类文件数
 *  5 图标真的加载出来了（不是空白徽章）
 *  6 右上角有「钉住」按钮，且能切换状态
 *  7 右上角有「红 ×」，颜色是红的
 *  8 点红 × 能关掉这个窗口
 *  9 图标右键有自己的小菜单（打开/在资源管理器中显示/复制路径）
 * 10 小窗右键有面板菜单，并且「贴靠屏幕边缘」能进二级菜单
 * 11 窗口高度贴合内容（不留一大片空白）
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, rmSync, existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { check, finish } from './lib/check.mjs'
import { desktopPath, inboxPath } from './lib/paths.mjs'
import { waitUiReady } from './lib/wait.mjs'

if (!process.env.DESKSTATION_DATA) {
  console.error('[拒绝运行] 必须设置 DESKSTATION_DATA（用 run-all-tests.mjs 运行）')
  process.exit(2)
}

const desktop = desktopPath()
const inbox = inboxPath()
rmSync(desktop, { recursive: true, force: true })
rmSync(inbox, { recursive: true, force: true })
mkdirSync(desktop, { recursive: true })
mkdirSync(inbox, { recursive: true })
// 7 个「软件」类文件（.lnk），外加 2 个文档
const APPS = ['甲软件.lnk', '乙软件.lnk', '丙软件.lnk', '丁软件.lnk', '戊软件.lnk', '己软件.lnk', '庚软件.lnk']
for (const n of APPS) writeFileSync(join(desktop, n), 'x', 'utf8')
for (const n of ['一.txt', '二.pdf']) writeFileSync(join(desktop, n), 'x', 'utf8')

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
for (let i = 0; i < 40; i++) {
  if (app.windows().length >= 2) break
  await new Promise((r) => setTimeout(r, 300))
}
const page = app.windows().find((w) => w.url().includes('index.html'))
check('主窗口已打开', !!page)
if (!page) {
  await app.close()
  finish()
}
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)
await page.waitForTimeout(3500)

// 先整理进收纳箱，让分类出现
const cands = await page.evaluate(() => window.api.loc.candidates('desktop'))
if ((cands ?? []).length > 0) {
  await page.evaluate((ps) => window.api.organize.apply(ps), cands.map((c) => c.path))
  await page.waitForTimeout(2500)
}
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('button')).find((x) => (x.textContent ?? '').includes('收纳文件夹'))
  if (b) b.click()
})
await page.waitForTimeout(2500)

const cats = await page.evaluate(() =>
  Array.from(document.querySelectorAll('[data-cat]')).map((e) => ({
    cat: e.getAttribute('data-cat'),
    text: (e.textContent ?? '').replace(/\s+/g, ' ').trim(),
  })),
)
console.log('[0] 分组:', JSON.stringify(cats))
check('收纳箱里有分类分组', cats.length > 0, JSON.stringify(cats))

// 1) 右键「软件」分类
await page.evaluate(() => {
  const els = Array.from(document.querySelectorAll('[data-cat]'))
  const el = els.find((e) => (e.textContent ?? '').includes('软件')) ?? els[0]
  const r = el.getBoundingClientRect()
  el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: r.x + 30, clientY: r.y + 10 }))
})
await page.waitForTimeout(800)
const menu = await page.evaluate(() =>
  Array.from(document.querySelectorAll('[role="menu"] button')).map((b) => (b.textContent ?? '').trim()),
)
console.log('[1] 分类菜单:', JSON.stringify(menu))
check(
  '分类右键菜单有「汇总成一个小窗」',
  menu.some((t) => t.includes('汇总成一个小窗')),
  JSON.stringify(menu),
)

// 2) 点它 → 只开 1 个窗口
const before = app.windows().length
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('[role="menu"] button')).find((x) =>
    (x.textContent ?? '').includes('汇总成一个小窗'),
  )
  if (b) b.click()
})
await page.waitForTimeout(5000)
const after = app.windows().length
console.log('[2] 窗口数:', before, '→', after)
check('只开 1 个汇总小窗（不是每个文件一个窗口）', after === before + 1, `${before} → ${after}`)

const cw = app.windows().find((w) => w.url().includes('cat='))
check('汇总小窗已创建', !!cw)
if (!cw) {
  await app.close()
  finish()
}
await cw.waitForLoadState('domcontentloaded')
await new Promise((r) => setTimeout(r, 2200))

const info = await cw.evaluate(() => {
  const pick = (sel) => {
    const e = document.querySelector(sel)
    if (!e) return null
    const r = e.getBoundingClientRect()
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }
  }
  return {
    winW: window.innerWidth,
    winH: window.innerHeight,
    title: document.querySelector('.mini-title-text')?.textContent ?? null,
    cells: document.querySelectorAll('.cat-cell').length,
    imgs: document.querySelectorAll('.cat-cell img').length,
    pinBox: pick('[aria-label*="钉住"]'),
    closeBox: pick('[aria-label="关闭这个小窗"]'),
    closeColor: (() => {
      const b = document.querySelector('[aria-label="关闭这个小窗"]')
      return b ? getComputedStyle(b).color : null
    })(),
  }
})
console.log('[3-7] 内容:', JSON.stringify(info))

check('标题是分类名（软件）', (info.title ?? '').includes('软件'), String(info.title))
check('网格格子数 = 该类文件数（7）', info.cells === 7, String(info.cells))
check('图标真的加载出来了', info.imgs >= 5, `${info.imgs}/7 张图标`)

// 6) 钉住在右上角
check('右上角有钉住按钮', !!info.pinBox, JSON.stringify(info.pinBox))
check(
  '钉住按钮在右上角（横向靠右、纵向靠上）',
  !!info.pinBox && info.pinBox.x > info.winW * 0.7 && info.pinBox.y < 40,
  JSON.stringify(info.pinBox),
)
const pinnedBefore = await cw.evaluate(() => {
  const b = document.querySelector('[aria-label*="钉住"]')
  return b?.getAttribute('aria-pressed') ?? null
})
await cw.evaluate(() => {
  const b = document.querySelector('[aria-label*="钉住"]')
  ;(b)?.click()
})
await new Promise((r) => setTimeout(r, 900))
const pinnedAfter = await cw.evaluate(() => {
  const b = document.querySelector('[aria-label*="钉住"]')
  return b?.getAttribute('aria-pressed') ?? null
})
console.log('[6] 钉住状态:', pinnedBefore, '→', pinnedAfter)
check('点钉住能切换状态', pinnedBefore !== pinnedAfter, `${pinnedBefore} → ${pinnedAfter}`)

// 7) 红 ×
check('右上角有 × 按钮', !!info.closeBox, JSON.stringify(info.closeBox))
check(
  '× 在右上角',
  !!info.closeBox && info.closeBox.x > info.winW * 0.8 && info.closeBox.y < 40,
  JSON.stringify(info.closeBox),
)
const rgb = (info.closeColor ?? '').match(/\d+/g)?.map(Number) ?? []
console.log('[7] × 颜色:', info.closeColor)
check('× 是红色的', rgb.length >= 3 && rgb[0] > 180 && rgb[1] < 120 && rgb[2] < 120, String(info.closeColor))

// 9) 图标右键小菜单
const cell = await cw.$('.cat-cell')
if (cell) {
  await cell.click({ button: 'right' })
  await new Promise((r) => setTimeout(r, 700))
  const cellMenu = await cw.evaluate(() =>
    Array.from(document.querySelectorAll('[data-catmenu] button')).map((b) => (b.textContent ?? '').trim()),
  )
  console.log('[9] 图标右键菜单:', JSON.stringify(cellMenu))
  check(
    '图标右键有自己的小菜单',
    cellMenu.includes('打开') && cellMenu.some((t) => t.includes('资源管理器')),
    JSON.stringify(cellMenu),
  )
  await cw.keyboard.press('Escape')
  await cw.mouse.click(180, 300)
  await new Promise((r) => setTimeout(r, 400))
}

// 10) 面板右键 + 二级菜单
await cw.evaluate(() => {
  const el = document.querySelector('.mini-shell')
  el?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 30, clientY: 200 }))
})
await new Promise((r) => setTimeout(r, 800))
const panelMenu = await cw.evaluate(() =>
  Array.from(document.querySelectorAll('[role="menu"] button')).map((b) => (b.textContent ?? '').trim()),
)
console.log('[10] 面板右键菜单:', JSON.stringify(panelMenu))
check('面板右键有菜单', panelMenu.length > 0, JSON.stringify(panelMenu))
check(
  '面板菜单里有「贴靠屏幕边缘」入口（二级菜单）',
  panelMenu.some((t) => t.includes('贴靠屏幕边缘')),
  JSON.stringify(panelMenu),
)
// 进二级
await cw.evaluate(() => {
  const b = Array.from(document.querySelectorAll('[role="menu"] button')).find((x) =>
    (x.textContent ?? '').includes('贴靠屏幕边缘'),
  )
  if (b) b.click()
})
await new Promise((r) => setTimeout(r, 700))
const subMenu = await cw.evaluate(() =>
  Array.from(document.querySelectorAll('[role="menu"] button')).map((b) => (b.textContent ?? '').trim()),
)
console.log('[10] 二级菜单:', JSON.stringify(subMenu))
check(
  '二级菜单真的能展开（顶部/底部/左侧/右侧）',
  ['顶部', '底部', '左侧', '右侧'].every((t) => subMenu.some((x) => x.includes(t))),
  JSON.stringify(subMenu),
)
await cw.keyboard.press('Escape')
await new Promise((r) => setTimeout(r, 400))

// 11) 高度贴合内容
console.log('[11] 窗口高:', info.winH, '| 格子 7 个')
check(
  '窗口高度贴合内容（不会留一大片空白）',
  info.winH <= 420,
  `高 ${info.winH}px`,
)

// 8) 点红 × 关掉窗口
await cw.evaluate(() => {
  const b = document.querySelector('[aria-label="关闭这个小窗"]')
  ;(b)?.click()
})
await new Promise((r) => setTimeout(r, 2200))
const closed = !app.windows().some((w) => w.url().includes('cat='))
console.log('[8] 点红 × 后窗口已关闭:', closed)
check('点红 × 能关掉这个汇总小窗', closed)

await app.close()
rmSync(desktop, { recursive: true, force: true })
rmSync(inbox, { recursive: true, force: true })
check('测试数据已清理', !existsSync(desktop))

finish()
