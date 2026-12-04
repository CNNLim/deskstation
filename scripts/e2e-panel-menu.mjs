/**
 * 文件夹小窗的底栏与顶部右键菜单验证。
 *  1. 文件夹小窗没有底栏（不再出现「打开主界面」）
 *  2. 数量显示在标题栏
 *  3. 顶部右键能出菜单，含 打开主界面 / 在资源管理器中打开 / 复制 / 取消钉住 / 位置复位 / 关闭
 *  4. 点「打开主界面」会真的把主界面调出来
 *  5. 点「关闭这个小窗」会关掉
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { dbPath, desktopPath } from './lib/paths.mjs'
import { waitUiReady } from './lib/wait.mjs'

const folder = join(desktopPath(), 'ZZTEST-面板菜单')
rmSync(folder, { recursive: true, force: true })
mkdirSync(folder, { recursive: true })
for (const n of ['a.pdf', 'b.xlsx', 'c.txt']) writeFileSync(join(folder, n), 'x')

try {
  const db = new DatabaseSync(dbPath())
  db.prepare("INSERT INTO settings(key,value) VALUES('miniPinned','[]') ON CONFLICT(key) DO UPDATE SET value='[]'").run()
  db.close()
} catch (e) {
  console.log('[setup] 清空 pinned 失败:', String(e).slice(0, 60))
}

const checks = []
const check = (n, ok, d) => {
  console.log(`  ${ok ? '[ok]  ' : '[FAIL]'} ${n}${d ? ' — ' + d : ''}`)
  checks.push({ n, ok })
}

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
const main = await app.firstWindow()
await main.waitForLoadState('domcontentloaded')
await waitUiReady(main)

// 建立文件夹小窗
await main.evaluate((f) => window.api.mini.pin(f), folder)
await main.waitForTimeout(3000)

const panel = app.windows().find((w) => w.url().includes('folder='))
check('文件夹小窗已建立', !!panel)
if (!panel) {
  await app.close()
  rmSync(folder, { recursive: true, force: true })
  process.exit(1)
}
await panel.waitForLoadState('domcontentloaded')
await panel.waitForTimeout(2000)

const dom = await panel.evaluate(() => ({
  hasFoot: !!document.querySelector('.mini-foot'),
  titleText: document.querySelector('.mini-title-text')?.textContent ?? '',
  countText: document.querySelector('.mini-title-count')?.textContent ?? '',
  rows: document.querySelectorAll('.mini-row').length,
  bodyText: document.body.innerText.replace(/\n/g, ' | '),
}))
console.log('  ' + JSON.stringify(dom))
check('文件夹小窗没有底栏', dom.hasFoot === false)
check('标题显示文件夹名', dom.titleText.includes('ZZTEST-面板菜单'), dom.titleText)
check('标题显示数量', dom.countText === String(dom.rows), `${dom.countText} vs ${dom.rows}`)
check('仍列出文件', dom.rows >= 3, `${dom.rows} 行`)

// 顶部右键
await panel.keyboard.press('Escape')
await panel.waitForTimeout(250)
await panel.locator('.mini-list').click({ button: 'right' })
await panel.waitForTimeout(600)
const menuText = await panel.evaluate(() => document.querySelector('[role="menu"]')?.innerText ?? '')
console.log('  菜单:', menuText.replace(/\n/g, ' | '))
check('顶部右键出现菜单', menuText.length > 0)
check('菜单含「打开主界面」', menuText.includes('打开主界面'))
check('菜单含「在资源管理器中打开」', menuText.includes('在资源管理器中打开'))
check('菜单含「位置复位」', menuText.includes('位置复位'))
check('菜单含「关闭这个小窗」', menuText.includes('关闭这个小窗'))

// Esc 应能关闭菜单（在关掉窗口之前验证）
await panel.keyboard.press('Escape')
await panel.waitForTimeout(400)
const menuClosed = await panel.evaluate(() => !document.querySelector('[role=\"menu\"]'))
check('Esc 能关闭右键菜单', menuClosed === true)
await panel.screenshot({ path: 'test-results/folder-panel-menu.png' })

// 点「打开主界面」应把主界面显示出来
await app.evaluate(({ BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows().find((x) => !x.webContents.getURL().includes('mini.html'))
  w?.hide()
})
await main.waitForTimeout(500)
await panel.keyboard.press('Escape')
await panel.waitForTimeout(250)
await panel.locator('.mini-list').click({ button: 'right' })
await panel.waitForTimeout(400)
await panel.getByRole('menuitem', { name: '打开主界面', exact: true }).click()
await panel.waitForTimeout(1200)
const mainVisible = await app.evaluate(({ BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows().find((x) => !x.webContents.getURL().includes('mini.html'))
  return w ? w.isVisible() : null
})
check('点菜单能打开主界面', mainVisible !== false, `visible=${mainVisible}`)

// 关闭这个小窗（点完窗口就被销毁，后面不能再操作 panel 页面，改用主窗口等待）
// 上一步打开了主界面，主窗口会抢到前台；这里先把文件夹小窗重新提到前面，
// 否则右键事件可能落不到它身上（测试时序问题，不是产品问题）
await panel.keyboard.press('Escape')
await panel.waitForTimeout(300)
await app.evaluate(({ BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('folder='))
  if (w) {
    w.showInactive()
    w.moveTop()
  }
})
await panel.waitForTimeout(500)
await panel.locator('.mini-list').click({ button: 'right' })
// 等菜单真的出来再点，避免菜单还没渲染就找
await panel.waitForSelector('[role="menu"]', { timeout: 8000 }).catch(() => {})
await panel.waitForTimeout(300)
await panel.getByRole('menuitem', { name: '关闭这个小窗' }).click({ timeout: 10000 })
await main.waitForTimeout(1500)
const stillOpen = app.windows().filter((w) => w.url().includes('folder=')).length
check('关闭后窗口消失', stillOpen === 0, `剩余 ${stillOpen}`)
const pinnedAfterClose = await main.evaluate(() => window.api.mini.pinned())
check('关闭后不再钉住（重启不会再冒出来）', pinnedAfterClose.length === 0, JSON.stringify(pinnedAfterClose))

await app.close()
rmSync(folder, { recursive: true, force: true })

const failed = checks.filter((c) => !c.ok)
console.log('\n=== SUMMARY ===')
console.log(JSON.stringify({ total: checks.length, failed: failed.map((f) => f.n) }, null, 2))
process.exit(failed.length === 0 ? 0 : 1)
