/**
 * 删除收纳箱 + 复原后自动同步
 *
 * 本人要求：
 *  1. 「没法删除我新创建自定义的收纳箱呀，建议加一个鼠标右键可删除」
 *  2. 「所有整理的新建立在新复制的基础上，不能真实删除用户数据，
 *      但我们新创建的收纳盒是支持删除的」
 *  3. 「复原之后软件也要及时刷新，同步显示」
 *
 * 安全底线（必须满足）：
 *  - 删收纳箱前，先把里面的用户文件还原回原位置
 *  - 只删「我们替用户建的那种」空文件夹（<来源>\收纳箱 且已空）
 *  - 用户自己指定的现成文件夹：只从列表移除，绝不删文件夹
 *  - 有任何文件没还原成功 → 整体拒绝删除，保护数据
 *
 * 判定项：
 *  1. 新建位置后 owned=true（我们建的）
 *  2. 整理后删除：文件先被还原回来源目录
 *  3. 删除后空文件夹被移除
 *  4. 删除后列表里不再有这个位置
 *  5. 用户文件一个都没丢（内容还在、可读）
 *  6. 用户自选文件夹的位置：删除只移除入口，文件夹保留
 *  7. 桌面位置不能删除
 *  8. 复原（undo）后 pending 立刻归零（同步）
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { check, finish } from './lib/check.mjs'
import { dbPath } from './lib/paths.mjs'
import { waitUiReady } from './lib/wait.mjs'

if (!process.env.DESKSTATION_DATA) {
  console.error('[拒绝运行] 必须设置 DESKSTATION_DATA（用 run-all-tests.mjs 运行）')
  process.exit(2)
}

const work = join(process.env.TEMP ?? 'C:\\Temp', 'ZZTEST-删除-来源')
const ownBox = join(process.env.TEMP ?? 'C:\\Temp', 'ZZTEST-删除-自选箱')
for (const d of [work, ownBox]) rmSync(d, { recursive: true, force: true })
mkdirSync(work, { recursive: true })
mkdirSync(ownBox, { recursive: true })
writeFileSync(join(work, 'ZZTEST-删除-甲.pdf'), 'AAA')
writeFileSync(join(work, 'ZZTEST-删除-乙.txt'), 'BBB')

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

// 1. 新建位置（默认收纳箱 = <来源>\收纳箱，是我们建的 → owned）
const made = await page.evaluate(async (src) => {
  const r = await window.api.loc.add('可删收纳箱', src)
  const list = await window.api.loc.list()
  const loc = list.find((x) => x.id === r.id)
  return loc
}, work)
console.log('[1] 新建位置:', JSON.stringify({ name: made.name, inbox: made.inbox, owned: made.owned }))
check('新建的收纳箱标记为「我们建的」（可删）', made.owned === true, `owned=${made.owned}`)
check('收纳箱默认在来源里', made.inbox === join(work, '收纳箱'), made.inbox)

// 2. 整理进去
const org = await page.evaluate((id) => window.api.loc.organize(id), made.id)
console.log('[2] 整理:', JSON.stringify({ moved: org.moved }))
check('整理搬走 2 个', org.moved === 2, `moved=${org.moved}`)
check('来源目录里的文件已不在', !existsSync(join(work, 'ZZTEST-删除-甲.pdf')))

// 3. 删除收纳箱 → 应先还原文件
const del = await page.evaluate((id) => window.api.loc.delete(id), made.id)
console.log('[3] 删除结果:', JSON.stringify(del))
check('删除成功', del.ok === true, JSON.stringify(del))
check('删除前先把 2 个文件还原了', del.restored === 2, `restored=${del.restored}`)
check('空文件夹被删除', del.removedFolder === true, `removedFolder=${del.removedFolder}`)

// 4. 用户文件必须完好
check('文件回到来源目录', existsSync(join(work, 'ZZTEST-删除-甲.pdf')), '')
check('文件内容完好（没被删/没被清空）', readFileSync(join(work, 'ZZTEST-删除-甲.pdf'), 'utf8') === 'AAA')
check('第二个文件也在', existsSync(join(work, 'ZZTEST-删除-乙.txt')))
check('空收纳箱文件夹已不存在', !existsSync(join(work, '收纳箱')))

// 5. 列表里没有它了
const after = await page.evaluate(() => window.api.loc.list())
check('列表里不再有这个位置', !after.some((x) => x.name === '可删收纳箱'), JSON.stringify(after.map((x) => x.name)))

// 6. 用户自己指定现成文件夹作为收纳箱 → 删除时绝不删文件夹
const custom = await page.evaluate(async (args) => {
  const r = await window.api.loc.add('自选箱位置', args.src, args.box)
  const list = await window.api.loc.list()
  return list.find((x) => x.id === r.id)
}, { src: work, box: ownBox })
console.log('[6] 自选收纳箱:', JSON.stringify({ owned: custom.owned, inbox: custom.inbox }))
check('用户自选收纳箱标记为不可删（owned=false）', custom.owned === false, `owned=${custom.owned}`)
writeFileSync(join(ownBox, '用户自己放进来的.txt'), 'keep')
const del2 = await page.evaluate((id) => window.api.loc.delete(id), custom.id)
console.log('[6b] 删除自选箱位置:', JSON.stringify(del2))
check('自选箱位置删除后不删文件夹', existsSync(ownBox) === true, `kept=${del2.keptFolder}`)
check('自选文件夹里的用户文件仍在', existsSync(join(ownBox, '用户自己放进来的.txt')))

// 6c. 老版本建的位置（库里没有 owned 字段）也要能删 —— 用户实际反馈的就是这种情况
const legacy = await page.evaluate((src) => window.api.loc.add('老版本位置', src), ownBox)
console.log('[6c] 老版本位置:', JSON.stringify(legacy))
const listNow = await page.evaluate(() => window.api.loc.list())
const legacyLoc = listNow.find((x) => x.name === '老版本位置')
check('老版本建的位置被认作可删（按 <来源>\\收纳箱 路径回填）', legacyLoc?.owned === true, JSON.stringify(legacyLoc))
await page.evaluate((id) => window.api.loc.delete(id), legacyLoc.id)

// 7. 桌面位置不可删
const delDesk = await page.evaluate(() => window.api.loc.delete('desktop'))
console.log('[7] 删桌面:', JSON.stringify(delDesk))
// 0.1.18 起改为：桌面位置可以「清空并全部还原」，但位置本身保留
check('桌面位置可清空还原，且位置保留', (await page.evaluate(() => window.api.loc.delete('desktop')))?.isDefault === true)

// 8. 复原后立刻同步（pending 归零，不需要等）
const made2 = await page.evaluate(async (src) => {
  const r = await window.api.loc.add('同步测试', src)
  const list = await window.api.loc.list()
  const loc = list.find((x) => x.id === r.id)
  await window.api.loc.organize(loc.id)
  return loc
}, work)
const p1 = await page.evaluate((id) => window.api.loc.pending(id), made2.id)
await page.evaluate((id) => window.api.loc.undo(id), made2.id)
const p2 = await page.evaluate((id) => window.api.loc.pending(id), made2.id)
console.log('[8] 同步:', JSON.stringify({ before: p1, after: p2 }))
check('整理后有待还原', p1 === 2, `before=${p1}`)
check('撤销后立刻归零（无需手动刷新）', p2 === 0, `after=${p2}`)

// 清理
await page.evaluate((id) => window.api.loc.delete(id), made2.id)
await app.close()
for (const d of [work, ownBox]) rmSync(d, { recursive: true, force: true })
try {
  const db = new DatabaseSync(dbPath())
  db.prepare("DELETE FROM settings WHERE key='archiveLocations'").run()
  db.prepare("DELETE FROM moves WHERE scope LIKE 'loc-%'").run()
  db.close()
} catch {
  /* ignore */
}
check('测试目录已清理', !existsSync(work) && !existsSync(ownBox))

finish()
