/**
 * 收纳位置 验证（本次需求的核心）
 *
 * 本人要求：
 *  1. 「整理此文件夹」之后要能撤销
 *  2. 整理新的文件夹要显示在左栏（自定义名字），走二级菜单
 *  3. 收纳箱要与原来的区分开，支持一键撤销
 *  4. 要直观好用：位置在侧栏看得见、点得进去
 *
 * 判定项：
 *  1. 侧栏有「收纳位置」区，默认含「桌面」，且每个条目都标注「收纳箱」
 *  2. 侧栏不再有「新建收纳位置」入口（已按要求移除，统一走收纳页顶部）
 *  3. 建位置：名称自定义、来源=所选文件夹、收纳箱默认落在来源\收纳箱
 *  4. 候选只来自该来源文件夹
 *  5. 整理后文件进该位置自己的收纳箱（按类别分子夹），与默认收纳箱不同
 *  6. pending 计数正确；一键撤销后文件回到来源文件夹、pending 归零
 *  7. 撤销只影响这个位置（默认桌面的记录不受影响）
 *  8. 移除位置只移除定义，磁盘文件不删
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, writeFileSync, rmSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { check, finish } from './lib/check.mjs'
import { dbPath } from './lib/paths.mjs'
import { waitUiReady } from './lib/wait.mjs'

if (!process.env.DESKSTATION_DATA) {
  console.error('[拒绝运行] 必须设置 DESKSTATION_DATA（用 run-all-tests.mjs 运行）')
  process.exit(2)
}

const work = join(process.env.TEMP ?? 'C:\\Temp', 'ZZTEST-位置-来源')
const work2 = join(process.env.TEMP ?? 'C:\\Temp', 'ZZTEST-位置-第二个')
for (const d of [work, work2]) rmSync(d, { recursive: true, force: true })
for (const d of [work, work2]) mkdirSync(d, { recursive: true })
writeFileSync(join(work, 'ZZTEST-报告.pdf'), 'x')
writeFileSync(join(work, 'ZZTEST-表格.xlsx'), 'x')
writeFileSync(join(work, 'ZZTEST-图.png'), 'x')
writeFileSync(join(work2, 'ZZTEST-甲.txt'), 'x')

// 清掉上次留下的位置定义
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

// ── 1/2. 侧栏结构 ──────────────────────────────────────
const sidebar = await page.evaluate(() => {
  const aside = document.querySelector('aside')
  const btns = aside ? Array.from(aside.querySelectorAll('button')).map((b) => (b.textContent ?? '').trim()) : []
  return { btns }
})
console.log('[1] 侧栏按钮:', JSON.stringify(sidebar.btns))
check('侧栏有默认收纳位置（收纳文件夹）', sidebar.btns.some((b) => b.includes('收纳文件夹')))
check('侧栏位置条目带「收纳箱」标注', sidebar.btns.filter((b) => b.includes('收纳箱')).length >= 1)
// 侧栏那个入口已按用户要求删除；新建入口统一在「收纳」页顶部
check('侧栏不再有「新建收纳位置」（已按要求移除）', (await page.locator('aside').first().innerText()).includes('新建收纳位置') === false)

// ── 3. 建两个位置 ─────────────────────────────────────
const created = await page.evaluate(
  async ({ a, b }) => {
    const r1 = await window.api.loc.add('项目资料', a)
    const r2 = await window.api.loc.add('第二个位置', b)
    const list = await window.api.loc.list()
    return { r1, r2, list }
  },
  { a: work, b: work2 },
)
console.log('[3] 创建结果:', JSON.stringify(created.list.map((x) => ({ n: x.name, i: x.inbox }))))
const loc1 = created.list.find((x) => x.name === '项目资料')
const loc2 = created.list.find((x) => x.name === '第二个位置')
check('位置1 创建成功且名字自定义', !!loc1 && loc1.name === '项目资料', JSON.stringify(created.r1))
check('位置1 的收纳箱默认在来源里（<来源>\\收纳箱）', loc1?.inbox === join(work, '收纳箱'), loc1?.inbox)
check('位置2 创建成功', !!loc2)
check('两个位置互相独立（收纳箱不同）', loc1?.inbox !== loc2?.inbox)

// 侧栏刷新后能看到新位置
await page.reload()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)
const sidebar2 = await page.evaluate(() => {
  const aside = document.querySelector('aside')
  return aside ? Array.from(aside.querySelectorAll('button')).map((b) => (b.textContent ?? '').trim()) : []
})
console.log('[3b] 刷新后侧栏:', JSON.stringify(sidebar2.filter((b) => b.includes('项目') || b.includes('第二个'))))
check('新位置出现在侧栏（直观可见）', sidebar2.some((b) => b.includes('项目资料')), JSON.stringify(sidebar2))

// ── 4. 候选只来自该来源 ────────────────────────────────
const cands1 = await page.evaluate((id) => window.api.loc.candidates(id), loc1.id)
console.log('[4] 位置1 候选:', cands1.map((c) => c.name).join(', '))
check('候选只来自该来源文件夹（3 个测试文件）', cands1.filter((c) => c.name.startsWith('ZZTEST-')).length === 3, `${cands1.length} 项`)
check('候选里不含位置2 的文件', !cands1.some((c) => c.name.includes('ZZTEST-甲')))

// ── 5. 整理进自己的收纳箱 ──────────────────────────────
const org = await page.evaluate((id) => window.api.loc.organize(id), loc1.id)
console.log('[5] 整理结果:', JSON.stringify({ moved: org.moved, inbox: org.inbox }))
check('整理搬走了 3 个', org.moved === 3, `moved=${org.moved}`)
check('收纳箱就是该位置自己的（不是默认收纳箱）', org.inbox === join(work, '收纳箱'), org.inbox)
check('文件按类别进了子夹', existsSync(join(work, '收纳箱', '文档')), readdirSync(join(work, '收纳箱')).join(','))
check('来源文件夹已空出测试文件', !existsSync(join(work, 'ZZTEST-报告.pdf')))

// ── 6. pending + 一键撤销 ──────────────────────────────
const pending1 = await page.evaluate((id) => window.api.loc.pending(id), loc1.id)
check('待撤销计数为 3', pending1 === 3, `${pending1}`)

const undone = await page.evaluate((id) => window.api.loc.undo(id), loc1.id)
console.log('[6] 撤销结果:', JSON.stringify(undone))
check('一键撤销还原 3 个', undone.restored === 3, `restored=${undone.restored}`)
check('文件回到来源文件夹', existsSync(join(work, 'ZZTEST-报告.pdf')) === true)
check('撤销后待撤销归零', (await page.evaluate((id) => window.api.loc.pending(id), loc1.id)) === 0)

// ── 7. 撤销只影响本位置 ────────────────────────────────
const org2 = await page.evaluate((id) => window.api.loc.organize(id), loc2.id)
check('位置2 也能单独整理', org2.moved === 1, `moved=${org2.moved}`)
await page.evaluate((id) => window.api.loc.undo(id), loc1.id) // 再撤位置1（此时应为 0 条）
const pending2 = await page.evaluate((id) => window.api.loc.pending(id), loc2.id)
check('撤销位置1 不影响位置2 的记录', pending2 === 1, `位置2 待撤销=${pending2}`)

// ── 8. 移除位置不删文件 ────────────────────────────────
const removed = await page.evaluate((id) => window.api.loc.remove(id), loc2.id)
check('移除位置2 成功', removed.ok === true)
const listAfter = await page.evaluate(() => window.api.loc.list())
check('列表里不再有位置2', !listAfter.some((x) => x.name === '第二个位置'))
check('移除后磁盘文件夹仍在', existsSync(work2) === true)
check('移除后它的收纳箱里的文件仍在', existsSync(join(work2, '收纳箱')) === true)
check('桌面位置不可移除', (await page.evaluate(() => window.api.loc.remove('desktop')))?.ok === false)

await page.screenshot({ path: 'test-results/locations.png' })
await app.close()

// 清理
for (const d of [work, work2]) rmSync(d, { recursive: true, force: true })
try {
  const db = new DatabaseSync(dbPath())
  db.prepare("DELETE FROM settings WHERE key='archiveLocations'").run()
  db.prepare("DELETE FROM moves WHERE scope LIKE 'loc-%'").run()
  db.close()
} catch {
  /* ignore */
}
check('测试目录已清理', !existsSync(work) && !existsSync(work2))

finish()
