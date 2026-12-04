/**
 * 桌面小窗 + 托盘 + 热键 验证（设计 §8.1 / §11.6 / U5）
 *
 * 检查项：
 *  1. 启动后有两个窗口：主界面 + 小窗
 *  2. 小窗窗口属性：置顶、不可缩放、不抢焦点（showInactive）
 *  3. 小窗尺寸与位置：宽 300、贴右侧 24px、垂直居中、高度 180–480
 *  4. 小窗内容：搜索框、最近动过、常用软件、底栏
 *  5. 小窗搜索可用
 *  6. 收起按钮生效（窗口隐藏）
 *  7. 热键已注册（Ctrl+Shift+D / Ctrl+Shift+Space）
 *  8. 拖动后位置被记住，重启后恢复到同一位置
 *  9. 主界面功能未受影响
 */
import { _electron as electron } from 'playwright'
import { waitUiReady } from './lib/wait.mjs'

const results = {}
const check = (name, ok, detail) => {
  results[name] = { ok, detail }
  console.log(`  ${ok ? '[ok]  ' : '[FAIL]'} ${name}${detail ? ' — ' + detail : ''}`)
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

let { app, main } = await launch()

// 测试自净：把上次运行残留的文件夹面板逐个取消钉住，并确保默认小窗开启。
// 注意：必须用 mini.unpin（会真正关窗并清列表），settings 里那个键只是兜底。
await main.evaluate(async () => {
  const pinned = await window.api.mini.pinned()
  for (const f of pinned) await window.api.mini.unpin(f)
  await window.api.settings.set('miniEnabled', true)
})
await app.close()
await new Promise((r) => setTimeout(r, 2500))
;({ app, main } = await launch())

console.log('=== 1. 窗口数量与识别 ===')
const windows = app.windows()
const miniPage = windows.find((w) => w.url().includes('mini.html') && !w.url().includes('folder='))
const mainPage = windows.find((w) => !w.url().includes('mini.html'))
check('启动后有主界面窗口', !!mainPage, mainPage ? 'ok' : '缺失')
check('启动后有独立小窗', !!miniPage, miniPage ? 'ok' : '缺失')

if (!miniPage) {
  await app.close()
  console.log('\n小窗没起来，后续检查无法进行')
  process.exit(1)
}

await miniPage.waitForLoadState('domcontentloaded')
await miniPage.waitForTimeout(2500)

console.log('\n=== 2. 窗口属性（读主进程真实状态）===')
const flags = await app.evaluate(({ BrowserWindow, screen }) => {
  const all = BrowserWindow.getAllWindows()
  const mini = all.find((w) => w.webContents.getURL().includes('mini.html') && !w.webContents.getURL().includes('folder='))
  if (!mini) return null
  const b = mini.getBounds()
  const area = screen.getPrimaryDisplay().workArea
  return {
    bounds: b,
    workArea: area,
    alwaysOnTop: mini.isAlwaysOnTop(),
    resizable: mini.isResizable(),
    movable: mini.isMovable(),
    minimizable: mini.isMinimizable(),
    maximizable: mini.isMaximizable(),
    fullScreenable: mini.isFullScreenable(),
    visible: mini.isVisible(),
    focused: mini.isFocused(),
  }
})
console.log('  ' + JSON.stringify(flags))
check('置顶 alwaysOnTop', flags?.alwaysOnTop === true)
// 需求变更：小窗要能用鼠标拖边缘缩放，但有范围限制（详见 e2e-mini-resize）
check('可缩放（可拖边缘调大小）', flags?.resizable === true)
check('可拖动', flags?.movable === true)
check('不可最小化/最大化', flags?.minimizable === false && flags?.maximizable === false)
check('不主动抢焦点（启动时未聚焦）', flags?.focused === false, `focused=${flags?.focused}`)

console.log('\n=== 3. 尺寸与位置 ===')
// 注意：小窗会记住上次位置，所以断言「默认位置」之前必须先复位，
// 否则测的是上次残留状态（我第一次就踩了这个坑）。
await miniPage.evaluate(() => window.api.settings.set('miniResetPos', true))
await miniPage.waitForTimeout(700)

const pos = await app.evaluate(({ BrowserWindow, screen }) => {
  const mini = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('mini.html') && !w.webContents.getURL().includes('folder='))
  return { bounds: mini.getBounds(), workArea: screen.getPrimaryDisplay().workArea }
})
console.log('  复位后: ' + JSON.stringify(pos))
const b = pos.bounds
const area = pos.workArea
const rightGap = area.x + area.width - (b.x + b.width)
const centerOffset = Math.abs(b.y + b.height / 2 - (area.y + area.height / 2))
check('宽度固定 300', b.width === 300, `width=${b.width}`)
check('贴右侧 24px', Math.abs(rightGap - 24) <= 2, `右侧留白=${rightGap}`)
check('垂直居中', centerOffset <= 6, `中心差=${centerOffset.toFixed(1)}px`)
check('高度在 180–480 之间', b.height >= 180 && b.height <= 480, `height=${b.height}`)

console.log('\n=== 4. 小窗内容 ===')
const content = await miniPage.evaluate(() => ({
  // 搜索默认收起：不该有输入框，但要有搜索按钮
  searchHiddenByDefault: !document.querySelector('.mini-search input'),
  searchButton: document.querySelectorAll('.mini-iconbtn').length,
  title: document.querySelector('.mini-title-text')?.textContent ?? '',
  rows: document.querySelectorAll('.mini-list .mini-row').length,
  apps: document.querySelectorAll('.mini-app').length,
  foot: document.querySelector('.mini-foot')?.innerText ?? '',
  sub: document.querySelector('.mini-sub')?.textContent ?? '',
  blur: getComputedStyle(document.querySelector('.mini-shell')).backdropFilter,
  radius: getComputedStyle(document.querySelector('.mini-shell')).borderRadius,
}))
console.log('  ' + JSON.stringify(content))
check('搜索默认收起', content.searchHiddenByDefault === true)
check('有搜索按钮', content.searchButton >= 2, `${content.searchButton} 个图标按钮`)
check('有「最近动过」列表', content.rows > 0, `行数=${content.rows}`)
check('有底栏', content.foot.includes('今天') || content.foot.includes('打开主界面'), content.foot.replace(/\n/g, ' | '))
check('磨砂生效', /blur\(24px\)/.test(content.blur), content.blur)
check('圆角 14px', content.radius.startsWith('14px'), content.radius)

await miniPage.screenshot({ path: 'test-results/mini-window.png' })

console.log('\n=== 5. 小窗搜索（点图标展开）===')
await miniPage.locator('.mini-iconbtn').first().click()
await miniPage.waitForTimeout(400)
const opened = await miniPage.evaluate(() => !!document.querySelector('.mini-search input'))
check('点搜索按钮展开输入框', opened === true)

await miniPage.locator('.mini-search input').fill('考核')
await miniPage.waitForTimeout(900)
const searchHit = await miniPage.evaluate(() => ({
  rows: Array.from(document.querySelectorAll('.mini-list .mini-row')).map((r) => r.innerText.trim()),
}))
console.log('  ' + JSON.stringify(searchHit.rows.slice(0, 5)))
check('搜索出结果', searchHit.rows.length > 0, `${searchHit.rows.length} 条`)
check('搜到「示例文档」', searchHit.rows.some((r) => r.includes('考核')), searchHit.rows[0] ?? '')
await miniPage.screenshot({ path: 'test-results/mini-search.png' })

// Esc 清空搜索 → 再 Esc 收起搜索框
await miniPage.locator('.mini-search input').press('Escape')
await miniPage.waitForTimeout(400)
const cleared = await miniPage.evaluate(() => document.querySelector('.mini-search input')?.value === '')
check('Esc 清空搜索', cleared)
await miniPage.locator('.mini-search input').press('Escape')
await miniPage.waitForTimeout(400)
const collapsedAgain = await miniPage.evaluate(() => !document.querySelector('.mini-search input'))
check('再按 Esc 收起搜索框', collapsedAgain === true)

console.log('\n=== 6. 收起按钮 ===')
await miniPage.locator('.mini-header-close, .mini-drag button').last().click()
await miniPage.waitForTimeout(800)
const afterHide = await app.evaluate(({ BrowserWindow }) => {
  const mini = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('mini.html') && !w.webContents.getURL().includes('folder='))
  return mini ? mini.isVisible() : null
})
check('点收起后小窗隐藏', afterHide === false, `visible=${afterHide}`)

console.log('\n=== 7. 热键注册 ===')
const hotkeys = await app.evaluate(({ globalShortcut }) => ({
  toggleMini: globalShortcut.isRegistered('Control+Shift+D'),
  showMain: globalShortcut.isRegistered('Control+Shift+Space'),
}))
check('Ctrl+Shift+D 已注册', hotkeys.toggleMini)
check('Ctrl+Shift+Space 已注册', hotkeys.showMain)

console.log('\n=== 8. 位置记忆 ===')
// 先显示回来，再移动
await app.evaluate(({ BrowserWindow }) => {
  const mini = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('mini.html') && !w.webContents.getURL().includes('folder='))
  mini?.showInactive()
})
await miniPage.waitForTimeout(600)
const moved = await app.evaluate(({ BrowserWindow }) => {
  const mini = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('mini.html') && !w.webContents.getURL().includes('folder='))
  mini.setBounds({ x: 120, y: 160, width: 300, height: mini.getBounds().height })
  return mini.getBounds()
})
console.log('  移到: ' + JSON.stringify(moved))
await miniPage.waitForTimeout(1200) // 等 400ms 防抖写库

await app.close()
await new Promise((r) => setTimeout(r, 1500))

console.log('\n=== 9. 重启后位置恢复 ===')
;({ app, main } = await launch())
const restored = await app.evaluate(({ BrowserWindow }) => {
  const mini = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('mini.html') && !w.webContents.getURL().includes('folder='))
  return mini ? mini.getBounds() : null
})
console.log('  重启后: ' + JSON.stringify(restored))
check(
  '重启后位置恢复',
  restored && Math.abs(restored.x - 120) <= 4 && Math.abs(restored.y - 160) <= 4,
  restored ? `x=${restored.x} y=${restored.y}` : '无小窗',
)

console.log('\n=== 10. 主界面未受影响 ===')
// 点之前先确认主界面真的就绪：隔离数据目录首次启动要扫索引，界面可能还没渲染完
const mainReady = await waitUiReady(main)
check('主界面已就绪（可点击）', mainReady === true)
await main.getByRole('button', { name: '收纳', exact: true }).click()
await main.waitForTimeout(900)
const orgVisible = await main.evaluate(() => document.body.innerText.includes('收纳'))
check('主界面页签可切换', orgVisible)
const mainFlags = await app.evaluate(({ BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows().find((x) => !x.webContents.getURL().includes('mini.html'))
  return { visible: w?.isVisible(), title: w?.getTitle() }
})
check('主界面正常显示', mainFlags?.visible !== false, mainFlags?.title)

console.log('\n=== 11. 托盘常驻：关掉主界面不等于退出 ===')
await app.evaluate(({ BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows().find((x) => !x.webContents.getURL().includes('mini.html'))
  w.close()
})
await main.waitForTimeout(1500)
const afterClose = await app.evaluate(({ BrowserWindow }) => ({
  count: BrowserWindow.getAllWindows().length,
  mainVisible: (() => {
    const w = BrowserWindow.getAllWindows().find((x) => !x.webContents.getURL().includes('mini.html'))
    return w ? w.isVisible() : null
  })(),
}))
console.log('  ' + JSON.stringify(afterClose))
check('关掉主界面后进程仍在（有托盘）', afterClose.count >= 1, `窗口数=${afterClose.count}`)
check('主界面只是隐藏而非销毁', afterClose.mainVisible === false, `visible=${afterClose.mainVisible}`)

// 从托盘再叫回来
const back = await app.evaluate(({ BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows().find((x) => !x.webContents.getURL().includes('mini.html'))
  w.show()
  return w.isVisible()
})
check('主界面可再次显示', back === true)

await app.close()

const failed = Object.entries(results).filter(([, v]) => !v.ok)
console.log('\n=== SUMMARY ===')
console.log(JSON.stringify({ total: Object.keys(results).length, failed: failed.map(([k]) => k) }, null, 2))
if (failed.length === 0) {
  console.log('全部通过')
  process.exit(0)
} else {
  console.log('有失败项')
  process.exit(1)
}
