/**
 * 小窗交互体验（用户逐条反馈的 6 个问题）
 *
 * 用户原话：
 *  「右键显示不完整」「我打开了钉住功能为什么还会收纳起来」
 *  「小窗应当拖动每一个位置都可以移动」
 *  「我移动这么远，他咋还会自动收纳起来呢」
 *  「展开的动画是自上而下平滑下来，收回是自下而上再回去」
 *  「右键空白没反应只能在顶部才有用」
 *  「小窗与小窗之间最好不能重叠」
 *
 * 判定：
 *  1 右键在列表区、空白区都能出菜单（不只在标题栏）
 *  2 整个小窗可拖：标题栏是 drag，按钮/输入/列表是 no-drag
 *  3 真实鼠标从标题栏拖动能移动窗口
 *  4 拖走之后自动解除贴靠（不再自动收起）
 *  5 松手后稳定停在原处（不会自己缩回去）
 *  6 钉住（总在最上方）之后，即使鼠标不在上面也不会收起
 *  7 颜色菜单三项完整可见（不被窗口底部截断）
 *  8 两个小窗同时存在时不重叠
 *  9 展开/收起是平滑过渡（不是瞬间跳变）
 */
import { _electron as electron } from 'playwright'
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { check, finish } from './lib/check.mjs'
import { dbPath } from './lib/paths.mjs'
import { waitUiReady } from './lib/wait.mjs'

if (!process.env.DESKSTATION_DATA) {
  console.error('[拒绝运行] 必须设置 DESKSTATION_DATA（用 run-all-tests.mjs 运行）')
  process.exit(2)
}

const root = process.env.DESKSTATION_DATA
const desktop = join(root, 'Desktop')
rmSync(desktop, { recursive: true, force: true })
mkdirSync(desktop, { recursive: true })

const clear = () => {
  try {
    const db = new DatabaseSync(dbPath())
    for (const k of ['miniDock:', 'miniAutoHide:', 'miniOnTop:', 'miniPos:', 'miniHeight:', 'miniWidth:']) {
      db.prepare('DELETE FROM settings WHERE key LIKE ?').run(k + '%')
    }
    db.prepare("DELETE FROM settings WHERE key IN ('todoEnabled')").run()
    db.prepare('DELETE FROM todos').run()
    db.close()
  } catch {
    /* 空库 */
  }
}
clear()

const parkMouse = (x = 960, y = 800) => {
  const ps = `
Add-Type @"
using System; using System.Runtime.InteropServices;
public class Pk2 { [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); }
"@
[Pk2]::SetCursorPos(${x}, ${y})
`
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { stdio: 'ignore' })
  } catch {
    /* 挪不动就算了 */
  }
}

const dragMouse = (x1, y1, x2, y2) => {
  const ps = `
Add-Type @"
using System; using System.Runtime.InteropServices;
public class Dr3 {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint c, UIntPtr e);
  public static void Do(int x1, int y1, int x2, int y2) {
    SetCursorPos(x1, y1); System.Threading.Thread.Sleep(250);
    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(250);
    int steps = 14;
    for (int i = 1; i <= steps; i++) {
      SetCursorPos(x1 + (x2 - x1) * i / steps, y1 + (y2 - y1) * i / steps);
      System.Threading.Thread.Sleep(45);
    }
    System.Threading.Thread.Sleep(250);
    mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
  }
}
"@
[Dr3]::Do(${x1}, ${y1}, ${x2}, ${y2})
`
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { stdio: 'ignore' })
  } catch {
    /* 拖不动就算了 */
  }
}

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
for (let i = 0; i < 40; i++) {
  if (app.windows().length >= 2) break
  await new Promise((r) => setTimeout(r, 300))
}
const page = app.windows().find((w) => !w.url().includes('mini.html'))
const mini = app.windows().find((w) => w.url().includes('mini.html') && !w.url().includes('todo=1'))
check('主窗口与小窗都在', !!page && !!mini)
if (!page || !mini) {
  await app.close()
  finish()
}
await page.waitForLoadState('domcontentloaded')
await mini.waitForLoadState('domcontentloaded')
await waitUiReady(page)
await new Promise((r) => setTimeout(r, 2500))

const workArea = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea)
const miniBounds = () =>
  app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find(
      (x) => x.webContents.getURL().includes('mini.html') && !x.webContents.getURL().includes('todo=1'),
    )
    return w ? w.getBounds() : null
  })

// ── 1) 右键：列表区 / 空白区 ──
parkMouse()
await mini.evaluate(() => {
  const el = document.querySelector('.mini-list') ?? document.querySelector('.mini-shell')
  const r = el.getBoundingClientRect()
  el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: r.x + 30, clientY: r.y + 18 }))
})
await mini.waitForTimeout(700)
const menuList = await mini.evaluate(() => document.querySelectorAll('[role="menu"]').length)
await mini.keyboard.press('Escape')
await mini.waitForTimeout(350)
await mini.evaluate(() => {
  const el = document.querySelector('.mini-shell')
  const r = el.getBoundingClientRect()
  el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: r.x + 8, clientY: r.y + r.height - 34 }))
})
await mini.waitForTimeout(700)
const menuBlank = await mini.evaluate(() => document.querySelectorAll('[role="menu"]').length)
await mini.keyboard.press('Escape')
await mini.waitForTimeout(300)
console.log('[1] 右键 列表区/空白区:', menuList, menuBlank)
check('列表区右键能出菜单', menuList > 0, String(menuList))
check('空白区右键也能出菜单（不只在顶部）', menuBlank > 0, String(menuBlank))

// ── 2) 拖动区域 ──
const regions = await mini.evaluate(() => {
  const g = (sel) => {
    const e = document.querySelector(sel)
    return e ? getComputedStyle(e).getPropertyValue('-webkit-app-region') : null
  }
  return { shell: g('.mini-shell'), header: g('.mini-drag'), list: g('.mini-list'), button: g('.mini-shell button') }
})
console.log('[2] app-region:', JSON.stringify(regions))
// 拖动不再交给系统（-webkit-app-region: drag 会吞掉右键），改由 JS 指针事件实现。
// 所以这里断言「没有系统 drag 区域」，真正的拖动能力由下面第 3 条实测。
check('不把拖动交给系统（否则右键会被吞掉）', regions.shell === 'no-drag' && regions.header === 'no-drag', JSON.stringify(regions))
check('按钮不参与拖动（要能点）', regions.button === 'no-drag', String(regions.button))

// ── 3/4/5) 真实拖动：能移动 + 解除贴靠 + 停住不动 ──
await mini.evaluate(() => window.api.mini.setDockEdge('', 'top'))
await new Promise((r) => setTimeout(r, 1200))
const docked = await miniBounds()
const dockState0 = await mini.evaluate(() => window.api.mini.dock(''))
check('先贴到顶部', dockState0?.edge === 'top', JSON.stringify(dockState0))

parkMouse(700, 450)
dragMouse(Math.round(docked.x + docked.width / 2), Math.round(docked.y + 14), 700, 450)
await new Promise((r) => setTimeout(r, 2200))
const afterDrag = await miniBounds()
const dockState1 = await mini.evaluate(() => window.api.mini.dock(''))
console.log('[3] 拖动后:', JSON.stringify(afterDrag), JSON.stringify(dockState1))
check(
  '真实鼠标拖动能移动窗口',
  Math.abs(afterDrag.x - docked.x) > 100 || Math.abs(afterDrag.y - docked.y) > 100,
  `${docked.x},${docked.y} → ${afterDrag.x},${afterDrag.y}`,
)
check('拖走后自动解除贴靠', dockState1?.edge === 'none', JSON.stringify(dockState1))

// 再从列表空白处拖一次：证明不是只有标题栏能拖
const b2 = await miniBounds()
parkMouse(Math.round(b2.x + b2.width - 30), Math.round(b2.y + b2.height - 60))
dragMouse(Math.round(b2.x + b2.width - 30), Math.round(b2.y + b2.height - 60), 420, 320)
await new Promise((r) => setTimeout(r, 1500))
const b3 = await miniBounds()
console.log('[3b] 列表空白拖动:', JSON.stringify(b2), '→', JSON.stringify(b3))
check(
  '从列表空白处也能拖动窗口（不只标题栏）',
  Math.abs(b3.x - b2.x) > 50 || Math.abs(b3.y - b2.y) > 50,
  `${b2.x},${b2.y} → ${b3.x},${b3.y}`,
)

await new Promise((r) => setTimeout(r, 1600))
const stays = await miniBounds()
console.log('[5] 松手后:', JSON.stringify(stays))
check(
  '松手后停在原处（不再自己缩回去）',
  Math.abs(stays.y - b3.y) <= 6 && Math.abs(stays.x - b3.x) <= 6,
  `${b3.x},${b3.y} → ${stays.x},${stays.y}`,
)

// ── 6) 钉住之后不收起 ──
await mini.evaluate(() => window.api.mini.setDockEdge('', 'top'))
await new Promise((r) => setTimeout(r, 900))
await mini.evaluate(() => window.api.mini.setAutoHide('', true))
await new Promise((r) => setTimeout(r, 1000))
// 把鼠标停在细条上让它展开，然后开启钉住，再把鼠标移开
const cb = await miniBounds()
parkMouse(Math.round(cb.x + cb.width / 2), workArea.y + 3)
await new Promise((r) => setTimeout(r, 1400))
await mini.evaluate(() => window.api.mini.setPinOpen('', true))
await new Promise((r) => setTimeout(r, 900))
parkMouse(960, 800)
await new Promise((r) => setTimeout(r, 1800))
const pinnedB = await miniBounds()
console.log('[6] 钉住后（鼠标已移开）:', JSON.stringify(pinnedB), '工作区顶', workArea.y)
check(
  '钉住之后鼠标移开也不收起',
  Math.abs(pinnedB.y - workArea.y) <= 2,
  `y=${pinnedB.y} 顶=${workArea.y}`,
)
await mini.evaluate(async () => {
  await window.api.mini.setPinOpen('', false)
  await window.api.mini.setAutoHide('', false)
  await window.api.mini.setDockEdge('', 'none')
})
await new Promise((r) => setTimeout(r, 900))

// ── 7) 颜色菜单完整可见 ──
await page.evaluate(() => window.api.todo.open())
await new Promise((r) => setTimeout(r, 3000))
const tw = app.windows().find((w) => w.url().includes('todo=1'))
check('待办面板已打开', !!tw)
// 打开的那一刻就要判重叠：新窗口是自动摆放的，不该压在已有小窗上
const overlapAtOpen = await app.evaluate(({ BrowserWindow }) => {
  const ws = BrowserWindow.getAllWindows().filter((x) => x.webContents.getURL().includes('mini.html'))
  const bs = ws.map((w) => w.getBounds())
  const ov = (a, b) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
  let any = false
  for (let i = 0; i < bs.length; i++) {
    for (let j = i + 1; j < bs.length; j++) if (ov(bs[i], bs[j])) any = true
  }
  return { count: bs.length, overlapping: any, bounds: bs }
})
console.log('[8] 打开时窗口:', JSON.stringify(overlapAtOpen))
check('新开的小窗不与已有小窗重叠', overlapAtOpen.count >= 2 && overlapAtOpen.overlapping === false, JSON.stringify(overlapAtOpen.bounds))
if (tw) {
  await tw.waitForLoadState('domcontentloaded')
  await tw.waitForTimeout(1200)
  for (const s of ['测试一', '测试二']) {
    await tw.locator('input[placeholder*="添加待办"]').fill(s)
    await tw.locator('input[placeholder*="添加待办"]').press('Enter')
    await tw.waitForTimeout(500)
  }
  await tw.locator('.todo-row .todo-dot').first().click({ button: 'right' })
  await tw.waitForTimeout(700)
  const menuInfo = await tw.evaluate(() => {
    const m = document.querySelector('[role="menu"]')
    if (!m) return { items: [], allVisible: false, h: 0, winH: window.innerHeight }
    const r = m.getBoundingClientRect()
    const btns = Array.from(m.querySelectorAll('button'))
    return {
      items: btns.map((b) => (b.textContent ?? '').trim()),
      allVisible: btns.every((b) => {
        const br = b.getBoundingClientRect()
        return br.top >= 0 && br.bottom <= window.innerHeight
      }),
      h: Math.round(r.height),
      bottom: Math.round(r.bottom),
      winH: window.innerHeight,
    }
  })
  console.log('[7] 颜色菜单:', JSON.stringify(menuInfo))
  check('颜色菜单三项都在', menuInfo.items.length === 3, JSON.stringify(menuInfo.items))
  check('颜色菜单完整可见（没被底部截断）', menuInfo.allVisible === true, JSON.stringify(menuInfo))
  await tw.keyboard.press('Escape')
}


// ── 9) 展开/收起是平滑过渡 ──
await mini.evaluate(() => window.api.mini.setDockEdge('', 'top'))
await new Promise((r) => setTimeout(r, 1000))
await mini.evaluate(() => window.api.mini.setAutoHide('', true))
await new Promise((r) => setTimeout(r, 1200))
const beforeY = (await miniBounds()).y
parkMouse(Math.round((await miniBounds()).x + 150), workArea.y + 3)
// 展开过程中连续采样：如果是瞬间跳变，中途只会出现两个值（起点/终点）；
// 平滑过渡会出现中间值
const samples = []
for (let i = 0; i < 10; i++) {
  await new Promise((r) => setTimeout(r, 40))
  samples.push((await miniBounds()).y)
}
const distinct = [...new Set(samples)]
console.log('[9] 展开采样:', JSON.stringify(samples))
check(
  '展开过程是平滑的（有中间位置，不是瞬间跳变）',
  distinct.length > 2,
  `起点 ${beforeY}，采样 ${JSON.stringify(distinct)}`,
)

parkMouse(960, 800)
await mini.evaluate(async () => {
  await window.api.mini.setAutoHide('', false)
  await window.api.mini.setDockEdge('', 'none')
})

await app.close()
clear()
rmSync(desktop, { recursive: true, force: true })
check('测试数据已清理', !existsSync(desktop))

finish()
