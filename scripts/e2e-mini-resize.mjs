/**
 * 小窗可缩放验证：
 *  1. 窗口 resizable = true（能拖边缘）
 *  2. 尺寸有范围：缩不到最小以下、放不到最大以上
 *  3. 手动缩放后尺寸会被记住，重启恢复
 *  4. 手动缩放后，内容变化不会再被自动贴合覆盖
 *  5. 菜单「大小适应内容」能恢复自动贴合
 */
import { _electron as electron } from 'playwright'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { dbPath } from './lib/paths.mjs'
import { waitUiReady } from './lib/wait.mjs'

const checks = []
const check = (n, ok, d) => {
  console.log(`  ${ok ? '[ok]  ' : '[FAIL]'} ${n}${d ? ' — ' + d : ''}`)
  checks.push({ n, ok })
}

// 干净起点
try {
  const db = new DatabaseSync(dbPath())
  db.prepare("INSERT INTO settings(key,value) VALUES('miniUserSized:','0') ON CONFLICT(key) DO UPDATE SET value='0'").run()
  db.prepare("DELETE FROM settings WHERE key LIKE 'miniWidth:%'").run()
  db.prepare("INSERT INTO settings(key,value) VALUES('miniPinned','[]') ON CONFLICT(key) DO UPDATE SET value='[]'").run()
  db.close()
} catch (e) {
  console.log('[setup]', String(e).slice(0, 60))
}

async function launch() {
  const app = await electron.launch({
    args: ['.'],
    cwd: process.cwd(),
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
  })
  const main = await app.firstWindow()
  await main.waitForLoadState('domcontentloaded')
  await waitUiReady(main)
  return { app, main }
}

const miniBounds = (app) =>
  app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find(
      (x) => x.webContents.getURL().includes('mini.html') && !x.webContents.getURL().includes('folder='),
    )
    return w ? { ...w.getBounds(), resizable: w.isResizable() } : null
  })

let { app, main } = await launch()

console.log('=== 1. 可缩放与范围 ===')
const b0 = await miniBounds(app)
console.log('  初始:', JSON.stringify(b0))
check('窗口可缩放', b0?.resizable === true)

// 尝试缩到极小
await app.evaluate(({ BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('mini.html') && !x.webContents.getURL().includes('folder='))
  w.setBounds({ x: w.getBounds().x, y: w.getBounds().y, width: 120, height: 60 })
})
await main.waitForTimeout(700)
const tiny = await miniBounds(app)
console.log('  缩到极限:', JSON.stringify(tiny))
check('缩不到最小宽以下（>=240）', tiny.width >= 240, `width=${tiny.width}`)
check('缩不到最小高以下（>=120）', tiny.height >= 120, `height=${tiny.height}`)

// 尝试放到极大
await app.evaluate(({ BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('mini.html') && !x.webContents.getURL().includes('folder='))
  w.setBounds({ x: w.getBounds().x, y: w.getBounds().y, width: 1400, height: 1200 })
})
await main.waitForTimeout(700)
const huge = await miniBounds(app)
console.log('  放到极限:', JSON.stringify(huge))
check('放不到最大宽以上（<=560）', huge.width <= 560, `width=${huge.width}`)
check('放不到最大高以上（<=640）', huge.height <= 640, `height=${huge.height}`)

console.log('\n=== 2. 手动缩放被记住 + 不被自动贴合覆盖 ===')
await app.evaluate(({ BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('mini.html') && !x.webContents.getURL().includes('folder='))
  w.setBounds({ x: 200, y: 220, width: 420, height: 500 })
})
await main.waitForTimeout(1200)
const sized = await miniBounds(app)
console.log('  手动设为:', JSON.stringify(sized))
check('手动尺寸已生效', sized.width === 420 && sized.height === 500, `${sized.width}x${sized.height}`)

// 触发内容刷新（搜索再清空），看会不会被改回去
const panel = app.windows().find((w) => w.url().includes('mini.html') && !w.url().includes('folder='))
if (panel) {
  await panel.locator('.mini-iconbtn').first().click()
  await panel.waitForTimeout(400)
  await panel.locator('.mini-search input').fill('考核')
  await panel.waitForTimeout(1200)
  await panel.locator('.mini-search input').press('Escape')
  await panel.waitForTimeout(1200)
}
const afterRefresh = await miniBounds(app)
console.log('  内容刷新后:', JSON.stringify(afterRefresh))
check('内容变化后尺寸不变', afterRefresh.width === 420 && afterRefresh.height === 500, `${afterRefresh.width}x${afterRefresh.height}`)

await app.close()
await new Promise((r) => setTimeout(r, 3000))

console.log('\n=== 3. 重启后恢复尺寸 ===')
;({ app, main } = await launch())
const restored = await miniBounds(app)
console.log('  重启后:', JSON.stringify(restored))
check('重启后宽度恢复 420', restored.width === 420, `width=${restored.width}`)
check('重启后高度恢复 500', restored.height === 500, `height=${restored.height}`)

console.log('\n=== 4. 菜单「大小适应内容」恢复自动贴合 ===')
const p2 = app.windows().find((w) => w.url().includes('mini.html') && !w.url().includes('folder='))
if (p2) {
  await p2.locator('.mini-drag').click({ button: 'right' })
  await p2.waitForTimeout(500)
  const menuTxt = await p2.evaluate(() => document.querySelector('[role="menu"]')?.innerText ?? '')
  check('菜单含「大小适应内容」', menuTxt.includes('大小适应内容'), menuTxt.replace(/\n/g, ' | '))
  await p2.getByRole('menuitem', { name: '大小适应内容' }).click()
  await p2.waitForTimeout(1500)
}
const fitted = await miniBounds(app)
console.log('  适应内容后:', JSON.stringify(fitted))
check('恢复自动贴合（高度不等于 500）', fitted.height !== 500, `height=${fitted.height}`)
check('恢复后宽度回到默认 300', fitted.width === 300, `width=${fitted.width}`)

await app.close()

// 还原为默认状态，别把测试尺寸留给用户
await new Promise((r) => setTimeout(r, 2500))
try {
  const db = new DatabaseSync(dbPath())
  db.prepare("DELETE FROM settings WHERE key LIKE 'miniWidth:%' OR key LIKE 'miniUserSized:%' OR key LIKE 'miniHeight:%'").run()
  db.prepare("UPDATE settings SET value='' WHERE key='miniPos:'").run()
  db.close()
  console.log('[cleanup] 已清除测试用的尺寸设置')
} catch (e) {
  console.log('[cleanup]', String(e).slice(0, 60))
}

const failed = checks.filter((c) => !c.ok)
console.log('\n=== SUMMARY ===')
console.log(JSON.stringify({ total: checks.length, failed: failed.map((f) => f.n) }, null, 2))
process.exit(failed.length === 0 ? 0 : 1)
