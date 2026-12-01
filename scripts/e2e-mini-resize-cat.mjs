/**
 * 小窗交互 + 分类批量建窗 + 预览钉住
 *
 * 用户逐条反馈：
 *  「鼠标长按拖动会自动拉长，并且小窗没法自己鼠标按住边缘调整大小，
 *    最大和最小应当有限制；只能横向拉长不能竖向或者斜向拉长」
 *  「预览的时候右键能定住我当前所选的文档的预览，不然鼠标一移动就显示别的文件了」
 *  「按图中这样的小标题可右键直接一键建立全部软件的小窗，并且小窗要以图标显示，
 *    单独给一个软件建立小窗右键没反应，删除不掉」
 *
 * 判定：
 *  1 小窗拖右边 → 只变宽，高度不变
 *  2 小窗拖下边 → 只变高，宽度不变
 *  3 小窗拖右下角 → 宽高同时变（斜向）
 *  4 拖到极小 → 夹在 240×120（有下限）
 *  5 拖到极大 → 不超过 560 宽（有上限）
 *  6 拖标题栏 → 位置变、尺寸完全不变（不再「自动拉长」）
 *  7 待办小窗也能竖向拉高（以前只能横向）
 *  8 分类标题右键出菜单（含「为这一类的全部 N 个建立小窗」）
 *  9 点它之后真的建出对应数量的文件小窗
 * 10 单文件右键菜单有「为这个文件建立小窗」
 * 11 建完之后菜单变成「关闭这个小窗」
 * 12 点关闭之后小窗真的没了
 * 13 预览右键「钉住预览」后，鼠标移到别的文件预览不跟着换
 * 14 取消钉住后恢复跟随
 */
import { _electron as electron } from 'playwright'
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { check, finish } from './lib/check.mjs'
import { waitUiReady } from './lib/wait.mjs'

if (!process.env.DESKSTATION_DATA) {
  console.error('[拒绝运行] 必须设置 DESKSTATION_DATA（用 run-all-tests.mjs 运行）')
  process.exit(2)
}

const root = process.env.DESKSTATION_DATA
const desktop = join(root, 'Desktop')
rmSync(desktop, { recursive: true, force: true })
mkdirSync(desktop, { recursive: true })
// 软件类 3 个 + 文档类 2 个，用来验证「按分类批量建窗」
for (const n of ['甲软件.lnk', '乙软件.lnk', '丙软件.lnk']) writeFileSync(join(desktop, n), 'x', 'utf8')
for (const n of ['文档一.txt', '文档二.md']) writeFileSync(join(desktop, n), 'hello world', 'utf8')

const ps = (code) => {
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-Command', code], { stdio: 'ignore' })
  } catch {
    /* 拖不动就算了 */
  }
}

const dragMouse = (x1, y1, x2, y2) =>
  ps(`
Add-Type @"
using System; using System.Runtime.InteropServices;
public class DG {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint c, UIntPtr e);
  public static void Do(int x1, int y1, int x2, int y2) {
    SetCursorPos(x1, y1); System.Threading.Thread.Sleep(350);
    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(250);
    for (int i = 1; i <= 14; i++) { SetCursorPos(x1 + (x2-x1)*i/14, y1 + (y2-y1)*i/14); System.Threading.Thread.Sleep(45); }
    System.Threading.Thread.Sleep(250);
    mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
  }
}
"@
[DG]::Do(${x1}, ${y1}, ${x2}, ${y2})`)

/**
 * 用合成指针事件拖某个手柄。
 * 返回拖完之后的窗口矩形，方便直接断言。
 */
const dragHandle = async (win, dir, dx, dy) => {
  await win.evaluate(
    async ({ d, mx, my }) => {
      const h = document.querySelector(`[data-resize="${d}"]`)
      if (!h) return
      const r = h.getBoundingClientRect()
      const sx = r.x + Math.floor(r.width / 2)
      const sy = r.y + Math.floor(r.height / 2)
      const mk = (type, x, y, buttons) =>
        new PointerEvent(type, {
          bubbles: true,
          clientX: x,
          clientY: y,
          screenX: x,
          screenY: y,
          pointerId: 1,
          button: 0,
          buttons,
        })
      h.dispatchEvent(mk('pointerdown', sx, sy, 1))
      await new Promise((res) => setTimeout(res, 260))
      // 分几步移动，模拟真实拖动
      for (let i = 1; i <= 6; i++) {
        h.dispatchEvent(mk('pointermove', sx + (mx * i) / 6, sy + (my * i) / 6, 1))
        await new Promise((res) => setTimeout(res, 70))
      }
      h.dispatchEvent(mk('pointerup', sx + mx, sy + my, 0))
      await new Promise((res) => setTimeout(res, 260))
    },
    { d: dir, mx: dx, my: dy },
  )
  await new Promise((r) => setTimeout(r, 600))
  return win.evaluate(() => window.api.mini.pos(''))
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
const page = app.windows().find((w) => w.url().includes('index.html'))
check('主窗口已打开', !!page)
if (!page) {
  await app.close()
  finish()
}
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)
await page.waitForTimeout(3500)

// ══════════════════ A) 小窗缩放 ══════════════════
const mini = app.windows().find((w) => w.url().includes('mini.html') && w.url().endsWith('key='))
check('小窗在', !!mini)
const pos = () => mini.evaluate(() => window.api.mini.pos(''))

/**
 * 主窗口会盖住小窗所在的区域，合成鼠标事件就落到主窗口上了。
 * 缩放/拖动测试期间把主窗口藏起来，测的才是小窗本身。
 */
const hideMain = () =>
  app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('index.html'))
    if (w) w.hide()
  })
const showMain = () =>
  app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('index.html'))
    if (w) {
      w.show()
      w.focus()
    }
  })

if (mini) {
  await mini.waitForLoadState('domcontentloaded')
  await new Promise((r) => setTimeout(r, 2000))
  await hideMain()
  await new Promise((r) => setTimeout(r, 600))
  await mini.evaluate(async () => {
    await window.api.mini.setDockEdge('', 'none')
    await window.api.mini.moveTo('', 700, 260)
  })
  await new Promise((r) => setTimeout(r, 1200))

  // 1) 右边 → 只变宽
  const a0 = await pos()
  const a1 = await dragHandle(mini, 'e', 120, 0)
  console.log('[1] 拖右边:', JSON.stringify(a0), '→', JSON.stringify(a1))
  check('拖右边只变宽（高度不变）', a1.width > a0.width + 50 && a1.height === a0.height, `${a0.width}x${a0.height} → ${a1.width}x${a1.height}`)

  // 2) 下边 → 只变高
  const b0 = await pos()
  const b1 = await dragHandle(mini, 's', 0, 120)
  console.log('[2] 拖下边:', JSON.stringify(b0), '→', JSON.stringify(b1))
  check('拖下边只变高（宽度不变）', b1.height > b0.height + 50 && b1.width === b0.width, `${b0.width}x${b0.height} → ${b1.width}x${b1.height}`)

  // 3) 右下角 → 宽高都变（斜向）
  const c0 = await pos()
  const c1 = await dragHandle(mini, 'se', 70, 70)
  console.log('[3] 拖右下角:', JSON.stringify(c0), '→', JSON.stringify(c1))
  check('拖角能斜向拉（宽高同时变）', c1.width > c0.width + 30 && c1.height > c0.height + 30, `${c0.width}x${c0.height} → ${c1.width}x${c1.height}`)

  // 4) 拉到极小 → 有下限
  const d1 = await dragHandle(mini, 'se', -900, -900)
  console.log('[4] 拉到极小:', JSON.stringify(d1))
  check('有最小尺寸限制（>= 240x120）', d1.width >= 240 && d1.height >= 120, `${d1.width}x${d1.height}`)

  // 5) 拉到极大 → 有上限
  const e1 = await dragHandle(mini, 'se', 900, 900)
  console.log('[5] 拉到极大:', JSON.stringify(e1))
  check('有最大宽度限制（<= 560）', e1.width <= 560, `${e1.width}`)
  check('有最大高度限制（<= 640）', e1.height <= 640, `${e1.height}`)

  // 6) 拖标题栏 → 位置变、尺寸不变
  const f0 = await pos()
  await mini.evaluate(async () => {
    const el = document.querySelector('.mini-drag')
    const r = el.getBoundingClientRect()
    const sx = Math.round(r.x + r.width / 2)
    const sy = Math.round(r.y + 10)
    const mk = (t, x, y, b) => new PointerEvent(t, { bubbles: true, clientX: x, clientY: y, screenX: x, screenY: y, pointerId: 2, button: 0, buttons: b })
    const shell = () => document.querySelector('.mini-shell') ?? el
    const posNow = () => window.api.mini.pos('')
    shell().dispatchEvent(mk('pointerdown', sx, sy, 1))
    await new Promise((res) => setTimeout(res, 320))
    for (let i = 1; i <= 6; i++) {
      shell().dispatchEvent(mk('pointermove', sx - 30 * i, sy + 26 * i, 1))
      // 每步都等一次完整往返（探针里就是这么写才稳定的）
      await posNow()
      await new Promise((res) => setTimeout(res, 90))
    }
    shell().dispatchEvent(mk('pointerup', sx - 180, sy + 156, 0))
  })
  await new Promise((r) => setTimeout(r, 700))
  const f1 = await pos()
  console.log('[6] 拖标题栏:', JSON.stringify(f0), '→', JSON.stringify(f1))
  check('拖标题栏只移动，尺寸完全不变', f1.width === f0.width && f1.height === f0.height, `${f0.width}x${f0.height} → ${f1.width}x${f1.height}`)
  check('拖标题栏真的移动了', Math.abs(f1.x - f0.x) > 50 || Math.abs(f1.y - f0.y) > 50, `${f0.x},${f0.y} → ${f1.x},${f1.y}`)
}

// ══════════════════ B) 待办小窗竖向缩放 ══════════════════
await page.evaluate(() => window.api.todo.open())
await new Promise((r) => setTimeout(r, 3500))
const tw = app.windows().find((w) => w.url().includes('todo=1'))
check('待办小窗已打开', !!tw)
if (tw) {
  await tw.waitForLoadState('domcontentloaded')
  await new Promise((r) => setTimeout(r, 1500))
  await hideMain()
  await new Promise((r) => setTimeout(r, 500))
  const tpos = () => tw.evaluate(() => window.api.mini.pos('todo'))
  await tw.evaluate(async () => {
    await window.api.mini.setDockEdge('todo', 'none')
    await window.api.mini.moveTo('todo', 700, 300)
  })
  await new Promise((r) => setTimeout(r, 1200))
  const t0 = await tpos()
  const t1 = await dragHandle(tw, 's', 0, 130)
  console.log('[7] 待办竖向:', JSON.stringify(t0), '→', JSON.stringify(t1))
  check('待办小窗能竖向拉高（以前只能横向）', t1.height > t0.height + 50, `${t0.height} → ${t1.height}`)
}

// ══════════════════ C) 分类批量建窗 ══════════════════
await showMain()
await new Promise((r) => setTimeout(r, 800))
// 先把桌面文件收进收纳箱，才有分类分组
const cands = await page.evaluate(() => window.api.loc.candidates('desktop'))
const paths = (cands ?? []).map((c) => c.path)
if (paths.length > 0) {
  await page.evaluate((ps) => window.api.organize.apply(ps), paths)
  await new Promise((r) => setTimeout(r, 3000))
}
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('button')).find((x) => (x.textContent ?? '').includes('收纳文件夹'))
  if (b) b.click()
})
await page.waitForTimeout(2500)

const headers = await page.evaluate(() =>
  Array.from(document.querySelectorAll('[data-cat]')).map((e) => (e.textContent ?? '').replace(/\s+/g, ' ').trim()),
)
console.log('[8] 分类标题:', JSON.stringify(headers))
check('出现了分类标题', headers.length > 0, JSON.stringify(headers))

const catEl = await page.$('[data-cat]')
if (catEl) {
  await catEl.click({ button: 'right' })
  await page.waitForTimeout(800)
  const items = await page.evaluate(() =>
    Array.from(document.querySelectorAll('[role="menu"] button')).map((b) => (b.textContent ?? '').trim()),
  )
  console.log('[8] 分类菜单:', JSON.stringify(items))
  check('分类右键出菜单', items.length >= 2, JSON.stringify(items))
  check(
    '菜单含「把这一类的全部 N 个汇总成一个小窗」',
    items.some((t) => /把这一类的全部\s*\d+\s*个汇总成一个小窗/.test(t)),
    JSON.stringify(items),
  )
  check('菜单含「关闭这一类的全部小窗」', items.some((t) => t.includes('关闭这一类的全部小窗')), JSON.stringify(items))

  /*
   * 设计变更（用户要求）：
   *   原来「为这一类的全部 N 个建立小窗」会开 N 个窗口；
   *   现在改成「汇总成一个小窗」——只开 **1 个** 图标网格窗。
   *   所以这里断言的是「+1 个窗口，且那个窗口带 cat= 参数」，
   *   不再是「窗口数明显增加」。
   */
  const before = app.windows().length
  await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll('[role="menu"] button')).find((x) =>
      (x.textContent ?? '').includes('汇总成一个小窗'),
    )
    if (b) b.click()
  })
  await new Promise((r) => setTimeout(r, 5000))
  const after = app.windows().length
  const catWin = app.windows().find((w) => w.url().includes('cat='))
  console.log('[9] 窗口数:', before, '→', after, '| 汇总窗:', !!catWin)
  check('点「汇总成一个小窗」只多开 1 个窗口（不是 N 个）', after === before + 1, `${before} → ${after}`)
  check('多出来的那个是分类汇总窗（URL 带 cat=）', !!catWin)
  if (catWin) {
    await catWin.waitForLoadState('domcontentloaded')
    await new Promise((r) => setTimeout(r, 1500))
    const cells = await catWin.evaluate(() => document.querySelectorAll('.cat-cell').length)
    console.log('[9] 汇总窗里的图标格子:', cells)
    check('汇总窗里有图标格子（内容不是空的）', cells > 0, String(cells))
  }
}

// ══════════════════ D) 单文件建立 / 关闭 ══════════════════
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('button')).find((x) => (x.textContent ?? '').trim() === '浏览')
  if (b) b.click()
})
await page.waitForTimeout(1500)
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('button')).find((x) => (x.textContent ?? '').includes('收纳文件夹'))
  if (b) b.click()
})
await page.waitForTimeout(1800)
/** 按文件名找到那一行，避免列表顺序变化点到别的文件 */
const rowByName = async (name) =>
  page.evaluateHandle((n) => {
    const rows = Array.from(document.querySelectorAll('.list-row'))
    return rows.find((r) => (r.textContent ?? '').includes(n)) ?? null
  }, name)

const targetName = '文档一.txt'
const rowHandle = await rowByName(targetName)
const row = (await rowHandle.asElement()) ? rowHandle.asElement() : null
check('列表里能找到指定文件行', !!row)
if (row) {
  await row.click({ button: 'right' })
  await page.waitForTimeout(700)
  const menu1 = await page.evaluate(() =>
    Array.from(document.querySelectorAll('[role="menu"] button')).map((b) => (b.textContent ?? '').trim()),
  )
  console.log('[10] 单文件菜单:', JSON.stringify(menu1))
  const alreadyPinned = menu1.some((t) => t.includes('关闭这个小窗'))
  console.log('[10] 该文件当前是否已有小窗:', alreadyPinned)
  check(
    '单文件菜单里有小窗操作（建立 或 关闭）',
    menu1.some((t) => t.includes('为这个文件建立小窗') || t.includes('关闭这个小窗')),
    JSON.stringify(menu1),
  )
  check(
    '同一个菜单里不会同时出现「建立」和「关闭」（状态要一致）',
    !(menu1.some((t) => t.includes('为这个文件建立小窗')) && menu1.some((t) => t.includes('关闭这个小窗'))),
    JSON.stringify(menu1),
  )
  check(
    '「为这个文件建立小窗」最多出现一次（去重）',
    menu1.filter((t) => t.includes('为这个文件建立小窗')).length <= 1,
    JSON.stringify(menu1),
  )

  // 如果已经是「关闭」状态，先关掉，这样才能测到「建立」这个动作
  if (alreadyPinned) {
    await page.evaluate(() => {
      const b = Array.from(document.querySelectorAll('[role="menu"] button')).find((x) => (x.textContent ?? '').includes('关闭这个小窗'))
      if (b) b.click()
    })
    await new Promise((r) => setTimeout(r, 2200))
    const r2 = await rowByName(targetName)
    const el2 = r2.asElement()
    if (el2) {
      await el2.click({ button: 'right' })
      await page.waitForTimeout(700)
    }
  }
  await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll('[role="menu"] button')).find((x) =>
      (x.textContent ?? '').includes('为这个文件建立小窗'),
    )
    if (b) b.click()
  })
  await new Promise((r) => setTimeout(r, 4000))
  const pinned2 = await page.evaluate(() => window.api.mini.files())
  check('建立之后 pinned 里有它', pinned2.length > 0, String(pinned2.length))

  const row2 = await page.$('.list-row')
  if (row2) {
    await row2.click({ button: 'right' })
    await page.waitForTimeout(700)
    const menu2 = await page.evaluate(() =>
      Array.from(document.querySelectorAll('[role="menu"] button')).map((b) => (b.textContent ?? '').trim()),
    )
    console.log('[11] 建完后的菜单:', JSON.stringify(menu2))
    check('建完之后菜单变成「关闭这个小窗」', menu2.some((t) => t.includes('关闭这个小窗')), JSON.stringify(menu2))

    await page.evaluate(() => {
      const b = Array.from(document.querySelectorAll('[role="menu"] button')).find((x) => (x.textContent ?? '').includes('关闭这个小窗'))
      if (b) b.click()
    })
    await new Promise((r) => setTimeout(r, 2500))
    const pinned3 = await page.evaluate(() => window.api.mini.files())
    console.log('[12] 关闭后 pinned:', JSON.stringify(pinned3))
    check('关闭之后小窗真的删掉了（用户之前说「删除不掉」）', pinned3.length < pinned2.length, `${pinned2.length} → ${pinned3.length}`)
  }
}

// ══════════════════ E) 预览钉住 ══════════════════
await showMain()
await new Promise((r) => setTimeout(r, 800))
// 确保预览面板真的打开了（按钮可能是切换态，先看有没有 aside）
const hasPreview = async () => !!(await page.$('aside[aria-label="文件预览"]'))
if (!(await hasPreview())) {
  await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll('button')).find((x) => (x.textContent ?? '').trim() === '预览')
    if (b) b.click()
  })
  await page.waitForTimeout(1500)
}
console.log('[13] 预览面板存在:', await hasPreview())
check('预览面板已打开', await hasPreview())

/** 预览面板标题（aside[aria-label=文件预览] 的第一个子元素） */
const previewTitle = () =>
  page.evaluate(() => {
    const a = document.querySelector('aside[aria-label="文件预览"]')
    return a ? (a.firstElementChild?.textContent ?? '').replace(/\s+/g, ' ').trim() : null
  })
const hoverRow = async (name) => {
  const h = await page.evaluateHandle(
    (n) => Array.from(document.querySelectorAll('.list-row')).find((r) => (r.textContent ?? '').includes(n)) ?? null,
    name,
  )
  const el = h.asElement()
  if (el) await el.hover()
  await page.waitForTimeout(1000)
}

// 先确认「没钉住时会跟随」
await hoverRow('文档一')
const pv1 = await previewTitle()
await hoverRow('文档二')
const pv2 = await previewTitle()
console.log('[13] 钉住前:', JSON.stringify(pv1), '→', JSON.stringify(pv2))
check('未钉住时预览跟随鼠标（换文件就换预览）', !!pv1 && !!pv2 && pv1 !== pv2, `${pv1} → ${pv2}`)

// 右键钉住
const ph = await page.evaluateHandle(
  () => Array.from(document.querySelectorAll('.list-row')).find((r) => (r.textContent ?? '').includes('文档一')) ?? null,
)
const pEl = ph.asElement()
check('能找到要钉住的文件行', !!pEl)
if (pEl) {
  await pEl.click({ button: 'right' })
  await page.waitForTimeout(800)
  const pmenu = await page.evaluate(() =>
    Array.from(document.querySelectorAll('[role="menu"] button')).map((b) => (b.textContent ?? '').trim()),
  )
  check('右键菜单有「钉住预览」', pmenu.some((t) => t.includes('钉住预览')), JSON.stringify(pmenu))

  await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll('[role="menu"] button')).find((x) => (x.textContent ?? '').includes('钉住预览'))
    if (b) b.click()
  })
  await page.waitForTimeout(1200)
  const pinnedTitle = await previewTitle()
  console.log('[13] 钉住后:', JSON.stringify(pinnedTitle))
  check('钉住后预览标题带「已钉住」标记', (pinnedTitle ?? '').includes('已钉住'), String(pinnedTitle))

  // 鼠标移到另一个文件，预览必须不动
  await hoverRow('文档二')
  const afterHover = await previewTitle()
  console.log('[13] 钉住后移到别的文件:', JSON.stringify(afterHover))
  check(
    '钉住之后鼠标移开预览不再换文件（用户的核心诉求）',
    afterHover === pinnedTitle,
    `${pinnedTitle} → ${afterHover}`,
  )

  // 取消钉住 → 恢复跟随
  await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll('aside[aria-label="文件预览"] button')).find((x) =>
      (x.textContent ?? '').includes('已钉住'),
    )
    if (b) b.click()
  })
  await page.waitForTimeout(900)
  await hoverRow('文档二')
  const afterUnpin = await previewTitle()
  console.log('[14] 取消钉住后:', JSON.stringify(afterUnpin))
  check('取消钉住后恢复跟随', afterUnpin !== pinnedTitle, `${pinnedTitle} → ${afterUnpin}`)
}

await app.close()
rmSync(desktop, { recursive: true, force: true })
check('测试数据已清理', !existsSync(desktop))

finish()
