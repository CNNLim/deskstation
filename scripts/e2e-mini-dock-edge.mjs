/**
 * 小窗贴靠（任意边缘）+ 悬停自动收起不再抖动 + 右键菜单不被截断
 *
 * 用户反馈（附图）：
 *  「这个贴顶的小窗显示动画有问题，鼠标移动过去会疯狂刷新加载，
 *    并且我们设置贴顶不是只有中间顶部的位置，是任意位置都可以，
 *    你不能限定我们的说法，你得多扩展，不是说一条就限制一条，
 *    你可以扩展我们的功能完整性的，小窗右键会显示有问题！」
 *
 * 三个问题对应三条判定：
 *  A 悬停不再抖动：鼠标停在细条上，窗口位置必须稳定（不能来回跳）
 *  B 四条边都能贴靠：top / bottom / left / right 各就各位，且保留用户沿边的位置
 *  C 右键菜单不被截断：菜单高度必须小于窗口高度，二级页（贴靠位置）能进出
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
    db.prepare("DELETE FROM settings WHERE key LIKE 'miniDock:%'").run()
    db.prepare("DELETE FROM settings WHERE key LIKE 'miniAutoHide:%'").run()
    db.close()
  } catch {
    /* 空库 */
  }
}
clear()

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
const page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)

const mini = app.windows().find((w) => w.url().includes('mini.html') && !w.url().includes('todo=1'))
check('小窗存在', !!mini)
if (!mini) {
  await app.close()
  finish()
}
await mini.waitForLoadState('domcontentloaded')
await mini.waitForTimeout(2500)

/**
 * 「没有抖动」的正确判定。
 *
 * 展开/收起现在是**有意的平滑动画**（170ms 插值），
 * 过程中位置本来就会变，所以不能再用「只有一个值」来判抖动。
 * 真正的抖动是**来回反复**：先往上又往下又往上。
 * 这里判两件事：
 *   1 方向最多只变一次（单向推进，不来回）
 *   2 最后 3 个采样完全一致（已经停稳）
 */
const settledNoOscillation = (ys) => {
  const dirs = []
  for (let i = 1; i < ys.length; i++) {
    const d = Math.sign(ys[i] - ys[i - 1])
    if (d !== 0) dirs.push(d)
  }
  let flips = 0
  for (let i = 1; i < dirs.length; i++) if (dirs[i] !== dirs[i - 1]) flips++
  const tail = ys.slice(-3)
  const settled = tail.length === 3 && tail.every((v) => v === tail[0])
  return { ok: flips <= 1 && settled, flips, settled }
}

const workArea = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea)
const bounds = () =>
  app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find(
      (x) => x.webContents.getURL().includes('mini.html') && !x.webContents.getURL().includes('todo=1'),
    )
    return w ? w.getBounds() : null
  })

const moveMouse = (x, y) => {
  const ps = `
Add-Type @"
using System; using System.Runtime.InteropServices;
public class Mv { [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); }
"@
[Mv]::SetCursorPos(${x}, ${y})
`
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { stdio: 'ignore' })
  } catch {
    /* 拿不到鼠标就算了，后面靠主进程接口验证 */
  }
}

// ── B) 四条边都能贴靠 ──
const results = {}
for (const e of ['top', 'bottom', 'left', 'right']) {
  await mini.evaluate((edge) => window.api.mini.setDockEdge('', edge), e)
  await mini.waitForTimeout(700)
  results[e] = await bounds()
}
console.log('[B] 四边:', JSON.stringify(results))
check(
  '贴靠顶部：y 在工作区顶边',
  Math.abs(results.top.y - workArea.y) <= 2,
  `y=${results.top.y} 顶=${workArea.y}`,
)
check(
  '贴靠底部：窗口底边贴住工作区底边',
  Math.abs(results.bottom.y + results.bottom.height - (workArea.y + workArea.height)) <= 2,
  `底=${results.bottom.y + results.bottom.height} 工作区底=${workArea.y + workArea.height}`,
)
check('贴靠左侧：x 在工作区左边', Math.abs(results.left.x - workArea.x) <= 2, `x=${results.left.x}`)
check(
  '贴靠右侧：窗口右边贴住工作区右边',
  Math.abs(results.right.x + results.right.width - (workArea.x + workArea.width)) <= 2,
  `右=${results.right.x + results.right.width} 工作区右=${workArea.x + workArea.width}`,
)
// 不是只有「中间顶部」：沿边位置要保留窗口原本的坐标，而不是强行居中
const centerX = workArea.x + workArea.width / 2
check(
  '贴靠顶部不是强行居中（保留原位置）',
  Math.abs(results.top.x + results.top.width / 2 - centerX) > 5,
  `窗口中心=${results.top.x + results.top.width / 2} 屏幕中心=${centerX}`,
)

// 取消贴靠回到浮动
await mini.evaluate(() => window.api.mini.setDockEdge('', 'none'))
await mini.waitForTimeout(700)
const floated = await bounds()
const dockState = await mini.evaluate(() => window.api.mini.dock(''))
console.log('[B2] 取消贴靠:', JSON.stringify(floated), JSON.stringify(dockState))
check('取消贴靠后不再是贴靠状态', dockState?.edge === 'none', JSON.stringify(dockState))
check('取消贴靠后高度恢复正常', floated.height >= 120, String(floated.height))

// ── A) 悬停不抖动 ──
await mini.evaluate(() => window.api.mini.setDockEdge('', 'top'))
await mini.waitForTimeout(600)
await mini.evaluate(() => window.api.mini.setAutoHide('', true))
await mini.waitForTimeout(900)
const collapsed = await bounds()
const stripPx = collapsed.y + collapsed.height - workArea.y
console.log('[A] 收起:', JSON.stringify(collapsed), '可见:', stripPx)
check('自动收起后屏幕顶部只露一条', stripPx > 0 && stripPx <= 14, String(stripPx))

// 鼠标停在这条上：连续采样，位置必须稳定（抖动就是用户说的疯狂刷新）
const cx = Math.round(collapsed.x + collapsed.width / 2)
moveMouse(cx, workArea.y + 3)
const hoverYs = []
for (let i = 0; i < 10; i++) {
  await mini.waitForTimeout(200)
  hoverYs.push((await bounds()).y)
}
const hoverDistinct = [...new Set(hoverYs)]
console.log('[A] 悬停采样:', JSON.stringify(hoverYs))
check('悬停后展开（y 回到屏幕顶边）', Math.abs(hoverYs[hoverYs.length - 1] - workArea.y) <= 2, String(hoverYs[hoverYs.length - 1]))
const hoverJit = settledNoOscillation(hoverYs)
check('悬停期间不抖动（单向推进 + 已停稳，不来回）', hoverJit.ok, JSON.stringify({ ys: hoverYs, ...hoverJit }))

moveMouse(cx, workArea.y + 600)
const awayYs = []
for (let i = 0; i < 10; i++) {
  await mini.waitForTimeout(200)
  awayYs.push((await bounds()).y)
}
const awayDistinct = [...new Set(awayYs)]
console.log('[A] 移开采样:', JSON.stringify(awayYs))
check('移开后收起来', awayYs[awayYs.length - 1] < workArea.y, String(awayYs[awayYs.length - 1]))
const awayJit = settledNoOscillation(awayYs)
check('收起期间不抖动（单向推进 + 已停稳，不来回）', awayJit.ok, JSON.stringify({ ys: awayYs, ...awayJit }))

await mini.evaluate(() => window.api.mini.setAutoHide('', false))
await mini.waitForTimeout(600)

// ── C) 右键菜单不被截断 + 二级页能进出 ──
await mini.evaluate(() => {
  const el = document.querySelector('.mini-drag') ?? document.body
  const r = el.getBoundingClientRect()
  el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: r.x + 20, clientY: r.y + 8 }))
})
await mini.waitForTimeout(800)
const menuRoot = await mini.evaluate(() => {
  const m = document.querySelector('[role="menu"]')
  const r = m?.getBoundingClientRect()
  return {
    items: Array.from(m?.querySelectorAll('button') ?? []).map((b) => (b.textContent ?? '').trim()),
    h: r ? Math.round(r.height) : 0,
    bottom: r ? Math.round(r.bottom) : 0,
    winH: window.innerHeight,
  }
})
console.log('[C] 一级菜单:', JSON.stringify(menuRoot))
check('右键菜单出现', menuRoot.items.length > 0, JSON.stringify(menuRoot.items))
check(
  '一级菜单完整落在窗口内（不被截断）',
  menuRoot.h > 0 && menuRoot.h < menuRoot.winH && menuRoot.bottom <= menuRoot.winH,
  `菜单高 ${menuRoot.h} / 窗口高 ${menuRoot.winH} / 底 ${menuRoot.bottom}`,
)
check(
  '一级菜单有「贴靠屏幕边缘」入口',
  menuRoot.items.some((t) => t.includes('贴靠屏幕边缘')),
  JSON.stringify(menuRoot.items),
)

await mini.getByRole('menuitem', { name: /贴靠屏幕边缘/ }).click()
await mini.waitForTimeout(700)
const menuSub = await mini.evaluate(() => {
  const m = document.querySelector('[role="menu"]')
  const r = m?.getBoundingClientRect()
  return {
    items: Array.from(m?.querySelectorAll('button') ?? []).map((b) => (b.textContent ?? '').trim()),
    h: r ? Math.round(r.height) : 0,
    bottom: r ? Math.round(r.bottom) : 0,
    winH: window.innerHeight,
  }
})
console.log('[C] 二级菜单:', JSON.stringify(menuSub))
check('二级页打开了（菜单还在）', menuSub.items.length > 0, JSON.stringify(menuSub.items))
check(
  '二级页有四个方向和「不贴靠」',
  ['顶部', '底部', '左侧', '右侧', '不贴靠'].every((k) => menuSub.items.some((t) => t.includes(k))),
  JSON.stringify(menuSub.items),
)
check(
  '二级菜单也完整落在窗口内',
  menuSub.h > 0 && menuSub.h < menuSub.winH && menuSub.bottom <= menuSub.winH,
  `菜单高 ${menuSub.h} / 窗口高 ${menuSub.winH} / 底 ${menuSub.bottom}`,
)

// 点「右侧」应生效并回到一级页（菜单关闭）
await mini.getByRole('menuitem', { name: /^右侧$/ }).click()
await mini.waitForTimeout(900)
const afterRight = await bounds()
/**
 * 设计变更：菜单里选边现在等于「贴靠 + 收纳」——
 * 会同时开启自动收起，所以选完窗口立刻缩成一条边，只露 10px。
 * 因此不能再要求「窗口右边缘贴着屏幕右边」（那是不收起时的位置），
 * 正确的判据是：窗口左边缘贴在屏幕右边减去这条细边的位置。
 */
const rightDock = await mini.evaluate(() => window.api.mini.dock(''))
const stripW = 10
const expectLeft = workArea.x + workArea.width - stripW
console.log('[右侧] dock=', JSON.stringify(rightDock), 'bounds=', JSON.stringify(afterRight), '期望左边', expectLeft)
check(
  '在菜单里点「右侧」能贴到右边（收起态只露一条边）',
  rightDock.edge === 'right' && Math.abs(afterRight.x - expectLeft) <= 2,
  `左边=${afterRight.x} 期望 ${expectLeft}（edge=${rightDock.edge}）`,
)
check('点「右侧」后自动收起已开启（这就是「收纳」）', rightDock.autoHide === true, JSON.stringify(rightDock))
const menusAfter = await mini.evaluate(() => document.querySelectorAll('[role="menu"]').length)
check('选完方向后菜单自动关闭', menusAfter === 0, String(menusAfter))

await mini.evaluate(() => window.api.mini.setDockEdge('', 'none'))
await app.close()
clear()
rmSync(desktop, { recursive: true, force: true })
check('测试数据已清理', !existsSync(desktop))

finish()
