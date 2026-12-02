/**
 * 待办小窗「收起显示 / 悬停展开」回归测试
 *
 * 用户原话（0.1.79 反馈）：
 *   「待办小窗缩小显示有问题啊，而且不靠近屏幕边缘也缩小了，
 *     鼠标移到那边也展开不了，非常严重的bug」
 *
 * 根因（本次修复）：主进程和界面各自推导「该不该收起」，规则还不一样 ——
 *   · 主进程：钉住 = 永远展开 → 窗口 300×152 完整留在屏幕里；
 *   · 界面  ：只看「贴靠 + 收纳」→ 以为该收起，于是在窗口内部（离屏幕顶边 142px）
 *             画了一条 10px 收起条，真正的面板内容一个像素都没渲染；
 *   · 钉住时主进程不盯鼠标 → 那条假收起条永远展不开，面板等于废掉。
 *
 * 本套用**用户真实库里的设置组合**（钉住 + 收纳同时为真）起跑，逐条判定：
 *  A 这种组合下必须显示完整面板，且不能出现「离边缘很远的假收起条」
 *  B 取消钉住并开启收纳后，真的能收起（只露一条、贴边）并能悬停展开、移开再收起
 *  C 四条边（上/下/左/右）收起位置都贴在对应边，悬停都能展开
 *  D 重启后（脏状态仍在库里）依旧自洽
 *  E 面板没有前端报错
 *
 * 断言只认实测数值，不降标准。
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, rmSync, existsSync } from 'node:fs'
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
rmSync(desktop, { recursive: true, force: true })
mkdirSync(desktop, { recursive: true })
mkdirSync(join(root, 'userdata'), { recursive: true })

/** 用户真实库里的组合：钉住 + 收纳 同时为真（旧版本允许这么存） */
const USER_STATE = {
  'miniDock:todo': 'top',
  'miniAutoHide:todo': '1',
  'miniPinOpen:todo': '1',
  'miniHeight:todo': '152',
  'miniWidth:todo': '300',
  'miniPos:todo': JSON.stringify({ x: 1352, y: 0 }),
  'miniUserSized:todo': '1',
  'miniOnTop:todo': '0',
  todoEnabled: '1',
  miniEnabled: '0',
  miniOnTop: '0',
  miniPinned: '[]',
  miniFiles: '[]',
  theme: 'light',
  reduceMotion: '0',
}

/** 把设置写成用户那套（每次都覆盖，避免序列之间互相污染） */
function seed(dbFile = dbPath()) {
  const db = new DatabaseSync(dbFile)
  const set = (k, v) => {
    db.prepare('DELETE FROM settings WHERE key = ?').run(k)
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(k, String(v))
  }
  for (const [k, v] of Object.entries(USER_STATE)) set(k, v)
  // 待办内容自己造，避免历史数据影响「面板真的有内容」的判定。
  // 必须**在启动前**写进去：面板启动时就加载列表，中途加的它要等 30 秒轮询才会显示。
  try {
    db.prepare('DELETE FROM todos').run()
    const cols = db.prepare('PRAGMA table_info(todos)').all().map((c) => c.name)
    if (cols.includes('due') && cols.includes('created_at')) {
      const ins = db.prepare('INSERT INTO todos (text, priority, due, done_at, created_at) VALUES (?, ?, ?, NULL, ?)')
      ins.run('回归测试-紧急', 2, '2026-12-02', Date.now() - 2000)
      ins.run('回归测试-重要', 1, '2026-12-02', Date.now() - 1000)
      ins.run('回归测试-普通', 0, '2026-12-02', Date.now())
    }
  } catch {
    /* 旧库可能没有这张表 */
  }
  try {
    db.prepare('DELETE FROM moves').run()
  } catch {
    /* ignore */
  }
  // 跳过欢迎框 / 新手引导（否则遮罩挡住一切）
  set('freshAskedAt', '2026-01-01T00:00:00.000Z')
  set('tourDone', '1')
  db.close()
}

seed()

const park = (x, y) => {
  const ps = `
Add-Type @"
using System; using System.Runtime.InteropServices;
public class Dw { [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); }
"@
[Dw]::SetCursorPos(${x}, ${y})
`
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { stdio: 'ignore' })
  } catch {
    /* 挪不动就算了，后面的数值会如实反映 */
  }
}
const FAR = [900, 700]

const launch = async () => {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  /**
   * 必须显式给 --user-data-dir：
   * 默认 userData 与「已安装版」共用，已安装版在跑时新实例会直接退出
   * （表现就是 Playwright 报 Process failed to launch）。
   */
  return electron.launch({
    args: ['.', `--user-data-dir=${join(root, 'userdata')}`, '--no-sandbox'],
    cwd: process.cwd(),
    env,
  })
}

const findTodo = (app) => app.windows().find((w) => w.url().includes('todo=1'))

const boundsOf = (app) =>
  app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('todo=1'))
    return w ? w.getBounds() : null
  })

const domOf = (todo) =>
  todo.evaluate(() => {
    const strip = document.querySelector('.mini-dock-strip')
    const shell = document.querySelector('.mini-shell')
    const sr = strip?.getBoundingClientRect()
    const hr = shell?.getBoundingClientRect()
    return {
      hasStrip: !!strip,
      strip: sr ? { x: Math.round(sr.x), y: Math.round(sr.y), w: Math.round(sr.width), h: Math.round(sr.height) } : null,
      hasShell: !!shell,
      shellH: hr ? Math.round(hr.height) : 0,
      winH: window.innerHeight,
      winW: window.innerWidth,
      text: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 200),
      hasInput: !!document.querySelector('input[placeholder*="添加待办"]'),
      pinnedPressed: document.querySelector('[aria-label="取消钉住"]')?.getAttribute('aria-pressed') ?? null,
    }
  })

const stateOf = (page) => page.evaluate(() => window.api.mini.dock('todo'))

/** 窗口落在工作区里的可见尺寸 */
const visibleOf = (b, area) => {
  const w = Math.max(0, Math.min(b.x + b.width, area.x + area.width) - Math.max(b.x, area.x))
  const h = Math.max(0, Math.min(b.y + b.height, area.y + area.height) - Math.max(b.y, area.y))
  return { w, h }
}

/** 轮询直到条件成立（默认 4s），返回最后一次实测值 */
const until = async (fn, ok, maxMs = 4000, step = 150) => {
  const t0 = Date.now()
  let last
  while (Date.now() - t0 < maxMs) {
    last = await fn()
    if (ok(last)) return last
    await new Promise((r) => setTimeout(r, step))
  }
  return last
}

const app = await launch()
let page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)
await page.waitForTimeout(2500)
park(...FAR)
await page.waitForTimeout(800)

let todo = findTodo(app)
check('A1 待办小窗出现', !!todo, app.windows().map((w) => w.url().split('/').pop()).join(' | '))
if (!todo) {
  await app.close()
  finish()
}
await todo.waitForLoadState('domcontentloaded')
const errors = []
todo.on('pageerror', (e) => errors.push(String(e).slice(0, 200)))

// 待办内容是启动前就写进库的（见 seed()），这里等它渲染出来
await until(() => domOf(todo), (d) => d.text.includes('回归测试-重要'), 6000)
park(...FAR)
await todo.waitForTimeout(600)

const area = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea)
console.log('[环境] 工作区:', JSON.stringify(area))

// ── A) 用户真实组合（钉住 + 收纳）必须显示完整面板 ──────────────
{
  const b = await boundsOf(app)
  const d = await domOf(todo)
  const st = await stateOf(page)
  const vis = visibleOf(b, area)
  console.log('[A] bounds=', JSON.stringify(b), 'visible=', JSON.stringify(vis))
  console.log('[A] DOM=', JSON.stringify(d))
  console.log('[A] dock=', JSON.stringify(st))

  check('A2 窗口完整留在屏幕内（没有被挪出去）', vis.h === b.height && vis.w === b.width, `可见 ${vis.w}×${vis.h} / 窗口 ${b.width}×${b.height}`)
  check('A3 贴在工作区顶边', Math.abs(b.y - area.y) <= 2, `y=${b.y} 顶=${area.y}`)
  check('A4 渲染的是完整面板（不是收起条）', d.hasShell && !d.hasStrip, JSON.stringify({ shell: d.hasShell, strip: d.hasStrip }))
  check('A5 面板高度正常（大于 100px）', d.shellH > 100, `shell 高 ${d.shellH}`)
  check(
    'A6 面板内容真的在（标题 + 输入框 + 待办条目）',
    d.text.includes('今日待办') && d.hasInput && d.text.includes('回归测试-重要'),
    JSON.stringify({ title: d.text.includes('今日待办'), input: d.hasInput, item: d.text.includes('回归测试-重要') }),
  )
  check(
    'A7 主进程状态自洽：钉住时一定是展开（钉住优先于收纳）',
    st?.pinned === true && st?.expanded === true && st?.autoHide === true,
    JSON.stringify(st),
  )
  check('A8 标题栏钉住按钮处于选中态', d.pinnedPressed === 'true', String(d.pinnedPressed))

  /**
   * A9 关键回归：旧 bug 里那条假收起条在窗口底部（屏幕 y≈142）。
   * 鼠标停到那个位置，既不能缩、也不能出现收起条。
   */
  const fakeY = b.y + b.height - 5
  park(b.x + Math.round(b.width / 2), fakeY)
  await todo.waitForTimeout(1500)
  const b2 = await boundsOf(app)
  const d2 = await domOf(todo)
  const vis2 = visibleOf(b2, area)
  console.log('[A9] 鼠标停在旧假收起条位置后 bounds=', JSON.stringify(b2), 'DOM=', JSON.stringify({ hasStrip: d2.hasStrip, hasShell: d2.hasShell }))
  check('A9 鼠标停在窗口底部不会把它缩成一条', vis2.h === b2.height && d2.hasShell && !d2.hasStrip, `可见高 ${vis2.h} / 窗口高 ${b2.height} strip=${d2.hasStrip}`)
  park(...FAR)
  await todo.waitForTimeout(800)
}

// ── B) 取消钉住 + 开收纳 → 真的收起、悬停展开、移开再收起 ─────────
{
  await page.evaluate(async () => {
    await window.api.mini.setPinOpen('todo', false)
    await window.api.mini.setAutoHide('todo', true)
  })
  park(...FAR)
  const b = await until(() => boundsOf(app), (x) => visibleOf(x, area).h > 0 && visibleOf(x, area).h <= 14, 4000)
  const d = await domOf(todo)
  const st = await stateOf(page)
  const vis = visibleOf(b, area)
  console.log('[B] 收起 bounds=', JSON.stringify(b), 'visible=', JSON.stringify(vis), 'DOM=', JSON.stringify(d), 'dock=', JSON.stringify(st))

  check('B1 收起后只露一条（1..14px）', vis.h >= 1 && vis.h <= 14, String(vis.h))
  check('B2 露出的这一条贴在工作区顶边', Math.abs(vis.h - (b.y + b.height - area.y)) <= 2, `露出 ${vis.h}，窗口底 ${b.y + b.height}`)
  check('B3 收起条画在屏幕边缘（不是窗口内部）', d.hasStrip && d.strip !== null && b.y + d.strip.y <= area.y + 12, `strip 屏幕 y=${d.strip ? b.y + d.strip.y : '无'}`)
  check('B4 主进程状态是「已收起」', st?.expanded === false && st?.pinned === false && st?.autoHide === true, JSON.stringify(st))

  // 鼠标移到那条上 → 展开
  const sx = b.x + Math.round((d.strip?.x ?? 0) + (d.strip?.w ?? b.width) / 2)
  const sy = b.y + Math.round((d.strip?.y ?? 0) + (d.strip?.h ?? 10) / 2)
  park(sx, sy)
  const bOpen = await until(
    () => boundsOf(app),
    (x) => Math.abs(x.y - area.y) <= 2 && x.height > 100,
    4000,
  )
  const dOpen = await domOf(todo)
  const stOpen = await stateOf(page)
  console.log('[B] 悬停后 bounds=', JSON.stringify(bOpen), 'DOM=', JSON.stringify({ hasShell: dOpen.hasShell, shellH: dOpen.shellH }), 'dock=', JSON.stringify(stOpen))
  check('B5 鼠标移到收起条上能展开（回到屏幕顶边 + 完整高度）', Math.abs(bOpen.y - area.y) <= 2 && bOpen.height > 100, `y=${bOpen.y} 高=${bOpen.height}`)
  check('B6 展开后渲染完整面板', dOpen.hasShell && dOpen.shellH > 100, JSON.stringify({ hasShell: dOpen.hasShell, shellH: dOpen.shellH }))
  check('B7 展开后主进程状态一致', stOpen?.expanded === true, JSON.stringify(stOpen))

  // 移开 → 再收起
  park(...FAR)
  const bClose = await until(() => boundsOf(app), (x) => visibleOf(x, area).h >= 1 && visibleOf(x, area).h <= 14, 5000)
  const visClose = visibleOf(bClose, area)
  console.log('[B] 移开后 bounds=', JSON.stringify(bClose), 'visible=', JSON.stringify(visClose))
  check('B8 鼠标移开后重新收起（仍然贴边、只露一条）', visClose.h >= 1 && visClose.h <= 14, String(visClose.h))
}

// ── C) 四条边：收起位置贴边 + 悬停都能展开 ─────────────────────
for (const edge of ['top', 'bottom', 'left', 'right']) {
  const vertical = edge === 'top' || edge === 'bottom'
  await page.evaluate((e) => window.api.mini.setDockEdge('todo', e), edge)
  park(...FAR)
  await page.waitForTimeout(500)
  const b = await until(
    () =>
      boundsOf(app).then((x) => (x ? { ...x, vis: visibleOf(x, area) } : null)),
    (x) => !!x && (vertical ? x.vis.h >= 1 && x.vis.h <= 14 && x.vis.w === x.width : x.vis.w >= 1 && x.vis.w <= 14 && x.vis.h === x.height),
    4000,
  )
  const d = await domOf(todo)
  const vis = visibleOf(b, area)
  console.log(`[C:${edge}] bounds=`, JSON.stringify(b), 'visible=', JSON.stringify(vis), 'strip=', JSON.stringify(d.strip))

  if (vertical) {
    check(
      `C-${edge} 收起后只露一条（高 ≤14px、宽度完整）`,
      vis.h >= 1 && vis.h <= 14 && vis.w === b.width,
      JSON.stringify(vis),
    )
  } else {
    check(
      `C-${edge} 收起后只露一条（宽 ≤14px、高度完整）`,
      vis.w >= 1 && vis.w <= 14 && vis.h === b.height,
      JSON.stringify(vis),
    )
  }
  check(`C-${edge} 收起时画了收起条`, d.hasStrip, JSON.stringify(d.strip))

  // 露出的那一条必须贴着对应屏幕边（这是用户能看到、能碰到的那 10px）
  if (edge === 'top') {
    check('C-top 贴住工作区顶边', Math.abs(b.y + b.height - (area.y + vis.h)) <= 2, `窗口底=${b.y + b.height} 期望=${area.y + vis.h}`)
    check('C-top 收起条在屏幕顶边', b.y + (d.strip?.y ?? -999) <= area.y + 2, `strip 屏幕 y=${b.y + (d.strip?.y ?? -999)}`)
  } else if (edge === 'bottom') {
    check('C-bottom 贴住工作区底边', Math.abs(b.y - (area.y + area.height - vis.h)) <= 2, `y=${b.y} 期望=${area.y + area.height - vis.h}`)
    check(
      'C-bottom 收起条在屏幕底边',
      b.y + (d.strip?.y ?? -999) + (d.strip?.h ?? 0) >= area.y + area.height - 2,
      `strip 底=${b.y + (d.strip?.y ?? 0) + (d.strip?.h ?? 0)} 期望=${area.y + area.height}`,
    )
  } else if (edge === 'left') {
    check('C-left 贴住工作区左边', Math.abs(b.x + b.width - (area.x + vis.w)) <= 2, `窗口右=${b.x + b.width} 期望=${area.x + vis.w}`)
    check('C-left 收起条在屏幕左边', b.x + (d.strip?.x ?? -999) <= area.x + 2, `strip 屏幕 x=${b.x + (d.strip?.x ?? -999)}`)
  } else {
    check('C-right 贴住工作区右边', Math.abs(b.x - (area.x + area.width - vis.w)) <= 2, `x=${b.x} 期望=${area.x + area.width - vis.w}`)
    check(
      'C-right 收起条在屏幕右边',
      b.x + (d.strip?.x ?? -999) + (d.strip?.w ?? 0) >= area.x + area.width - 2,
      `strip 右=${b.x + (d.strip?.x ?? 0) + (d.strip?.w ?? 0)} 期望=${area.x + area.width}`,
    )
  }

  // 悬停那条 → 展开并且贴合这条边
  const sx = b.x + Math.round((d.strip?.x ?? 0) + (d.strip?.w ?? 8) / 2)
  const sy = b.y + Math.round((d.strip?.y ?? 0) + (d.strip?.h ?? 8) / 2)
  park(sx, sy)
  const bOpen = await until(
    () =>
      boundsOf(app).then((x) => (x ? { ...x, vis: visibleOf(x, area) } : null)),
    (x) => !!x && x.vis.h === x.height && x.vis.w === x.width && x.height > 100,
    4000,
  )
  const dOpen = await domOf(todo)
  const visOpen = visibleOf(bOpen, area)
  console.log(`[C:${edge}] 悬停后 bounds=`, JSON.stringify(bOpen), 'DOM=', JSON.stringify({ hasShell: dOpen.hasShell }))
  check(
    `C-${edge} 悬停能展开成完整窗口`,
    visOpen.h === bOpen.height && visOpen.w === bOpen.width && dOpen.hasShell && bOpen.height > 100,
    `可见 ${visOpen.w}×${visOpen.h} / 窗口 ${bOpen.width}×${bOpen.height} shell=${dOpen.hasShell}`,
  )
  if (edge === 'top') check('C-top 展开后 y 回到顶边', Math.abs(bOpen.y - area.y) <= 2, String(bOpen.y))
  if (edge === 'bottom')
    check('C-bottom 展开后底边贴住', Math.abs(bOpen.y + bOpen.height - (area.y + area.height)) <= 2, String(bOpen.y + bOpen.height))
  if (edge === 'left') check('C-left 展开后左边贴住', Math.abs(bOpen.x - area.x) <= 2, String(bOpen.x))
  if (edge === 'right')
    check('C-right 展开后右边贴住', Math.abs(bOpen.x + bOpen.width - (area.x + area.width)) <= 2, String(bOpen.x + bOpen.width))

  park(...FAR)
  await page.waitForTimeout(1500)
}

// ── D) 重启后（脏状态还在库里）仍然自洽 ─────────────────────────
{
  await page.evaluate(async () => {
    // 复刻旧版本留下的脏组合：钉住 + 收纳同时为真
    await window.api.mini.setPinOpen('todo', false)
    await window.api.mini.setAutoHide('todo', false)
    await window.api.mini.setPinOpen('todo', true)
  })
  await page.waitForTimeout(600)
  await app.close()
  await new Promise((r) => setTimeout(r, 1500))
  // 直接把「钉住 + 收纳」都写成 1，模拟旧版本用户的库
  seed()
  park(...FAR)

  const app2 = await launch()
  page = await app2.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await waitUiReady(page)
  await page.waitForTimeout(3000)
  park(...FAR)
  await page.waitForTimeout(1000)
  todo = findTodo(app2)
  check('D1 重启后待办窗口还在', !!todo, app2.windows().map((w) => w.url().split('/').pop()).join(' | '))
  if (todo) {
    await todo.waitForLoadState('domcontentloaded')
    todo.on('pageerror', (e) => errors.push(String(e).slice(0, 200)))
    await todo.waitForTimeout(1200)
    const b = await boundsOf(app2)
    const d = await domOf(todo)
    const st = await stateOf(page)
    const vis = visibleOf(b, area)
    console.log('[D] bounds=', JSON.stringify(b), 'visible=', JSON.stringify(vis), 'DOM=', JSON.stringify(d), 'dock=', JSON.stringify(st))
    check('D2 重启后仍完整显示（没有被缩成一条）', vis.h === b.height && d.hasShell && !d.hasStrip, `可见高 ${vis.h} / 窗口高 ${b.height} shell=${d.hasShell} strip=${d.hasStrip}`)
    check(
      'D3 重启后状态仍然自洽（钉住 → 展开）',
      st?.pinned === true && st?.expanded === true && st?.autoHide === true,
      JSON.stringify(st),
    )
  }
  check('E1 待办面板没有前端报错', errors.length === 0, JSON.stringify(errors.slice(0, 3)))

  await page.evaluate(() => window.api.mini.setPinOpen('todo', false).catch(() => {}))
  await app2.close()
}

// ── 收尾：清掉本套写过的设置，别影响别的用例 ─────────────────────
try {
  const db = new DatabaseSync(dbPath())
  db.prepare("DELETE FROM settings WHERE key LIKE 'miniDock:%'").run()
  db.prepare("DELETE FROM settings WHERE key LIKE 'miniAutoHide:%'").run()
  db.prepare("DELETE FROM settings WHERE key LIKE 'miniPinOpen:%'").run()
  db.prepare("DELETE FROM settings WHERE key LIKE 'miniPos:%'").run()
  db.prepare("DELETE FROM settings WHERE key LIKE 'miniHeight:%'").run()
  db.prepare("DELETE FROM settings WHERE key LIKE 'miniWidth:%'").run()
  db.prepare("DELETE FROM settings WHERE key LIKE 'miniUserSized:%'").run()
  db.prepare('DELETE FROM todos').run()
  db.close()
} catch {
  /* 清不掉不影响判定 */
}
rmSync(desktop, { recursive: true, force: true })
check('测试数据已清理', !existsSync(desktop))

finish()
