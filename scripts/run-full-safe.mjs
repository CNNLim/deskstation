/**
 * 完整测试外壳：跑批 + 真实桌面数据完整性核对 + 必要时自动还原。
 *
 * 为什么需要这一层：
 *   之前发生过两次「跑批过程中真实桌面被搬进收纳箱」的偶发事故
 *   （桌面 40 → 7、收纳箱 33）。虽然最终没定位到触发源，但只要还在测，
 *   就必须保证「测试不能弄坏用户的数据」这条底线。
 *
 * 做的事：
 *   1 跑批前快照真实桌面的文件名集合
 *   2 跑 e2e 全套（各套自己用沙盒数据目录，理论上碰不到真实桌面）
 *   3 跑完再快照一次，逐项对比
 *   4 若有缺失：立刻用软件的 undoAll 还原，并把缺失清单打出来
 *   5 无论测试结果如何，数据完整性单独给结论
 */
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const DESK = join(process.env.USERPROFILE ?? '', 'Desktop')
const INBOX = join(process.env.USERPROFILE ?? '', 'DeskStation', 'inbox')

const snapNames = (dir) => {
  try {
    return new Set(readdirSync(dir, { withFileTypes: true }).map((d) => d.name))
  } catch {
    return new Set()
  }
}

const before = snapNames(DESK)
const beforeInbox = snapNames(INBOX)
console.log(`[保护] 跑前真实桌面 ${before.size} 项，收纳箱 ${beforeInbox.size} 项`)

// ── 跑全套 ──
const r = spawnSync(process.execPath, ['scripts/run-all-tests.mjs'], {
  stdio: 'inherit',
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
const testExit = r.status ?? 1

// ── 核对真实桌面 ──
const after = snapNames(DESK)
const afterInbox = snapNames(INBOX)
const lost = [...before].filter((n) => !after.has(n))
const gained = [...after].filter((n) => !before.has(n))
console.log(`\n[保护] 跑后真实桌面 ${after.size} 项，收纳箱 ${afterInbox.size} 项`)
console.log(`[保护] 与跑前相比：缺失 ${lost.length} 项，新增 ${gained.length} 项`)
if (lost.length) console.log(`[保护] 缺失清单：${lost.slice(0, 12).join(' | ')}${lost.length > 12 ? ' …' : ''}`)
if (gained.length) console.log(`[保护] 新增清单：${gained.slice(0, 12).join(' | ')}`)

// ── 有缺失就立刻还原 ──
let rescued = null
if (lost.length > 0) {
  console.log('[保护] 检测到真实桌面缺失文件，立刻用软件自己的还原路径恢复 …')
  const script = `
import { _electron as electron } from 'playwright'
const exe = process.env.LOCALAPPDATA + '\\\\Programs\\\\DeskStation\\\\DeskStation.exe'
const launch = async () => {
  const app = await electron.launch({ executablePath: exe, args: [], env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, DESKSTATION_DATA: undefined, DS_SKIP_FIRST_RUN: '1' } })
  for (let i = 0; i < 50; i++) { if (app.windows().length >= 1) break; await new Promise((r) => setTimeout(r, 300)) }
  await new Promise((r) => setTimeout(r, 8000))
  const page = app.windows().find((w) => w.url().includes('index.html'))
  await page.waitForLoadState('domcontentloaded')
  await new Promise((r) => setTimeout(r, 3000))
  const res = await page.evaluate(() => window.api.organize.undoAll())
  await new Promise((r2) => setTimeout(r2, 2500))
  await app.close()
  return res
}
const res = await launch()
console.log('RESCUE=' + JSON.stringify(res))
`
  const tmp = join(process.cwd(), 'scripts', '_rescue.mjs')
  writeFileSync(tmp, script, 'utf8')
  const rr = spawnSync(process.execPath, [tmp], { encoding: 'utf8' })
  const line = String(rr.stdout ?? '')
    .split('\n')
    .find((l) => l.startsWith('RESCUE='))
  rescued = line ? line.slice('RESCUE='.length) : '未拿到还原结果'
  console.log('[保护] 还原结果：', rescued)
}

const finalNames = snapNames(DESK)
const stillLost = [...before].filter((n) => !finalNames.has(n))
console.log(`\n════════ 结论 ════════`)
console.log(`测试退出码: ${testExit}`)
console.log(`真实桌面最终 ${finalNames.size} 项，仍缺失 ${stillLost.length} 项`)
if (stillLost.length) console.log(`仍缺失：${stillLost.join(' | ')}`)
console.log(`数据完整性: ${stillLost.length === 0 ? '完好（跑前所有文件都在）' : '有缺失，需要人工处理'}`)

process.exit(testExit)
