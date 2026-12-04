/**
 * 自动收纳 真实用户路径测试（严格版）
 *
 * 契约：
 *  - 切到「自动」之前就在桌面上的文件，永远不会被自动搬走
 *  - 切到「自动」之后新落进来的、白名单内的文件，会被搬进收纳箱
 *  - 文件夹 / 快捷方式 / 基线文件 一律不动
 *  - 同一次搬运只记一条账（不能重复记账）
 *
 * 测完把模式改回影子，清理所有测试文件。
 */
import { _electron as electron } from 'playwright'
import { writeFileSync, existsSync, rmSync, readdirSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { check, finish } from './lib/check.mjs'
import { inboxPath, dbPath, desktopPath } from './lib/paths.mjs'
import { DatabaseSync } from 'node:sqlite'
import { waitUiReady } from './lib/wait.mjs'

// ── 安全闸门 ──────────────────────────────────────────────
// 本套会真的搬动「真实桌面」上的文件（切到自动收纳 / 调用收纳接口）。
// 如果没设置隔离数据目录，文件就会被搬进真实的收纳箱。
// 所以：没有 DESKSTATION_DATA 就拒绝运行，宁可报错也不碰用户文件。
if (!process.env.DESKSTATION_DATA) {
  console.error('[拒绝运行] 本套会搬动真实桌面文件，必须设置 DESKSTATION_DATA 指向独立数据目录。')
  console.error('           请用 node scripts/run-all-tests.mjs 运行（它会自动隔离）。')
  process.exit(2)
}


const desk = desktopPath()
const inbox = inboxPath()
const preFile = join(desk, 'ZZTEST-AUTO-预先存在.txt')
const newFile = join(desk, 'ZZTEST-AUTO-之后出现.txt')
const dirProbe = join(desk, 'ZZTEST-AUTO-文件夹')

function clean() {
  for (const p of [preFile, newFile, dirProbe]) {
    try {
      rmSync(p, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  }
  if (existsSync(inbox)) {
    for (const n of readdirSync(inbox).filter((x) => x.startsWith('ZZTEST'))) {
      rmSync(join(inbox, n), { force: true })
    }
  }
}

clean()

// 清掉同名测试文件的历史账本记录：否则「恰好 1 条」会被上几轮残留记录污染。
// 这是测试前置清理，不改变断言强度。
try {
  const db = new DatabaseSync(dbPath())
  const r = db.prepare("DELETE FROM moves WHERE name LIKE 'ZZTEST-AUTO-%'").run()
  db.close()
  console.log('[setup] 已清理同名历史账本记录:', r.changes, '条')
} catch (e) {
  console.log('[setup] 清理历史账本失败:', String(e).slice(0, 70))
}

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
const page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)

// 0. 先确保是影子模式，并把一个文件先放到桌面（模拟"用户原本就有的东西"）
await page.evaluate(() => window.api.settings.set('organizeMode', 'shadow'))
await page.waitForTimeout(500)
writeFileSync(preFile, 'i was here before auto mode')
mkdirSync(dirProbe, { recursive: true })
writeFileSync(join(dirProbe, 'inner.txt'), 'inner')
console.log('[auto] 已放置「预先存在」文件与文件夹')

// 桌面基线项（不该被搬）
const baseNames = readdirSync(desk).filter((n) => !n.startsWith('ZZTEST'))

// 1. 切到自动模式（此刻桌面上有什么，就都被豁免）
//    强化断言：记录切换那一刻桌面上的**全部**文件，跑完必须一个不少。
//    （曾经因为快照读取失败变成空集合，把 1.bmp 和安装说明都搬走了）
const deskBeforeAuto = readdirSync(desk).filter((n) => !n.startsWith('ZZTEST'))
console.log('[auto] 切到自动前桌面文件数:', deskBeforeAuto.length)
await page.evaluate(() => window.api.settings.set('organizeMode', 'auto'))
await page.waitForTimeout(1500)
const mode = await page.evaluate(() => window.api.settings.get().then((s) => s.organizeMode))
console.log('[auto] 模式已切到:', mode)

// 2. 之后才出现的新文件
writeFileSync(newFile, 'i arrived after auto mode')
console.log('[auto] 已放置「之后出现」文件')

// 写入保护：刚创建时不该被搬
await page.waitForTimeout(1200)
const newStillEarly = existsSync(newFile)
console.log('[auto] 1.2 秒时新文件仍在（写入保护）:', newStillEarly)

// 等去抖 + 5 秒延迟 + 处理；期间轮询是否有「自动收纳了」提示（提示只存活 2.6 秒）
let toastSeen = false
for (let i = 0; i < 30; i++) {
  await page.waitForTimeout(500)
  if (!toastSeen) {
    const t = await page.evaluate(() => document.body.innerText.includes('自动收纳了'))
    if (t) toastSeen = true
  }
  if (toastSeen && !existsSync(newFile)) break
}
await page.waitForTimeout(1500)

const newMoved = !existsSync(newFile)
const preStayed = existsSync(preFile)
const dirStayed = existsSync(dirProbe)
const baseStayed = baseNames.every((n) => existsSync(join(desk, n)))
// 切换那一刻桌面上的所有文件，跑完必须仍在（防「快照为空导致误搬存量文件」）
const survivors = deskBeforeAuto.filter((n) => existsSync(join(desk, n)))
const allSurvived = survivors.length === deskBeforeAuto.length
const inboxHasNew = existsSync(inbox) && readdirSync(inbox).some((n) => n.includes('之后出现'))
const toastShown = toastSeen
const ledger = await page.evaluate(() => window.api.organize.list())
// 只统计「未还原」的记录：历史轮次留下的已还原记录不该算进来
const newRecords = ledger.filter((m) => m.name.includes('之后出现') && !m.undoneAt).length
const preRecords = ledger.filter((m) => m.name.includes('预先存在')).length

console.log('[auto] 新文件已被搬走:', newMoved)
console.log('[auto] 预先存在的文件仍在桌面:', preStayed)
console.log('[auto] 文件夹仍在桌面:', dirStayed)
console.log('[auto] 基线项全部未动:', baseStayed)
console.log('[auto] 切换时桌面文件全部存活:', allSurvived, `(${survivors.length}/${deskBeforeAuto.length})`)
console.log('[auto] 收纳箱里能查到新文件:', inboxHasNew)
console.log('[auto] 界面提示:', toastShown)
console.log('[auto] 新文件记账条数:', newRecords, '（应为 1，不能重复）')
console.log('[auto] 预存文件记账条数:', preRecords, '（应为 0）')

await page.screenshot({ path: 'test-results/auto-after.png' })

// 3. 还原并清理
const rec = ledger.find((m) => m.name.includes('之后出现'))
if (rec) {
  const r = await page.evaluate((id) => window.api.organize.undo(id), rec.id)
  console.log('[auto] 还原:', JSON.stringify(r))
  await page.waitForTimeout(800)
}
const restored = existsSync(newFile)

// 4. 把模式改回影子，别把测试状态留给用户
await page.evaluate(() => window.api.settings.set('organizeMode', 'shadow'))
const finalMode = await page.evaluate(() => window.api.settings.get().then((s) => s.organizeMode))
await page.waitForTimeout(400)

await app.close()
clean()
const cleaned = !existsSync(preFile) && !existsSync(newFile) && !existsSync(dirProbe)

console.log('\n=== 判定 ===')
check('模式确实切到 auto', mode === 'auto', `mode=${mode}`)
check('新文件被自动搬走', newMoved === true)
check('预先存在的文件仍在桌面', preStayed === true)
check('文件夹未被搬动', dirStayed === true)
check('基线文件全部未动', baseStayed === true)
check('切换那一刻桌面文件全部存活', allSurvived === true, `${survivors.length}/${deskBeforeAuto.length}`)
check('收纳箱里能查到新文件', inboxHasNew === true)
check('界面出现自动收纳提示', toastShown === true)
check('新文件账本恰好 1 条（无重复）', newRecords === 1, `${newRecords} 条`)
check('预存文件账本 0 条', preRecords === 0, `${preRecords} 条`)
check('还原成功', restored === true)
check('测试结束模式已复原为 shadow', finalMode === 'shadow', `mode=${finalMode}`)
check('测试文件已清理', cleaned === true)

finish()
