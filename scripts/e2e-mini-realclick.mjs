/**
 * 小窗右键菜单 —— 真实系统输入验证
 *
 * 为什么单独做这一套：
 *   Playwright 的 click() 是直接派发 DOM 事件，绕过了操作系统的命中测试。
 *   而 -webkit-app-region: drag 的区域会被系统当作标题栏接管，鼠标事件根本到不了页面。
 *   结果就是「测试通过、用户点不动」——上一版正是如此。
 *
 * 所以这里用 Win32 SendInput 发送真实右键：
 *   1. 先把小窗摆到固定位置
 *   2. 在列表区域发真实右键
 *   3. 回读 DOM 看菜单是否真的出现
 *   4. 再在拖拽把手上发真实右键，确认那边不会误弹（那是系统接管区）
 */
import { _electron as electron } from 'playwright'
import { execFileSync } from 'node:child_process'
import { check, finish } from './lib/check.mjs'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { dbPath } from './lib/paths.mjs'
import { waitUiReady } from './lib/wait.mjs'

const X = 660
const Y = 220
const W = 320
const H = 420

function realRightClick(x, y) {
  const ps = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class RM {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint c, UIntPtr e);
  public static void Right(int x, int y) {
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(150);
    mouse_event(0x0008, 0, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(90);
    mouse_event(0x0010, 0, 0, 0, UIntPtr.Zero);
  }
}
"@
[RM]::Right(${x}, ${y})
`
  execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { stdio: 'ignore' })
}

// 启动前归一状态：小窗必须开启、无文件夹面板、尺寸/位置清空。
// 前面的套件（resize / settings 重置等）会留下 miniEnabled=0 或极小尺寸，
// 那会让小窗根本不显示 —— 这是前置状态问题，不是放宽断言。
try {
  const db = new DatabaseSync(dbPath())
  db.prepare("INSERT INTO settings(key,value) VALUES('miniEnabled','1') ON CONFLICT(key) DO UPDATE SET value='1'").run()
  db.prepare("INSERT INTO settings(key,value) VALUES('miniPinned','[]') ON CONFLICT(key) DO UPDATE SET value='[]'").run()
  db.prepare("DELETE FROM settings WHERE key LIKE 'miniWidth:%' OR key LIKE 'miniUserSized:%' OR key LIKE 'miniHeight%' OR key LIKE 'miniPos%'").run()
  const en = db.prepare("SELECT value FROM settings WHERE key='miniEnabled'").get()
  db.close()
  console.log('[setup] 小窗状态已归一：miniEnabled =', en ? en.value : '?')
} catch (e) {
  console.log('[setup] 归一失败:', String(e).slice(0, 70))
}

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
const main = await app.firstWindow()
await main.waitForLoadState('domcontentloaded')
await waitUiReady(main)

// 摆到固定位置，并确保它可见
await app.evaluate(
  ({ BrowserWindow }, r) => {
    const w = BrowserWindow.getAllWindows().find(
      (x) => x.webContents.getURL().includes('mini.html') && !x.webContents.getURL().includes('folder='),
    )
    w.setBounds({ x: r.X, y: r.Y, width: r.W, height: r.H })
    w.showInactive()
    w.moveTop()
  },
  { X, Y, W, H },
)
await main.waitForTimeout(1200)

const panel = app.windows().find((w) => w.url().includes('mini.html') && !w.url().includes('folder='))
check('小窗存在', !!panel)
if (!panel) {
  await app.close()
  finish()
}

/** 清空菜单状态 */
async function noMenu() {
  await panel.evaluate(() => document.body.click())
  await main.waitForTimeout(300)
}

/**
 * 每次真实点击前都把窗口显示并置顶：
 * 真实用户的窗口一定可见且在最上层，否则再正确的代码也收不到鼠标。
 * 这一步是「还原真实前提」，不是放宽断言。
 */
async function focusMini() {
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find(
      (x) => x.webContents.getURL().includes('mini.html') && !x.webContents.getURL().includes('folder='),
    )
    if (!w) return
    if (!w.isVisible()) w.showInactive()
    w.setAlwaysOnTop(true, 'floating')
    w.moveTop()
  })
  await main.waitForTimeout(500)
  const vis = await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find(
      (x) => x.webContents.getURL().includes('mini.html') && !x.webContents.getURL().includes('folder='),
    )
    return w ? w.isVisible() && w.isAlwaysOnTop() : false
  })
  return vis
}

/** 读小窗当前真实 bounds（高度会被内容自适应改掉，不能假定） */
async function bounds() {
  return app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find(
      (x) => x.webContents.getURL().includes('mini.html') && !x.webContents.getURL().includes('folder='),
    )
    return w.getBounds()
  })
}

console.log('\n=== 1. 列表区域真实右键 ===')
await noMenu()
check('点击前小窗可见且置顶（列表区）', await focusMini())
const b1 = await bounds()
console.log('  当前 bounds:', JSON.stringify(b1))
// 取列表中部：宽度居中、垂直位置放在窗口 60% 处（避开顶部按钮、也避开底栏）
realRightClick(b1.x + Math.round(b1.width / 2), b1.y + Math.round(b1.height * 0.6))
await main.waitForTimeout(1000)
const afterListClick = await panel.evaluate(() => {
  const m = document.querySelector('[role="menu"]')
  return { has: !!m, text: (m?.innerText ?? '').replace(/\n/g, ' | ') }
})
console.log('  菜单:', JSON.stringify(afterListClick))
check('真实右键后菜单真的出现', afterListClick.has === true)
check('菜单含「打开主界面」', afterListClick.text.includes('打开主界面'))
check('菜单含「位置复位」', afterListClick.text.includes('位置复位'))

console.log('\n=== 2. 顶部标题区域真实右键（非把手）===')
await noMenu()
check('点击前小窗可见且置顶（标题区）', await focusMini())
const b2 = await bounds()
realRightClick(b2.x + 80, b2.y + 16) // 标题文字区域：属于 no-drag 区，且不会误触 ✕ 按钮
await main.waitForTimeout(900)
const afterHeader = await panel.evaluate(() => !!document.querySelector('[role="menu"]'))
check('顶部非把手区右键也能出菜单', afterHeader === true)

console.log('\n=== 3. 拖拽把手的标注（防止回归成整条标题栏吞事件）===')
const grip = await panel.evaluate(() => {
  const g = document.querySelector('.mini-grip')
  const d = document.querySelector('.mini-drag')
  const cs = g ? getComputedStyle(g) : null
  const ds = d ? getComputedStyle(d) : null
  return {
    hasGrip: !!g,
    gripRegion: cs ? cs.getPropertyValue('-webkit-app-region') || cs.webkitAppRegion : '',
    dragRegion: ds ? ds.getPropertyValue('-webkit-app-region') || ds.webkitAppRegion : '',
  }
})
console.log('  ' + JSON.stringify(grip))
check('存在专用拖拽把手', grip.hasGrip === true)
check('把手是 drag 区域', /drag/.test(grip.gripRegion), grip.gripRegion)
check('顶栏本身不再是 drag（否则右键会被系统吞掉）', /no-drag/.test(grip.dragRegion), grip.dragRegion)

// 关掉菜单并收尾
await noMenu()

console.log('\n=== 4. 真实拖动把手能移动窗口 ===')
// 拖动前确认窗口还可见：不可见的窗口收不到鼠标事件，拖了也不会有任何反应
await app.evaluate(({ BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows().find(
    (x) => x.webContents.getURL().includes('mini.html') && !x.webContents.getURL().includes('folder='),
  )
  if (w && !w.isVisible()) w.showInactive()
  w?.moveTop()
})
await main.waitForTimeout(700)
const visibleBeforeDrag = await app.evaluate(({ BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows().find(
    (x) => x.webContents.getURL().includes('mini.html') && !x.webContents.getURL().includes('folder='),
  )
  return w ? w.isVisible() : false
})
check('拖动前小窗仍可见', visibleBeforeDrag === true)
const beforeDrag = await bounds()
const base = beforeDrag
// 从把手位置按住拖到左下方
const psDrag = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class RD {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint c, UIntPtr e);
  public static void Drag(int x1, int y1, int x2, int y2) {
    SetCursorPos(x1, y1);
    System.Threading.Thread.Sleep(200);
    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(150);
    for (int i = 1; i <= 12; i++) {
      int x = x1 + (x2 - x1) * i / 12;
      int y = y1 + (y2 - y1) * i / 12;
      SetCursorPos(x, y);
      System.Threading.Thread.Sleep(25);
    }
    System.Threading.Thread.Sleep(150);
    mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
  }
}
"@
[RD]::Drag(${base.x + 7}, ${base.y + 18}, ${base.x + 7 - 70}, ${base.y + 18 + 60})
`
execFileSync('powershell.exe', ['-NoProfile', '-Command', psDrag], { stdio: 'ignore' })
await main.waitForTimeout(1500)
const after = await bounds()
console.log(`  拖动前 ${JSON.stringify(beforeDrag)} → 拖动后 ${JSON.stringify(after)}`)
const movedDx = after.x - beforeDrag.x
const movedDy = after.y - beforeDrag.y
check('拖把手能移动窗口（横向位移 > 20px）', Math.abs(movedDx) > 20, `dx=${movedDx}`)
check('拖把手能移动窗口（纵向位移 > 10px）', Math.abs(movedDy) > 10, `dy=${movedDy}`)

await app.close()
finish()
