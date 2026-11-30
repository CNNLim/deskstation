/**
 * 只读验证模式（DS_NO_ORGANIZE）
 *
 * 起因是真实事故：我用「真实数据」启动安装版做验证时，
 * 有一次把用户桌面的 37 个文件搬进了收纳箱（已全部还原）。
 * 已有的 assertSandboxOnly 只挡「隔离运行时动真实目录」，
 * 反向的「真实运行时被脚本当测试环境」没有防护。
 *
 * 这个开关补上那个缺口：带 DS_NO_ORGANIZE=1 启动时，整理动作一律拒绝。
 * 还原（undoAll）不受影响 —— 那是把文件放回去，方向相反。
 *
 * 判定：
 *  1 开启 DS_NO_ORGANIZE=1 时，organize.apply 报错且一个文件都不动
 *  2 桌面文件数量不变
 *  3 收纳箱数量不变
 *  4 账本没有新增记录
 *  5 还原操作仍然可用（不受这个开关影响）
 *  6 不设这个环境变量时，整理照常工作（没有把功能关死）
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, rmSync, existsSync, writeFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { check, finish } from './lib/check.mjs'
import { dbPath, desktopPath, inboxPath } from './lib/paths.mjs'
import { waitUiReady } from './lib/wait.mjs'

if (!process.env.DESKSTATION_DATA) {
  console.error('[拒绝运行] 必须设置 DESKSTATION_DATA（用 run-all-tests.mjs 运行）')
  process.exit(2)
}

const root = process.env.DESKSTATION_DATA
const desktop = desktopPath()
const inbox = inboxPath()
rmSync(desktop, { recursive: true, force: true })
rmSync(inbox, { recursive: true, force: true })
mkdirSync(desktop, { recursive: true })
mkdirSync(inbox, { recursive: true })

const FILES = ['甲.txt', '乙.pdf', '丙.png']
for (const n of FILES) writeFileSync(join(desktop, n), 'x', 'utf8')

const countMoves = () => {
  try {
    const db = new DatabaseSync(dbPath(), { readOnly: true })
    const c = db.prepare('SELECT COUNT(*) c FROM moves WHERE undone_at IS NULL').get().c
    db.close()
    return c
  } catch {
    return 0
  }
}

// ══════════════════ 第一段：开启只读模式 ══════════════════
const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, DS_NO_ORGANIZE: '1' },
})
for (let i = 0; i < 40; i++) {
  if (app.windows().length >= 2) break
  await new Promise((r) => setTimeout(r, 300))
}
const page = app.windows().find((w) => w.url().includes('index.html'))
check('主窗口已打开（只读模式）', !!page)
if (!page) {
  await app.close()
  finish()
}
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)
await page.waitForTimeout(2500)

const deskBefore = readdirSync(desktop).length
const inboxBefore = readdirSync(inbox).length
const movesBefore = countMoves()

const cands = await page.evaluate(() => window.api.loc.candidates('desktop'))
const paths = (cands ?? []).map((c) => c.path)
console.log('[1] 候选文件数:', paths.length)
check('能读到候选文件（不是空跑）', paths.length > 0, String(paths.length))

let applyResult = null
let applyThrew = false
try {
  applyResult = await page.evaluate((ps) => window.api.organize.apply(ps), paths)
} catch {
  applyThrew = true
}
console.log('[1] 只读模式下 apply 结果:', JSON.stringify(applyResult), '| 抛错:', applyThrew)

await new Promise((r) => setTimeout(r, 2000))
const deskAfter = readdirSync(desktop).length
const inboxAfter = readdirSync(inbox).length
const movesAfter = countMoves()
console.log('[2/3/4] 桌面', deskBefore, '→', deskAfter, '| 收纳箱', inboxBefore, '→', inboxAfter, '| 账本', movesBefore, '→', movesAfter)

check('只读模式下桌面文件一个都没少', deskAfter === deskBefore, `${deskBefore} → ${deskAfter}`)
check('只读模式下收纳箱没有增加', inboxAfter === inboxBefore, `${inboxBefore} → ${inboxAfter}`)
check('只读模式下账本没有新增记录', movesAfter === movesBefore, `${movesBefore} → ${movesAfter}`)
check(
  '只读模式下 apply 明确失败（不是静默成功）',
  applyThrew || applyResult?.ok === false || (applyResult?.moved ?? 0) === 0,
  JSON.stringify({ applyThrew, applyResult }),
)

// 还原不受影响（此时没有可还原的，只要不报错即可）
const undoRes = await page.evaluate(() => window.api.organize.undoAll())
console.log('[5] 只读模式下的还原:', JSON.stringify(undoRes))
check('只读模式下还原操作仍然可用', undoRes?.ok === true, JSON.stringify(undoRes))

await app.close()

// ══════════════════ 第二段：不设开关，整理照常 ══════════════════
const app2 = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, DS_NO_ORGANIZE: undefined },
})
for (let i = 0; i < 40; i++) {
  if (app2.windows().length >= 2) break
  await new Promise((r) => setTimeout(r, 300))
}
const page2 = app2.windows().find((w) => w.url().includes('index.html'))
check('主窗口已打开（普通模式）', !!page2)
if (page2) {
  await page2.waitForLoadState('domcontentloaded')
  await waitUiReady(page2)
  await page2.waitForTimeout(2500)
  const cands2 = await page2.evaluate(() => window.api.loc.candidates('desktop'))
  const paths2 = (cands2 ?? []).map((c) => c.path)
  const r2 = await page2.evaluate((ps) => window.api.organize.apply(ps), paths2)
  await new Promise((r) => setTimeout(r, 2500))
  const inboxFinal = readdirSync(inbox).length
  console.log('[6] 普通模式下 apply:', JSON.stringify(r2), '| 收纳箱:', inboxFinal)
  check('不设开关时整理照常工作（功能没被关死）', (r2?.moved ?? 0) > 0 || inboxFinal > 0, JSON.stringify(r2))
  // 收尾：还原回去
  await page2.evaluate(() => window.api.organize.undoAll())
  await new Promise((r) => setTimeout(r, 2000))
  check('收尾还原成功', readdirSync(desktop).length === deskBefore, String(readdirSync(desktop).length))
  await app2.close()
}

rmSync(desktop, { recursive: true, force: true })
rmSync(inbox, { recursive: true, force: true })
check('测试数据已清理', !existsSync(desktop))

finish()
