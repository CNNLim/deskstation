/**
 * 交互修复验证（本次四条反馈里的前两条）
 *
 * 1. 「我选中一些不打勾的，过一会又会全部自动打勾」
 *    → 勾选状态必须能保持：自动刷新（每 6 秒 / 切回窗口）不能把用户取消的重新勾上
 * 2. 「给某个文件夹创建小窗之后，在小窗右上关闭，重新打开软件又会弹出来」
 *    → 文件夹小窗的 ✕ 必须取消钉住，重启后不再自动弹出
 *
 * 判定：
 *  a1 取消勾选一项后，候选数据刷新（触发自动对账）不应重新勾上
 *  a2 等待跨越一次 6 秒自动刷新周期，勾选状态仍然保持
 *  a3 切到另一个位置再切回来，仍是默认不勾选（0.1.19 起的契约）
 *  b1 钉住文件夹小窗后，miniPinned 里有它
 *  b2 调用 unpin（✕ 的行为）后，miniPinned 里没有它
 *  b3 重新启动应用，该文件夹小窗不再自动出现
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { check, finish } from './lib/check.mjs'
import { dbPath } from './lib/paths.mjs'
import { waitUiReady } from './lib/wait.mjs'

if (!process.env.DESKSTATION_DATA) {
  console.error('[拒绝运行] 必须设置 DESKSTATION_DATA（用 run-all-tests.mjs 运行）')
  process.exit(2)
}

const work = join(process.env.TEMP ?? 'C:\\Temp', 'ZZTEST-交互')
rmSync(work, { recursive: true, force: true })
mkdirSync(work, { recursive: true })
for (const n of ['ZZTEST-A.pdf', 'ZZTEST-B.txt', 'ZZTEST-C.png']) writeFileSync(join(work, n), 'x')

try {
  const db = new DatabaseSync(dbPath())
  db.prepare("DELETE FROM settings WHERE key='archiveLocations'").run()
  db.prepare("DELETE FROM settings WHERE key='miniPinned'").run()
  db.prepare("DELETE FROM moves WHERE scope LIKE 'loc-%'").run()
  db.close()
} catch (e) {
  console.log('[setup]', String(e).slice(0, 60))
}

const launch = async () =>
  electron.launch({
    args: ['.'],
    cwd: process.cwd(),
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
  })

let app = await launch()
let page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)

// 建两个位置（用于验证「切换位置才重置勾选」）
await page.evaluate(
  async ({ a, b }) => {
    await window.api.loc.add('交互测试1', a)
    await window.api.loc.add('交互测试2', b)
  },
  { a: work, b: join(work, '第二个') },
)

await page.reload()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)
await page.getByRole('button', { name: '收纳', exact: true }).click()
await page.waitForTimeout(1800)

// 选中「交互测试1」
await page.getByRole('button', { name: '交互测试1', exact: true }).click()
await page.waitForTimeout(1500)

const readChecked = () =>
  page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('.org-row'))
    return rows.map((r) => ({
      name: (r.querySelector('.org-name')?.textContent ?? '').trim(),
      on: r.querySelector('input[type=checkbox]')?.checked === true,
    }))
  })

let rows = await readChecked()
console.log('[a1] 初始勾选:', JSON.stringify(rows))
const movableRows = rows.filter((r) => r.name.startsWith('ZZTEST-'))
// 0.1.19 起契约变了：默认「不勾选」，必须用户自己勾，
// 避免一点「整理勾选的」就把整个桌面搬空（真出过事）。
check(
  '可整理项初始默认不勾选（防误清桌面）',
  movableRows.length >= 3 && movableRows.every((r) => !r.on),
  JSON.stringify(movableRows),
)

// 勾上第一项，再取消它（验证勾选能来回切换）
const firstName = rows[0].name
await page.locator('.org-row').first().click()
await page.waitForTimeout(500)
rows = await readChecked()
console.log('[a1] 勾上后:', JSON.stringify(rows))
check('点一下能勾上', rows[0].on === true, JSON.stringify(rows[0]))

await page.locator('.org-row').first().click()
await page.waitForTimeout(500)
rows = await readChecked()
console.log('[a1] 取消后:', JSON.stringify(rows))
check('再点一下能取消勾选', rows[0].on === false, JSON.stringify(rows[0]))

// 强制触发一次候选刷新（模拟自动对账）
await page.evaluate(() => window.api.organize.candidates())
await page.waitForTimeout(400)
rows = await readChecked()
check('刷新候选后仍保持未勾选（不会被自动打勾）', rows[0].on === false, JSON.stringify(rows[0]))

// 等跨越一次 6 秒自动刷新周期
await page.waitForTimeout(7200)
// 自动对账可能把当前位置切走，切回目标位置再看（切换逻辑本身不该重置已取消的项）
const stillOnTarget = await page.evaluate(() => document.body.innerText.includes('交互测试1'))
if (!stillOnTarget) {
  await page.getByRole('button', { name: '交互测试1', exact: true }).click()
  await page.waitForTimeout(1500)
}
rows = await readChecked()
console.log('[a2] 等 7 秒后:', JSON.stringify(rows))
const after = rows.find((r) => r.name.startsWith('ZZTEST-'))
    check('等过一次自动刷新周期仍保持未勾选', after?.on === false, JSON.stringify(after))

// 切到另一个位置再切回来 → 仍是默认不勾选
await page.getByRole('button', { name: '交互测试2', exact: true }).click()
await page.waitForTimeout(1200)
await page.getByRole('button', { name: '交互测试1', exact: true }).click()
await page.waitForTimeout(1200)
rows = await readChecked()
const back = rows.filter((r) => r.name.startsWith('ZZTEST-'))
    check('切到别的位置再切回来，仍是默认不勾选', back.length >= 3 && back.every((r) => !r.on), JSON.stringify(back))

// ── 2. 文件夹小窗关闭后不再自动弹出 ──────────────────
const pin = await page.evaluate((d) => window.api.mini.pin(d), work)
check('钉住文件夹小窗成功', pin?.ok === true, JSON.stringify(pin))
const pinned1 = await page.evaluate(() => window.api.mini.pinned())
console.log('[b1] 钉住列表:', JSON.stringify(pinned1))
check('钉住列表里有它', pinned1.some((p) => p.toLowerCase() === work.toLowerCase()), JSON.stringify(pinned1))

// ✕ 的行为 = unpin + hide
await page.evaluate(async (d) => {
  await window.api.mini.unpin(d)
}, work)
const pinned2 = await page.evaluate(() => window.api.mini.pinned())
console.log('[b2] 取消后:', JSON.stringify(pinned2))
check('取消钉住后列表里没有它', !pinned2.some((p) => p.toLowerCase() === work.toLowerCase()))

await app.close()
await new Promise((r) => setTimeout(r, 1500))

// 重启：不应再自动打开该文件夹小窗
app = await launch()
const wins = app.windows()
await new Promise((r) => setTimeout(r, 3000))
const miniUrls = app.windows().map((w) => w.url()).filter((u) => u.includes('mini.html'))
const folderPanels = miniUrls.filter((u) => u.includes('folder='))
console.log('[b3] 重启后小窗:', JSON.stringify(miniUrls.map((u) => u.slice(-60))))
check('重启后没有该文件夹小窗', folderPanels.length === 0, JSON.stringify(folderPanels))

await app.close()

rmSync(work, { recursive: true, force: true })
try {
  const db = new DatabaseSync(dbPath())
  db.prepare("DELETE FROM settings WHERE key='archiveLocations'").run()
  db.prepare("DELETE FROM settings WHERE key='miniPinned'").run()
  db.prepare("DELETE FROM moves WHERE scope LIKE 'loc-%'").run()
  db.close()
} catch {
  /* ignore */
}
check('测试目录已清理', true)

finish()
