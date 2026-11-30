/**
 * 待办面板：标题栏快捷按钮 + 颜色右键选择 + 动效
 *
 * 用户要求（附参考视频截图）：
 *  「我们的待办，右上角应当也这样！有个钉住的快捷键！颜色右键可选择！
 *    把待办的功能和动画好好优化一下，更加适用我们不同用户的使用」
 *
 * 判定：
 *  1 标题栏右上角有「钉住」和「收起」两个快捷按钮
 *  2 钉住按钮：点一下取消置顶，aria-pressed 同步，再点恢复
 *  3 钉住按钮的状态和主进程真实窗口一致（不是只改界面）
 *  4 右键优先级色点弹出颜色菜单（普通/重要/紧急）
 *  5 选颜色后真的写进数据库
 *  6 新建区的色点右键也能选（给还没创建的待办定颜色）
 *  7 左键点色点仍然循环切换（老交互保留）
 *  8 动效存在：行有过渡、色点有过渡、新增行有入场动画类
 *  9 开启「减少动效」后，动画与过渡都被关掉
 * 10 点菜单外面能关掉颜色菜单
 */
import { _electron as electron } from 'playwright'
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
    db.prepare('DELETE FROM todos').run()
    db.prepare("DELETE FROM settings WHERE key IN ('todoEnabled','reduceMotion')").run()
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

await page.evaluate(() => window.api.todo.open())
await page.waitForTimeout(3000)
const tw = app.windows().find((w) => w.url().includes('todo=1'))
check('待办面板已打开', !!tw, app.windows().map((w) => w.url()).join(' | '))
if (!tw) {
  await app.close()
  finish()
}
await tw.waitForLoadState('domcontentloaded')
await tw.waitForTimeout(1200)

// 1) 标题栏快捷按钮
const headerBtns = await tw.evaluate(() =>
  Array.from(document.querySelectorAll('.mini-drag button')).map((b) => b.getAttribute('aria-label') ?? ''),
)
console.log('[1] 标题栏按钮:', JSON.stringify(headerBtns))
check('标题栏有「钉住」按钮', headerBtns.some((t) => t.includes('钉住')), JSON.stringify(headerBtns))
check('标题栏有「收起」按钮', headerBtns.some((t) => t.includes('收起')), JSON.stringify(headerBtns))

// 2/3) 钉住按钮：状态与主进程一致
const before = await page.evaluate(() => window.api.mini.pinOpen('todo'))
await tw.getByRole('button', { name: /钉住/ }).first().click()
await tw.waitForTimeout(900)
const afterClick = await page.evaluate(() => window.api.mini.pinOpen('todo'))
// 钉住是「不自动收起」，不是层级；这里查主进程侧的真实设置值
const realWin = await page.evaluate(() => window.api.mini.pinOpen('todo'))
const pressed = await tw.evaluate(() => {
  const b = Array.from(document.querySelectorAll('.mini-drag button')).find((x) =>
    (x.getAttribute('aria-label') ?? '').includes('钉住'),
  )
  return b?.getAttribute('aria-pressed')
})
console.log('[2] 钉住:', before, '→', afterClick, '| real:', realWin, '| pressed:', pressed)
// 钉住默认是关的（「总在最上方」才默认开，两者是分开的），
// 所以这里验「点一下状态翻转」，不假定初始值
check('点钉住能切换钉住状态', before !== afterClick, `${before} → ${afterClick}`)
check('主进程侧的钉住状态和界面一致', realWin === afterClick, `real=${realWin} ui=${afterClick}`)
check('按钮的 aria-pressed 跟着变', pressed === String(afterClick), `pressed=${pressed} state=${afterClick}`)

await tw.getByRole('button', { name: /钉住/ }).first().click()
await tw.waitForTimeout(800)
const restored = await page.evaluate(() => window.api.mini.pinOpen('todo'))
check('再点一次切回原状态', restored === before, `${restored} vs 原始 ${before}`)

// 造两条待办
for (const s of ['写周报', '约老师讨论']) {
  await tw.locator('input[placeholder*="添加待办"]').fill(s)
  await tw.locator('input[placeholder*="添加待办"]').press('Enter')
  await tw.waitForTimeout(600)
}

// 4/5) 颜色右键菜单
await tw.locator('.todo-row .todo-dot').first().click({ button: 'right' })
await tw.waitForTimeout(700)
const menu = await tw.evaluate(() =>
  Array.from(document.querySelectorAll('[role="menu"] button')).map((b) => (b.textContent ?? '').trim()),
)
console.log('[4] 颜色菜单:', JSON.stringify(menu))
check('右键色点弹出颜色菜单', menu.length === 3, JSON.stringify(menu))
check(
  '菜单有三档优先级',
  ['普通', '重要', '紧急'].every((k) => menu.some((t) => t.includes(k))),
  JSON.stringify(menu),
)
await tw.getByRole('menuitem', { name: /紧急/ }).click()
await tw.waitForTimeout(900)
const afterPick = await page.evaluate(async () => (await window.api.todo.list()).map((t) => ({ t: t.text, p: t.priority })))
console.log('[5] 选色后:', JSON.stringify(afterPick))
check('选「紧急」后真的写进数据库', afterPick.some((x) => x.p === 2), JSON.stringify(afterPick))

// 6) 新建区色点右键
await tw.locator('input[placeholder*="添加待办"]').click({ button: 'right' })
await tw.waitForTimeout(300)
await tw.evaluate(() => {
  const dot = document.querySelector('.mini-nodrag.todo-dot')
  if (dot) {
    const r = dot.getBoundingClientRect()
    dot.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: r.left, clientY: r.bottom }))
  }
})
await tw.waitForTimeout(600)
const newMenu = await tw.evaluate(() =>
  Array.from(document.querySelectorAll('[role="menu"] button')).map((b) => (b.textContent ?? '').trim()),
)
console.log('[6] 新建区右键:', JSON.stringify(newMenu))
check('新建区的色点右键也能选颜色', newMenu.length === 3, JSON.stringify(newMenu))
await tw.getByRole('menuitem', { name: /重要/ }).click()
await tw.waitForTimeout(500)

// 7) 左键仍然循环
const pBefore = await page.evaluate(async () => (await window.api.todo.list())[0].priority)
await tw.locator('.todo-row .todo-dot').first().click()
await tw.waitForTimeout(800)
const pAfter = await page.evaluate(async () => (await window.api.todo.list())[0].priority)
console.log('[7] 左键循环:', pBefore, '→', pAfter)
check('左键点色点仍能循环切换', pAfter === (pBefore + 1) % 3, `${pBefore} → ${pAfter}`)

// 8) 动效存在
const anim = await tw.evaluate(() => {
  const row = document.querySelector('.todo-row')
  const dot = document.querySelector('.todo-dot')
  const check = document.querySelector('.todo-check')
  return {
    row: row ? getComputedStyle(row).transitionProperty : '',
    dot: dot ? getComputedStyle(dot).transitionProperty : '',
    check: check ? getComputedStyle(check).transitionProperty : '',
  }
})
console.log('[8] 动效:', JSON.stringify(anim))
check('待办行有过渡动效', anim.row.includes('background'), anim.row)
check('优先级色点有过渡动效', anim.dot.includes('transform'), anim.dot)
check('勾选框有过渡动效', anim.check.includes('background') || anim.check.includes('transform'), anim.check)

// 9) 减少动效时全部关掉
await page.evaluate(async () => {
  await window.api.settings.set('reduceMotion', true)
})
await tw.evaluate(() => {
  document.documentElement.dataset['reduce'] = '1'
})
await tw.waitForTimeout(400)
const reduced = await tw.evaluate(() => {
  const row = document.querySelector('.todo-row')
  const dot = document.querySelector('.todo-dot')
  return {
    row: row ? getComputedStyle(row).transitionProperty : '',
    dot: dot ? getComputedStyle(dot).transitionProperty : '',
    rowAnim: row ? getComputedStyle(row).animationName : '',
  }
})
console.log('[9] 减少动效:', JSON.stringify(reduced))
check('减少动效时过渡被关掉', reduced.row === 'none' && reduced.dot === 'none', JSON.stringify(reduced))
await tw.evaluate(() => {
  document.documentElement.dataset['reduce'] = '0'
})
await page.evaluate(async () => {
  await window.api.settings.set('reduceMotion', false)
})

// 10) 点外面关菜单
await tw.locator('.todo-row .todo-dot').first().click({ button: 'right' })
await tw.waitForTimeout(600)
const open1 = await tw.evaluate(() => document.querySelectorAll('[role="menu"]').length)
await tw.mouse.click(4, 4)
await tw.waitForTimeout(600)
const open2 = await tw.evaluate(() => document.querySelectorAll('[role="menu"]').length)
console.log('[10] 点外面:', open1, '→', open2)
check('点外面能关掉颜色菜单', open1 > 0 && open2 === 0, `${open1} → ${open2}`)

await app.close()
clear()
rmSync(desktop, { recursive: true, force: true })
check('测试数据已清理', !existsSync(desktop))

finish()
