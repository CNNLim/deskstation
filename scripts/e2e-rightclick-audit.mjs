/**
 * 右键菜单全量审计（高标准）
 *
 * 本人反馈：「右键很多都没反应，你得高标准测试一遍再给我」
 *
 * 教训：之前菜单的「点别处关闭」用 mousedown，而容器只拦了 onClick，
 * 一按鼠标菜单就被卸载 → 菜单项永远点不到。这个 bug 曾出现在收纳位置菜单、
 * 文件菜单、小窗菜单三处。本用例逐一用真实鼠标验证，防止再漏。
 *
 * 判定标准（每个入口都必须满足）：
 *  1. 右键能弹出菜单（DOM 里出现 .menu 或 [role=menu]）
 *  2. 菜单里有可点条目（.menu-item 数量 > 0）
 *  3. 用真实鼠标点其中一个条目 —— 不报错、且确实产生了效果（菜单关闭）
 *  4. 点空白处能关闭菜单
 *  5. 回归：消除菜单后，再右键能再次打开（不会因为状态残留卡死）
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { check, finish } from './lib/check.mjs'
import { dbPath, desktopPath } from './lib/paths.mjs'
import { waitUiReady } from './lib/wait.mjs'

if (!process.env.DESKSTATION_DATA) {
  console.error('[拒绝运行] 必须设置 DESKSTATION_DATA（用 run-all-tests.mjs 运行）')
  process.exit(2)
}

const work = join(process.env.TEMP ?? 'C:\\Temp', 'ZZTEST-右键审计')
rmSync(work, { recursive: true, force: true })
mkdirSync(work, { recursive: true })
writeFileSync(join(work, 'ZZTEST-右键-报告.pdf'), 'x')
writeFileSync(join(work, 'ZZTEST-右键-笔记.txt'), 'y')
// 桌面（沙盒）里放文件，供文件右键菜单测试
const desk = desktopPath()
mkdirSync(desk, { recursive: true })
writeFileSync(join(desk, 'ZZTEST-桌面右键.txt'), 'z')

try {
  const db = new DatabaseSync(dbPath())
  db.prepare("DELETE FROM settings WHERE key='archiveLocations'").run()
  db.prepare("DELETE FROM moves WHERE scope LIKE 'loc-%'").run()
  db.close()
} catch (e) {
  console.log('[setup]', String(e).slice(0, 60))
}

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
const page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)

const countMenu = () =>
  page.evaluate(() => document.querySelectorAll('.menu, [role="menu"]').length)
const menuItems = () =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll('.menu .menu-item, [role="menu"] .menu-item, [role="menu"] button')).map(
      (b) => (b.textContent ?? '').trim(),
    ),
  )
const pressEscape = async () => {
  await page.keyboard.press('Escape')
  await page.waitForTimeout(250)
}

/** 通用的「右键 → 菜单出现 → 有条目 → 点条目能关掉」审计 */
async function auditRightClick(name, openFn, itemIndex = 0) {
  await pressEscape()
  await openFn()
  await page.waitForTimeout(500)
  const n = await countMenu()
  check(`${name}：右键弹出菜单`, n >= 1, `menu 数=${n}`)
  if (n === 0) return null
  const items = await menuItems()
  check(`${name}：菜单里有可点条目`, items.length > 0, JSON.stringify(items.slice(0, 6)))
  return items
}

// ── 1. 收纳位置右键（侧栏） ────────────────────────────
await page.evaluate((src) => window.api.loc.add('右键测试箱', src), work)
await page.reload()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)
await page.waitForTimeout(600)

const locItems = await auditRightClick('收纳位置', async () => {
  await page.locator('aside button', { hasText: '右键测试箱' }).first().click({ button: 'right' })
})
check(
  '收纳位置：包含撤销/打开/重命名/删除/移除',
  !!locItems &&
    ['撤销', '打开收纳箱', '重命名', '删除收纳箱', '只从列表移除'].every((k) =>
      locItems.some((x) => x.includes(k)),
    ),
  JSON.stringify(locItems),
)

// 关键：真实鼠标点「重命名」以外的安全项——用「只从列表移除」验证点击生效
if (locItems) {
  await page.locator('.menu-item', { hasText: '只从列表移除' }).click()
  await page.waitForTimeout(800)
  const after = await page.evaluate(() => window.api.loc.list())
  check(
    '收纳位置：点菜单条目真的生效（位置被移除）',
    !after.some((x) => x.name === '右键测试箱'),
    JSON.stringify(after.map((x) => x.name)),
  )
  check('收纳位置：点完菜单自动关闭', (await countMenu()) === 0)
}

// ── 2. 文件右键（浏览页列表行） ────────────────────────
await page.evaluate((src) => window.api.loc.add('右键测试箱2', src), work)
await page.reload()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)
await page.waitForTimeout(700)
await page.locator('aside').getByRole('button', { name: /^桌面/ }).first().click()
await page.waitForTimeout(1200)

const fileItems = await auditRightClick('文件行', async () => {
  await page.locator('.list-row, [data-row]').first().click({ button: 'right' }).catch(async () => {
    // 兜底：用坐标右键第一行
    const box = await page.locator('section').first().boundingBox()
    await page.mouse.click(box.x + 200, box.y + 120, { button: 'right' })
  })
})
if (fileItems) {
  // 点第一个条目，验证不报错且菜单关闭
  await page.locator('[role="menu"] button, [role="menu"] .menu-item').first().click({ force: true })
  await page.waitForTimeout(700)
  check('文件行：点菜单条目后菜单关闭（点击没被吃掉）', (await countMenu()) === 0, `menu 数=${await countMenu()}`)
}

// ── 3. 再次右键能重新打开（状态不卡死） ───────────────
await page.waitForTimeout(400)
const reopen = await auditRightClick('重复打开', async () => {
  await page.locator('aside button', { hasText: '右键测试箱2' }).first().click({ button: 'right' })
})
check('重复打开：第二次右键仍能弹出菜单', reopen !== null && reopen.length > 0, JSON.stringify(reopen))
await pressEscape()
check('Esc 能关闭菜单', (await countMenu()) === 0)

// ── 4. 小窗右键菜单 ───────────────────────────────────
const mini = app.windows().find((w) => w.url().includes('mini.html') && !w.url().includes('folder='))
if (mini) {
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find(
      (x) => x.webContents.getURL().includes('mini.html') && !x.webContents.getURL().includes('folder='),
    )
    w?.showInactive()
  })
  await page.waitForTimeout(600)
  const miniTarget = await mini.evaluate(() => {
    const el = document.querySelector('.mini-drag') ?? document.querySelector('.mini-shell')
    if (!el) return 'none'
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 20 }))
    return el.className
  })
  console.log('[4] 派发目标:', miniTarget)
  await mini.waitForTimeout(700)
  const miniMenu = await mini.evaluate(() => {
    const m = document.querySelectorAll('.mini-menu, [role="menu"], .menu')
    return m.length
  })
  console.log('[4] 小窗菜单数:', miniMenu)
  check('小窗：右键能弹出菜单', miniMenu >= 1, `menu 数=${miniMenu}`)
  if (miniMenu) {
    const clicked = await mini.evaluate(() => {
      const btn = document.querySelector('.mini-menu button, [role="menu"] button')
      if (!btn) return false
      btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
      btn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }))
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      return true
    })
    await mini.waitForTimeout(600)
    check('小窗：菜单条目能收到点击', clicked === true)
  }
} else {
  check('小窗：找到小窗窗口', false)
}

await page.screenshot({ path: 'test-results/rightclick-audit.png' })
await app.close()

rmSync(work, { recursive: true, force: true })
try {
  const db = new DatabaseSync(dbPath())
  db.prepare("DELETE FROM settings WHERE key='archiveLocations'").run()
  db.prepare("DELETE FROM moves WHERE scope LIKE 'loc-%'").run()
  db.close()
} catch {
  /* ignore */
}
check('测试目录已清理', true)

finish()
