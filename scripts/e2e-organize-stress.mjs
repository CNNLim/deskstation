/**
 * 多轮「收纳 → 还原」压力测试（用户报：次数一多，桌面应用/软件图标就没了）
 *
 * 要回答的问题：
 *  1 文件本身会不会丢 / 改名 / 少
 *  2 账本会不会串（把 A 还原成 B）
 *  3 图标会不会查不出来（缓存被标记成永久失败 → 图标变白板）
 *  4 多次之后 hidden_paths 会不会把正常文件误标成隐藏
 *
 * 判定：
 *  1 每轮结束后桌面文件数 = 初始数量
 *  2 每轮结束后文件内容（大小）和原始完全一致，没有改名/串位
 *  3 多轮之后 icon 接口仍然能给出图标（不是全部空）
 *  4 多轮之后没有文件被误标成 hidden
 *  5 账本账实相符（待还原条数 = 收纳箱里实际文件数）
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, rmSync, existsSync, writeFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { check, finish } from './lib/check.mjs'
import { desktopPath, inboxPath } from './lib/paths.mjs'
import { waitUiReady } from './lib/wait.mjs'

if (!process.env.DESKSTATION_DATA) {
  console.error('[拒绝运行] 必须设置 DESKSTATION_DATA（用 run-all-tests.mjs 运行）')
  process.exit(2)
}

const desktop = desktopPath()
const inbox = inboxPath()
rmSync(desktop, { recursive: true, force: true })
rmSync(inbox, { recursive: true, force: true })
mkdirSync(desktop, { recursive: true })
mkdirSync(inbox, { recursive: true })

// 造一批「像软件快捷方式」的文件：.lnk 内容是纯文本，但名字和大小各不相同
const FILES = []
for (let i = 1; i <= 12; i++) {
  const name = `软件快捷方式-${i}.lnk`
  // 每个文件大小不同，便于校验「有没有串位」
  writeFileSync(join(desktop, name), 'x'.repeat(i * 7), 'utf8')
  FILES.push({ name, size: i * 7 })
}
for (let i = 1; i <= 4; i++) {
  const name = `文档-${i}.txt`
  writeFileSync(join(desktop, name), 'y'.repeat(i * 3), 'utf8')
  FILES.push({ name, size: i * 3 })
}
const baseline = new Map(FILES.map((f) => [f.name, f.size]))
const ROUNDS = 6
console.log(`[准备] ${baseline.size} 个文件，跑 ${ROUNDS} 轮收纳→还原`)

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
await new Promise((r) => setTimeout(r, 3000))

/** 读桌面现状：名字 → 大小 */
const snapshot = () => {
  const out = new Map()
  for (const n of readdirSync(desktop)) {
    try {
      out.set(n, statSync(join(desktop, n)).size)
    } catch {
      out.set(n, -1)
    }
  }
  return out
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let lostTotal = 0
let mismatchedTotal = 0

for (let round = 1; round <= ROUNDS; round++) {
  // ── 收纳 ──
  const cands = await page.evaluate(() => window.api.loc.candidates('desktop'))
  const movable = (cands ?? []).filter((c) => c.decision === 'move')
  const r1 = await page.evaluate((ps) => window.api.loc.organize('desktop', ps), movable.map((c) => c.path))
  await sleep(1600)

  const afterOrganize = snapshot()
  const inboxFiles = existsSync(inbox) ? readdirSync(inbox) : []
  const pending = await page.evaluate(async () => {
    const m = await window.api.loc.moves('desktop')
    return m.filter((x) => !x.undoneAt).length
  })

  // ── 还原 ──
  const r2 = await page.evaluate(() => window.api.organize.undoAll())
  await sleep(1800)

  const afterRestore = snapshot()
  // 核对：每个文件都在、大小一致
  const lost = [...baseline.keys()].filter((n) => !afterRestore.has(n))
  const wrongSize = [...baseline.entries()].filter(([n, sz]) => afterRestore.has(n) && afterRestore.get(n) !== sz)
  lostTotal += lost.length
  mismatchedTotal += wrongSize.length

  console.log(
    `[第 ${round} 轮] 收纳 moved=${r1?.moved} inbox=${inboxFiles.length} 账本待还原=${pending} | ` +
      `还原 restored=${r2?.restored} failed=${r2?.failed} | 桌面 ${afterRestore.size} 项 | ` +
      `丢失 ${lost.length} | 大小不符 ${wrongSize.length}` +
      (lost.length ? ` | 丢了: ${lost.slice(0, 4).join(', ')}` : '') +
      (wrongSize.length ? ` | 串位: ${wrongSize.slice(0, 3).map(([n]) => n).join(', ')}` : ''),
  )

  check(`第 ${round} 轮：文件一个没丢`, lost.length === 0, JSON.stringify(lost.slice(0, 5)))
  check(`第 ${round} 轮：文件内容和原来一致（没串位）`, wrongSize.length === 0, JSON.stringify(wrongSize.slice(0, 5)))
}

// ── 多轮之后：图标还能不能取到 ──
const iconMap = await page.evaluate(
  (ps) => window.api.icons(ps, 'normal'),
  [...baseline.keys()].map((n) => join(desktop, n)),
)
const iconCount = Object.values(iconMap ?? {}).filter((v) => typeof v === 'string' && v.length > 0).length
console.log(`[图标] 取到 ${iconCount}/${baseline.size}`)
check('多轮之后图标仍能取到（不是全空）', iconCount >= baseline.size * 0.6, `${iconCount}/${baseline.size}`)

// ── 多轮之后：有没有正常文件被误标成隐藏 ──
const hiddenFlags = await page.evaluate(
  (ps) => ps.map((p) => window.api.loc.isHidden?.(p) ?? false),
  [...baseline.keys()].map((n) => join(desktop, n)),
)
const hiddenCount = (hiddenFlags ?? []).filter(Boolean).length
console.log(`[隐藏] 被标成隐藏的文件数: ${hiddenCount}`)
check('多轮之后没有正常文件被误标成隐藏', hiddenCount === 0, String(hiddenCount))

// ── 账实相符 ──
const finalPending = await page.evaluate(async () => {
  const m = await window.api.loc.moves('desktop')
  return m.filter((x) => !x.undoneAt).length
})
const finalInbox = existsSync(inbox) ? readdirSync(inbox).length : 0
console.log(`[收尾] 待还原 ${finalPending} 条 | 收纳箱 ${finalInbox} 个文件`)
check('收尾时账实相符（没有幽灵待还原）', finalPending === finalInbox, `${finalPending} vs ${finalInbox}`)

console.log(`\n[汇总] ${ROUNDS} 轮后累计丢失 ${lostTotal} 个 / 大小不符 ${mismatchedTotal} 个`)

await app.close()
rmSync(desktop, { recursive: true, force: true })
rmSync(inbox, { recursive: true, force: true })
check('测试数据已清理', !existsSync(desktop))

finish()
