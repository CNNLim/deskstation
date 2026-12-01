/**
 * 今日待办小面板
 *
 * 用户要求：参考视频做一个待办面板 —— 能打字记录今日待办、显示日期、
 * 用颜色表示优先级、不用时能自己缩回去，并且与现有 UI 风格统一。
 *
 * 判定：
 *  1 能打开待办面板（独立小窗，复用 mini 的毛玻璃外壳）
 *  2 输入框回车即添加，默认归「今天」
 *  3 优先级点一下循环切换（0 普通 → 1 重要 → 2 紧急 → 0）
 *  4 勾选完成：标记 done_at，并从「今天」移到「已完成」分组
 *  5 再点一次取消完成
 *  6 双击文字能改
 *  7 删除能生效
 *  8 数据落在本地 todos 表（不是内存、不是文件）
 *  9 支持贴顶停靠 + 悬停自动收起（与文件小窗一致）
 * 10 重开应用后待办还在（持久化）
 * 11 设置页开关能关掉面板
 * 12 面板里没有任何报错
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
    db.prepare("DELETE FROM settings WHERE key LIKE 'miniDock:%'").run()
    db.prepare("DELETE FROM settings WHERE key LIKE 'miniAutoHide:%'").run()
    db.prepare("DELETE FROM settings WHERE key = 'todoEnabled'").run()
    db.close()
  } catch {
    /* 空库 */
  }
}
clear()

const launch = () =>
  electron.launch({ args: ['.'], cwd: process.cwd(), env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined } })

const findTodo = (app) => app.windows().find((w) => w.url().includes('todo=1'))

let app = await launch()
let page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)

// 1) 打开面板
const opened = await page.evaluate(() => window.api.todo.open())
check('能打开待办面板', opened?.ok === true, JSON.stringify(opened))
await page.waitForTimeout(2500)
let todo = findTodo(app)
check('待办窗口真的出现了', !!todo, app.windows().map((w) => w.url()).join(' | '))
if (!todo) {
  await app.close()
  finish()
}
await todo.waitForLoadState('domcontentloaded')
await todo.waitForTimeout(1200)

const errors = []
todo.on('pageerror', (e) => errors.push(String(e).slice(0, 200)))

const input = todo.locator('input[placeholder*="添加待办"]')
check('有快速输入框', (await input.count()) > 0)

// 2) 回车添加
await input.fill('写测试报告')
await input.press('Enter')
await todo.waitForTimeout(900)
let list = await page.evaluate(() => window.api.todo.list())
console.log('[2] 添加后:', JSON.stringify(list.map((t) => ({ t: t.text, p: t.priority, d: t.due }))))
check('回车即可添加', list.length === 1 && list[0].text === '写测试报告', JSON.stringify(list))
const today = new Date()
const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
check('默认归「今天」', list[0]?.due === todayStr, `${list[0]?.due} vs ${todayStr}`)

// 3) 优先级循环切换
const p0 = list[0].priority
await todo.evaluate(() => {
  const b = document.querySelector('.todo-dot:not(.todo-row .todo-dot)')
  b?.click()
})
await input.fill('改优先级测试')
await input.press('Enter')
await todo.waitForTimeout(900)
list = await page.evaluate(() => window.api.todo.list())
const pItem = list.find((t) => t.text === '改优先级测试')
console.log('[3] 优先级:', p0, '→', pItem?.priority)
check('优先级点一下切换（0 → 1）', pItem?.priority === 1, String(pItem?.priority))

// 再点两次回到 0
for (let i = 0; i < 2; i++) {
  await todo.evaluate(() => {
    const b = document.querySelector('.todo-dot:not(.todo-row .todo-dot)')
    b?.click()
  })
  await todo.waitForTimeout(200)
}
await input.fill('循环回普通')
await input.press('Enter')
await todo.waitForTimeout(900)
list = await page.evaluate(() => window.api.todo.list())
check(
  '优先级能循环回普通（2 → 0）',
  list.find((t) => t.text === '循环回普通')?.priority === 0,
  String(list.find((t) => t.text === '循环回普通')?.priority),
)

// 4) 勾选完成
const beforeDone = (await page.evaluate(() => window.api.todo.list())).filter((t) => t.doneAt).length
await todo.locator('button[aria-label="标记为完成"]').first().click()
await todo.waitForTimeout(900)
const afterDone = await page.evaluate(() => window.api.todo.list())
const doneCount = afterDone.filter((t) => t.doneAt).length
console.log('[4] 完成数:', beforeDone, '→', doneCount)
check('勾选后标记为已完成', doneCount === beforeDone + 1, String(doneCount))
const bodyText = await todo.evaluate(() => document.body.innerText.replace(/\s+/g, ' '))
check('出现「已完成」分组', bodyText.includes('已完成'), bodyText.slice(0, 120))

// 5) 取消完成（「已完成」分组默认折叠，先展开它）
await todo.evaluate(() => {
  const b = Array.from(document.querySelectorAll('button')).find((x) => (x.textContent ?? '').includes('已完成'))
  b?.click()
})
await todo.waitForTimeout(600)
const undoCnt = await todo.locator('button[aria-label="标记为未完成"]').count()
console.log('[5] 展开后可见的取消按钮:', undoCnt)
await todo.locator('button[aria-label="标记为未完成"]').first().click()
await todo.waitForTimeout(900)
const undone = (await page.evaluate(() => window.api.todo.list())).filter((t) => t.doneAt).length
check('能取消完成', undone === beforeDone, String(undone))

// 6) 双击改文字
await todo.getByText('写测试报告', { exact: true }).first().dblclick()
await todo.waitForTimeout(900)
const inputCount = await todo.locator('input').count()
console.log('[6] 输入框数量（2 = 编辑框已出现）:', inputCount)
const editBox = todo.locator('input').nth(1)
if (inputCount > 1) {
  await editBox.fill('写测试报告（已改）')
  await editBox.press('Enter')
  await todo.waitForTimeout(800)
  const edited = await page.evaluate(() => window.api.todo.list())
  check(
    '双击能改文字',
    edited.some((t) => t.text === '写测试报告（已改）'),
    JSON.stringify(edited.map((t) => t.text)),
  )
} else {
  check('双击能改文字', false, '双击后没有出现编辑框')
}

// 7) 删除
const beforeDel = (await page.evaluate(() => window.api.todo.list())).length
await todo.locator('button[aria-label="删除这条"]').first().click()
await todo.waitForTimeout(800)
const afterDel = (await page.evaluate(() => window.api.todo.list())).length
check('删除能生效', afterDel === beforeDel - 1, `${beforeDel} → ${afterDel}`)

// 8) 数据落在本地表
let tableRows = -1
try {
  const db = new DatabaseSync(dbPath(), { readOnly: true })
  tableRows = Number(db.prepare('SELECT COUNT(*) c FROM todos').get().c)
  db.close()
} catch (e) {
  tableRows = -1
}
check('数据存在本地 todos 表', tableRows === afterDel, `${tableRows} vs ${afterDel}`)

// 9) 贴顶 + 自动收起（复用 mini 机制）
// ── 先把光标挪到屏幕左下角，避免「悬停展开」把面板撑开干扰测量 ──
const parkCursorFar = async () => {
  try {
    const { execFileSync } = await import('node:child_process')
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        'Add-Type -TypeDefinition \'using System;using System.Runtime.InteropServices;public class Pk{[DllImport("user32.dll")]public static extern bool SetCursorPos(int x,int y);}\';[Pk]::SetCursorPos(60,1000)',
      ],
      { stdio: 'ignore' },
    )
  } catch {
    /* 挪不动就算了，后面的断言会给出真实数值 */
  }
  await new Promise((r) => setTimeout(r, 300))
}
await parkCursorFar()
const workArea = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea)
await page.evaluate(async () => {
  await window.api.mini.setDock('todo', true)
  await window.api.mini.setAutoHide('todo', true)
})
await page.waitForTimeout(600)
await parkCursorFar()
await page.waitForTimeout(1200)
const dockedBounds = await app.evaluate(({ BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('todo=1'))
  return w ? { ...w.getBounds(), onTop: w.isAlwaysOnTop() } : null
})
const strip = dockedBounds ? dockedBounds.y + dockedBounds.height - workArea.y : null
console.log('[9] 贴顶收起:', JSON.stringify(dockedBounds), '可见:', strip)
check('待办面板能贴顶收起（只露一条）', strip !== null && strip > 0 && strip <= 14, String(strip))
check('贴顶时仍然置顶', dockedBounds?.onTop === true, String(dockedBounds?.onTop))

await page.evaluate(async () => {
  await window.api.mini.setDock('todo', false)
})
await page.waitForTimeout(800)

// 10) 重开应用后还在
const countBefore = (await page.evaluate(() => window.api.todo.list())).length
await app.close()
await new Promise((r) => setTimeout(r, 1500))
app = await launch()
page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)
const countAfter = (await page.evaluate(() => window.api.todo.list())).length
check('重开应用后待办还在', countAfter === countBefore && countAfter > 0, `${countBefore} → ${countAfter}`)

// 11) 设置开关能关掉
const enabled1 = await page.evaluate(() => window.api.todo.setEnabled(true))
await page.waitForTimeout(2000)
const hasWin = !!findTodo(app)
const enabled0 = await page.evaluate(() => window.api.todo.setEnabled(false))
await page.waitForTimeout(1200)
const goneWin = !findTodo(app)
console.log('[11] 开关:', enabled1, hasWin, enabled0, goneWin)
check('开关能开启并弹出面板', enabled1 === true && hasWin, `${enabled1} / ${hasWin}`)
check('开关能关闭并收起面板', enabled0 === false && goneWin, `${enabled0} / ${goneWin}`)

// 12) 无报错
check('待办面板没有前端报错', errors.length === 0, JSON.stringify(errors.slice(0, 2)))

await app.close()
clear()
rmSync(desktop, { recursive: true, force: true })
check('测试数据已清理', !existsSync(desktop))

finish()
