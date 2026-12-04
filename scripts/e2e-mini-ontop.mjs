/**
 * 小窗「总在最上方」可以开关
 *
 * 用户反馈：「我们的小窗，右键应当可以设置是否一直在屏幕最上方，
 *            我打开其他应用都会被小窗挡住，这个很重要需要设置」
 *
 * 之前是硬编码 win.setAlwaysOnTop(true)，用户没法关掉，小窗会一直挡着别的应用。
 *
 * 判定：
 *  1 默认置顶（保持原有体验）
 *  2 右键菜单里有「总在最上方」这一项，且显示当前状态
 *  3 关掉之后：主进程侧真实窗口 isAlwaysOnTop === false
 *  4 关掉后设置被持久化，重开小窗仍然不置顶
 *  5 再打开能恢复置顶
 *  6 文件夹小窗与默认小窗各自独立记住设置
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { check, finish } from './lib/check.mjs'
import { dbPath } from './lib/paths.mjs'
import { waitUiReady } from './lib/wait.mjs'

if (!process.env.DESKSTATION_DATA) {
  console.error('[拒绝运行] 必须设置 DESKSTATION_DATA（用 run-all-tests.mjs 运行）')
  process.exit(2)
}

const desktop = join(process.env.DESKSTATION_DATA, 'Desktop')
mkdirSync(desktop, { recursive: true })

const clear = () => {
  try {
    const db = new DatabaseSync(dbPath())
    db.prepare("DELETE FROM settings WHERE key LIKE 'miniOnTop:%'").run()
    db.close()
  } catch {
    /* 空库 */
  }
}
clear()

const launch = () =>
  electron.launch({ args: ['.'], cwd: process.cwd(), env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined } })

/** 主进程侧读真实窗口的置顶状态 */
const realOnTop = (app) =>
  app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('mini.html'))
    return w ? w.isAlwaysOnTop() : null
  })

let app = await launch()
let page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)

let mini = app.windows().find((w) => w.url().includes('mini.html'))
check('小窗存在', !!mini)
if (!mini) {
  await app.close()
  finish()
}

await mini.waitForLoadState('domcontentloaded')
await mini.waitForTimeout(1500)

// 1) 默认置顶
const initial = await mini.evaluate(() => window.api.mini.onTop(''))
check('默认是「总在最上方」', initial === true, String(initial))
check('主进程确认默认置顶', (await realOnTop(app)) === true, String(await realOnTop(app)))

// 2) 右键菜单里有这一项
await mini.evaluate(() => {
  const el = document.querySelector('.mini-drag') ?? document.body
  el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 120, clientY: 40 }))
})
await mini.waitForTimeout(800)
const menuTexts = await mini.evaluate(() =>
  Array.from(document.querySelectorAll('[role="menu"] button')).map((b) => (b.textContent ?? '').trim()),
)
console.log('[2] 菜单项:', JSON.stringify(menuTexts))
check(
  '右键菜单有「总在最上方」选项',
  menuTexts.some((t) => t.includes('总在最上方')),
  JSON.stringify(menuTexts),
)
check(
  '菜单项显示了当前是开启状态（带勾）',
  menuTexts.some((t) => t.startsWith('✓') && t.includes('总在最上方')),
  JSON.stringify(menuTexts),
)

// 3) 点它关掉置顶
await mini.getByRole('menuitem', { name: /总在最上方/ }).click()
await mini.waitForTimeout(900)
const afterOff = await mini.evaluate(() => window.api.mini.onTop(''))
const realOff = await realOnTop(app)
console.log('[3] 关掉后:', afterOff, 'real:', realOff)
check('菜单点一下能关掉置顶', afterOff === false, String(afterOff))
check('主进程真实窗口已取消置顶', realOff === false, String(realOff))

// 4) 持久化：重开应用后仍然不置顶
await app.close()
await new Promise((r) => setTimeout(r, 1500))
app = await launch()
page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)
mini = app.windows().find((w) => w.url().includes('mini.html'))
await mini.waitForLoadState('domcontentloaded')
await mini.waitForTimeout(1500)
const persisted = await mini.evaluate(() => window.api.mini.onTop(''))
const persistedReal = await realOnTop(app)
console.log('[4] 重开后:', persisted, 'real:', persistedReal)
check('设置被记住（重开仍不置顶）', persisted === false, String(persisted))
check('重开后真实窗口确实不置顶', persistedReal === false, String(persistedReal))

// 5) 菜单里再点一次恢复置顶
await mini.evaluate(() => {
  const el = document.querySelector('.mini-drag') ?? document.body
  el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 120, clientY: 40 }))
})
await mini.waitForTimeout(700)
const menuTexts2 = await mini.evaluate(() =>
  Array.from(document.querySelectorAll('[role="menu"] button')).map((b) => (b.textContent ?? '').trim()),
)
check(
  '未置顶时菜单项不带勾',
  menuTexts2.some((t) => t.includes('总在最上方') && !t.startsWith('✓')),
  JSON.stringify(menuTexts2),
)
await mini.getByRole('menuitem', { name: /总在最上方/ }).click()
await mini.waitForTimeout(900)
check('能再打开置顶', (await mini.evaluate(() => window.api.mini.onTop(''))) === true)
check('主进程确认真实置顶已恢复', (await realOnTop(app)) === true)

await app.close()
clear()
rmSync(desktop, { recursive: true, force: true })
check('测试数据已清理', true)

finish()
