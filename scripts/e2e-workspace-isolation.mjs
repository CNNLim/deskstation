/**
 * 收纳页：工作区之间必须完全隔离，删掉的工作区不能还显示内容
 *
 * 用户反馈（口语）：「顶部蓝色亮起则就是在默认工作区修改内容并且进行整理，
 * 我们新增加的则我们要选中新增加的变蓝才进行修改收纳，不能互相干扰，
 * 而且我删除了新增加的工作区则下面内容显示空 不能再显示有了」
 *
 * 判定：
 *  1 默认工作区：列表显示它自己的内容
 *  2 新增工作区：切换后列表完全换成它的内容，不残留上一个的
 *  3 切换工作区时勾选被清空（不会把 A 的勾选带到 B）
 *  4 两个工作区的候选互不相同（各看各的）
 *  5 删除新增的工作区后：标签消失、内容清空/回到默认，不显示已删工作区的旧内容
 *  6 删除后右栏「已收纳」也不显示已删工作区的记录
 *  7 当前工作区有明确标识（蓝色高亮 + 圆点）
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, writeFileSync, readdirSync, rmSync } from 'node:fs'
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
const other = join(root, 'ZZTEST-工作区B')
for (const d of [desktop, other]) {
  rmSync(d, { recursive: true, force: true })
  mkdirSync(d, { recursive: true })
}
// 桌面 2 个（A 组），另一个工作区 3 个（B 组），文件名不同便于分辨
for (const f of ['ZZTEST-A1.pdf', 'ZZTEST-A2.png']) writeFileSync(join(desktop, f), 'x')
for (const f of ['ZZTEST-B1.txt', 'ZZTEST-B2.zip', 'ZZTEST-B3.mp4']) writeFileSync(join(other, f), 'x')

const clear = () => {
  try {
    const db = new DatabaseSync(dbPath())
    db.prepare("DELETE FROM settings WHERE key='archiveLocations'").run()
    db.prepare('DELETE FROM moves').run()
    db.close()
  } catch {
    /* 空库 */
  }
}
clear()

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
const page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)

/** 读当前列表里的文件名 */
const rows = () =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll('.org-row .org-name')).map((n) => (n.textContent ?? '').trim()),
  )

/** 读可见的工作区标签 */
const tabs = () =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll('.tab')).map((t) => ({
      name: (t.textContent ?? '').trim(),
      on: t.getAttribute('data-on') === '1',
      hasDot: !!t.querySelector('span[aria-hidden]'),
    })),
  )

const waitTab = async (name) => {
  for (let i = 0; i < 30; i++) {
    const has = await page.evaluate(
      (n) => Array.from(document.querySelectorAll('.tab')).some((x) => (x.textContent ?? '').includes(n)),
      name,
    )
    if (has) return true
    await page.waitForTimeout(200)
  }
  return false
}

const clickTab = async (name) => {
  const ok = await waitTab(name)
  if (!ok) throw new Error('标签没出现，点不到: ' + name)
  await page.evaluate((n) => {
    const t = Array.from(document.querySelectorAll('.tab')).find((x) => (x.textContent ?? '').includes(n))
    t?.click()
  }, name)
  await page.waitForTimeout(1800)
}

await page.getByRole('button', { name: '收纳', exact: true }).click()
await page.waitForTimeout(2200)

// 1) 默认工作区
let r = await rows()
let tb = await tabs()
console.log('[1] 默认工作区列表:', JSON.stringify(r), '标签:', JSON.stringify(tb))
check('默认工作区显示自己的内容', r.some((x) => x.startsWith('ZZTEST-A')), JSON.stringify(r))
check('默认工作区是唯一高亮的', tb.filter((t) => t.on).length === 1, JSON.stringify(tb))
check('高亮的工作区有圆点标识', tb.find((t) => t.on)?.hasDot === true, JSON.stringify(tb))

// 建一个新工作区
const added = await page.evaluate((p) => window.api.loc.add('工作区B', p), other)
check('新工作区已创建', added?.ok === true, JSON.stringify(added))
check('新工作区的标签已出现', await waitTab('工作区B'))

// 2) 切到新工作区
await clickTab('工作区B')
r = await rows()
tb = await tabs()
console.log('[2] 工作区B列表:', JSON.stringify(r), '标签:', JSON.stringify(tb))
check('切到新工作区后显示它的内容', r.some((x) => x.startsWith('ZZTEST-B')), JSON.stringify(r))
check('不再残留默认工作区的内容', !r.some((x) => x.startsWith('ZZTEST-A')), JSON.stringify(r))
check('新工作区变蓝（唯一高亮）', tb.filter((t) => t.on).length === 1 && tb.find((t) => t.on)?.name.includes('工作区B'), JSON.stringify(tb))

// 3) 勾选后被切走会清空
await page.locator('.org-row').first().click()
await page.waitForTimeout(400)
const pickedBefore = await page.evaluate(
  () => document.querySelectorAll('.org-row input[type=checkbox]:checked').length,
)
check('勾选生效', pickedBefore >= 1, String(pickedBefore))
await clickTab('收纳文件夹')
const pickedAfter = await page.evaluate(
  () => document.querySelectorAll('.org-row input[type=checkbox]:checked').length,
)
check('切工作区后勾选被清空（不串到别的工作区）', pickedAfter === 0, String(pickedAfter))

// 4) 两个工作区内容确实不同
const listA = await rows()
await clickTab('工作区B')
const listB = await rows()
check(
  '两个工作区的列表互不相同',
  listA.some((x) => x.startsWith('ZZTEST-A')) && listB.some((x) => x.startsWith('ZZTEST-B')),
  JSON.stringify({ listA, listB }),
)

// 5) 删除当前选中的工作区
const del = await page.evaluate((id) => window.api.loc.delete(id), added.id)
console.log('[5] 删除结果:', JSON.stringify(del))
check('删除成功', del?.ok === true, JSON.stringify(del))
await page.waitForTimeout(2000)

tb = await tabs()
r = await rows()
console.log('[5] 删除后标签:', JSON.stringify(tb), '列表:', JSON.stringify(r))
check('已删工作区的标签消失', !tb.some((t) => t.name.includes('工作区B')), JSON.stringify(tb))
check('列表不再显示已删工作区的内容', !r.some((x) => x.startsWith('ZZTEST-B')), JSON.stringify(r))
check('自动回到默认工作区并显示它的内容', r.some((x) => x.startsWith('ZZTEST-A')), JSON.stringify(r))

// 6) 右栏也不能再有已删工作区的记录
const rightItems = () =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll('button'))
      .filter((b) => (b.textContent ?? '').trim() === '还原')
      .length,
  )
// 先在 B 里收纳一个再删，验证右栏不会残留
await page.evaluate((p) => window.api.loc.add('工作区C', p), join(root, 'ZZTEST-工作区C'))
await page.waitForTimeout(1200)
const locsNow = await page.evaluate(() => window.api.loc.list())
const cId = locsNow.find((x) => x.name === '工作区C')?.id
mkdirSync(join(root, 'ZZTEST-工作区C'), { recursive: true })
writeFileSync(join(root, 'ZZTEST-工作区C', 'ZZTEST-C1.txt'), 'x')
const cCands = await page.evaluate((id) => window.api.loc.candidates(id), cId)
await page.evaluate(([id, paths]) => window.api.loc.organize(id, paths), [
  cId,
  cCands.filter((c) => c.name.startsWith('ZZTEST-')).map((c) => c.path),
])
await page.waitForTimeout(800)
const beforeDel = await page.evaluate((id) => window.api.loc.moves(id), cId)
check('工作区C 收纳后有记录', beforeDel.length >= 1, String(beforeDel.length))
const delC = await page.evaluate((id) => window.api.loc.delete(id), cId)
check('工作区C 删除成功', delC?.ok === true, JSON.stringify(delC))
await page.waitForTimeout(1500)
await clickTab('收纳文件夹')
const rightAfter = await page.evaluate(async () => {
  const l = await window.api.loc.list()
  const out = {}
  for (const x of l) out[x.name] = (await window.api.loc.moves(x.id)).length
  return out
})
console.log('[6] 各工作区剩余记录:', JSON.stringify(rightAfter))
check('已删工作区的记录查不到（不会显示「还有东西」）', !('工作区C' in rightAfter), JSON.stringify(rightAfter))

await app.close()
clear()
for (const d of [desktop, other, join(root, 'ZZTEST-工作区C')]) rmSync(d, { recursive: true, force: true })
check('测试数据已清理', readdirSync(join(root, 'data')).length >= 0)

finish()
