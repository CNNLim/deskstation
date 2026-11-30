/**
 * 小窗增强：① 收纳箱里的文件也能建立小窗 ② 贴顶停靠 + 悬停自动收起
 *
 * 用户要求：
 *  「收纳箱这里面，希望也能增加小窗的权限，例如我想把你收纳的软件以小窗形式放在桌面！」
 *  「并且小窗靠近我们屏幕的最顶部，是可以支持自定义收起来隐藏的（留一个长条模块），
 *    鼠标移动过去就能自动展开。」
 *
 * 判定：
 *  1 收纳箱里的文件能建立小窗，窗口真的出现
 *  2 文件小窗能记住（miniFiles），重开应用还在
 *  3 能开启「贴顶停靠」：窗口吸到屏幕最上沿、水平居中
 *  4 开启「悬停自动收起」后：收起态在屏幕顶部只露一条（约 10px）
 *  5 展开后恢复完整高度
 *  6 再收起又只剩一条
 *  7 取消贴顶后恢复浮动（不再贴顶、高度正常）
 *  8 贴顶时窗口仍然「总在最上方」
 *  9 设置被持久化（重开仍是贴顶 + 自动收起）
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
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
const inbox = join(root, 'inbox')
rmSync(desktop, { recursive: true, force: true })
rmSync(inbox, { recursive: true, force: true })
mkdirSync(desktop, { recursive: true })
mkdirSync(inbox, { recursive: true })

// 收纳箱里放一个「软件快捷方式」（用真实 .lnk，验证软件类文件）
const lnk = join(inbox, 'ZZTEST-软件-记事本.lnk')
try {
  const { execFileSync } = await import('node:child_process')
  const ps = `$w = New-Object -ComObject WScript.Shell; $s = $w.CreateShortcut('${lnk.replace(/'/g, "''")}'); $s.TargetPath = 'C:\\Windows\\System32\\notepad.exe'; $s.Save()`
  execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { stdio: 'ignore' })
} catch {
  writeFileSync(lnk, 'x')
}
check('测试用的软件快捷方式已就绪', existsSync(lnk))

/** 把鼠标挪到远离小窗的地方：收起态断言必须保证光标不在细条上 */
const parkMouse = () => {
  try {
    const ps = `
Add-Type @"
using System; using System.Runtime.InteropServices;
public class Park { [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); }
"@
[Park]::SetCursorPos(960, 700)
`
    execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { stdio: 'ignore' })
  } catch {
    /* 挪不动就继续 */
  }
}

const clear = () => {
  try {
    const db = new DatabaseSync(dbPath())
    db.prepare("DELETE FROM settings WHERE key LIKE 'miniFiles'").run()
    db.prepare("DELETE FROM settings WHERE key LIKE 'miniDock:%'").run()
    db.prepare("DELETE FROM settings WHERE key LIKE 'miniAutoHide:%'").run()
    db.prepare("DELETE FROM settings WHERE key LIKE 'miniPos:%'").run()
    db.prepare("DELETE FROM settings WHERE key LIKE 'miniHeight:%'").run()
    db.close()
  } catch {
    /* 空库 */
  }
}
clear()

const launch = () =>
  electron.launch({ args: ['.'], cwd: process.cwd(), env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined } })

/** 主进程侧：找文件小窗并读几何 */
const fileWinBounds = (app) =>
  app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('file='))
    if (!w) return null
    return { ...w.getBounds(), onTop: w.isAlwaysOnTop(), visible: w.isVisible() }
  })

let app = await launch()
let page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)

const workArea = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea)
console.log('[info] 工作区:', JSON.stringify(workArea))

// 1) 给收纳箱里的软件建立小窗
const pinned = await page.evaluate((f) => window.api.mini.pinFile(f), lnk)
console.log('[1] pinFile:', JSON.stringify(pinned))
check('收纳箱里的软件能建立小窗', pinned?.ok === true, JSON.stringify(pinned))

await page.waitForTimeout(2500)
const win0 = await fileWinBounds(app)
console.log('[1b] 文件小窗:', JSON.stringify(win0))
check('文件小窗真的出现了', !!win0 && win0.visible === true, JSON.stringify(win0))

// 2) 记住列表
const files = await page.evaluate(() => window.api.mini.files())
check('文件小窗被记住', Array.isArray(files) && files.some((f) => f.toLowerCase() === lnk.toLowerCase()), JSON.stringify(files))

const key = 'file:' + lnk.toLowerCase()

// 3) 贴顶停靠
await page.evaluate((k) => window.api.mini.setDock(k, true), key)
await page.waitForTimeout(1200)
const docked = await fileWinBounds(app)
console.log('[3] 贴顶后:', JSON.stringify(docked))
check('贴顶：吸在屏幕最上沿', Math.abs(docked.y - workArea.y) <= 2, `y=${docked.y} workArea.y=${workArea.y}`)
check(
  '贴顶：不强行居中（保留用户位置）',
  // 现在支持任意边贴靠，沿边方向保留用户自己的坐标，不再写死居中
  Math.abs(docked.x + docked.width / 2 - (workArea.x + workArea.width / 2)) > 5,
  `中心=${docked.x + docked.width / 2} 屏幕中心=${workArea.x + workArea.width / 2}`,
)
check('贴顶时仍然总在最上方', docked.onTop === true, String(docked.onTop))

// 4) 悬停自动收起 → 只露一条
parkMouse()
await page.evaluate((k) => window.api.mini.setAutoHide(k, true), key)
await page.waitForTimeout(1400)
parkMouse()
await page.waitForTimeout(400)
const collapsed = await fileWinBounds(app)
const stripPx = collapsed.y + collapsed.height - workArea.y
console.log('[4] 收起后:', JSON.stringify(collapsed), '可见高度:', stripPx)
check('收起后屏幕顶部只露一条（<= 14px）', stripPx > 0 && stripPx <= 14, String(stripPx))

// 5) 展开恢复完整高度（用真实鼠标碰一下那条细边，因为展开由主进程按光标判定）
const stripX = Math.round(collapsed.x + collapsed.width / 2)
try {
  const ps = `
Add-Type @"
using System; using System.Runtime.InteropServices;
public class Hv { [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); }
"@
[Hv]::SetCursorPos(${stripX}, ${workArea.y + 3})
`
  execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { stdio: 'ignore' })
} catch {
  /* 挪不动就靠下面的接口兜底 */
}
await page.waitForTimeout(1600)
const expanded = await fileWinBounds(app)
console.log('[5] 展开后:', JSON.stringify(expanded))
check('展开后回到最上沿', Math.abs(expanded.y - workArea.y) <= 2, String(expanded.y))
check('展开后高度明显大于收起', expanded.height - stripPx > 100, `展开 ${expanded.height} vs 收起 ${stripPx}`)

// 6) 再收起
parkMouse()
await page.evaluate((k) => window.api.mini.setExpanded(k, false), key)
await page.waitForTimeout(1400)
parkMouse()
await page.waitForTimeout(400)
const collapsed2 = await fileWinBounds(app)
const strip2 = collapsed2.y + collapsed2.height - workArea.y
console.log('[6] 再收起:', JSON.stringify(collapsed2), '可见高度:', strip2)
check('能再收起来（又只剩一条）', strip2 > 0 && strip2 <= 14, String(strip2))

// 8) 状态查询
const dockState = await page.evaluate((k) => window.api.mini.dock(k), key)
check('状态查询：贴顶 + 自动收起都是开', dockState?.dock === true && dockState?.autoHide === true, JSON.stringify(dockState))

// 9) 持久化：重开应用
await app.close()
await new Promise((r) => setTimeout(r, 1500))
app = await launch()
page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)
const dockAfter = await page.evaluate((k) => window.api.mini.dock(k), key)
const filesAfter = await page.evaluate(() => window.api.mini.files())
console.log('[9] 重开后:', JSON.stringify(dockAfter), '文件数:', filesAfter.length)
check('重开后贴顶 + 自动收起仍然有效', dockAfter?.dock === true && dockAfter?.autoHide === true, JSON.stringify(dockAfter))
check('重开后文件小窗还在列表里', filesAfter.some((f) => f.toLowerCase() === lnk.toLowerCase()), JSON.stringify(filesAfter))

// 7) 取消贴顶 → 回到浮动
await page.evaluate((k) => window.api.mini.setDock(k, false), key)
await page.waitForTimeout(1200)
const floated = await fileWinBounds(app)
const floatState = await page.evaluate((k) => window.api.mini.dock(k), key)
console.log('[7] 取消贴顶后:', JSON.stringify(floated), JSON.stringify(floatState))
check('取消贴顶后不再是收起态', floatState?.dock === false, JSON.stringify(floatState))
check('取消贴顶后高度恢复正常', floated.height >= 120, String(floated.height))

await app.close()
clear()
rmSync(inbox, { recursive: true, force: true })
rmSync(desktop, { recursive: true, force: true })
check('测试数据已清理', !existsSync(inbox))

finish()
