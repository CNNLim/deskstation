/**
 * 账本自动对账：手动还原之后，软件不该还在提示「要还原」
 *
 * 本人反馈：「我整理功能按了之后，我自己在桌面自己复原了，但是软件还是显示我要还原，
 *              这个不同步呀，你得智能一些」
 *
 * 判定项：
 *  1. 整理后，账本里有待还原记录（pending > 0）
 *  2. 在应用外面手动把文件从收纳箱搬回原处（模拟用户自己复原）
 *  3. 再读账本 → pending 归零（自动对账生效，不需要用户做什么）
 *  4. 账本记录被标记为已还原（undoneAt 不为空）
 *  5. 源文件确实回到了原位置（没有被对账逻辑误删）
 *  6. 一键全部还原时不会再把这些「已不在收纳箱」的记录算进失败
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, writeFileSync, rmSync, existsSync, renameSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { check, finish } from './lib/check.mjs'
import { dbPath } from './lib/paths.mjs'
import { waitUiReady } from './lib/wait.mjs'

if (!process.env.DESKSTATION_DATA) {
  console.error('[拒绝运行] 必须设置 DESKSTATION_DATA（用 run-all-tests.mjs 运行）')
  process.exit(2)
}

const work = join(process.env.TEMP ?? 'C:\\Temp', 'ZZTEST-对账-来源')
rmSync(work, { recursive: true, force: true })
mkdirSync(work, { recursive: true })
writeFileSync(join(work, 'ZZTEST-对账-甲.pdf'), 'x')
writeFileSync(join(work, 'ZZTEST-对账-乙.txt'), 'y')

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

// 建位置并整理
const setup = await page.evaluate(async (src) => {
  const r = await window.api.loc.add('对账测试', src)
  const list = await window.api.loc.list()
  const loc = list.find((x) => x.id === r.id)
  const org = await window.api.loc.organize(loc.id)
  const pending = await window.api.loc.pending(loc.id)
  return { id: loc.id, inbox: loc.inbox, moved: org.moved, pending }
}, work)
console.log('[1] 整理后:', JSON.stringify(setup))
check('整理搬走了 2 个', setup.moved === 2, `moved=${setup.moved}`)
check('账本有待还原记录', setup.pending === 2, `pending=${setup.pending}`)

// 找到文件现在在哪（分类子夹里）
const findIn = (root) => {
  const out = []
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p)
      else out.push(p)
    }
  }
  if (existsSync(root)) walk(root)
  return out
}
const inInbox = findIn(setup.inbox)
console.log('[2] 收纳箱里的文件:', JSON.stringify(inInbox.map((p) => p.replace(setup.inbox, ''))))
check('文件按类别进了子夹', inInbox.length === 2, `${inInbox.length} 个`)

// 模拟用户自己在资源管理器里把文件搬回原处（应用不知道）
const a = inInbox.find((p) => p.includes('对账-甲'))
const b = inInbox.find((p) => p.includes('对账-乙'))
renameSync(a, join(work, 'ZZTEST-对账-甲.pdf'))
renameSync(b, join(work, 'ZZTEST-对账-乙.txt'))
console.log('[3] 已手动搬回:', existsSync(join(work, 'ZZTEST-对账-甲.pdf')), existsSync(join(work, 'ZZTEST-对账-乙.txt')))

// 再读账本 → 应该自动对账归零
const afterPending = await page.evaluate((id) => window.api.loc.pending(id), setup.id)
const moves = await page.evaluate(() => window.api.organize.list())
const mine = moves.filter((m) => m.scope === setup.id)
console.log('[4] 手动复原后 pending:', afterPending, '| 记录:', JSON.stringify(mine.map((m) => ({ n: m.name, u: !!m.undoneAt }))))

check('手动复原后 pending 自动归零（不再提示要还原）', afterPending === 0, `pending=${afterPending}`)
check('账本记录被标记为已还原', mine.length === 2 && mine.every((m) => !!m.undoneAt), JSON.stringify(mine.map((m) => !!m.undoneAt)))
check('文件仍在原位置（对账不删用户文件）', existsSync(join(work, 'ZZTEST-对账-甲.pdf')) && existsSync(join(work, 'ZZTEST-对账-乙.txt')))

// 一键全部还原不应把它们算成失败
const undo = await page.evaluate(() => window.api.organize.undoAll())
console.log('[5] 一键全部还原:', JSON.stringify({ restored: undo.restored, failed: undo.failed }))
check('一键还原不再产生失败计数', undo.failed === 0, `failed=${undo.failed}`)

// 界面上的「一键全部还原（N）」也不该再显示旧数字
await page.getByRole('button', { name: '收纳', exact: true }).click()
await page.waitForTimeout(1500)
const btn = await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('button')).find((x) => (x.textContent ?? '').includes('一键全部还原'))
  return b ? (b.textContent ?? '').trim() : '(未找到)'
})
console.log('[6] 界面按钮:', btn)
check('界面不再显示一堆待还原', !/\d+/.test(btn) || btn.includes('（0）') || !btn.includes('一键全部还原'), btn)

await page.screenshot({ path: 'test-results/reconcile.png' })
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
check('测试目录已清理', !existsSync(work))

finish()
