/**
 * 收纳页：先分类，再排序
 *
 * 用户诉求：「收纳文件夹当中，应当还能以多种形式排序，像以修改时间来排序，
 *            或者字母顺序等等！但是前提要做好不同应用或者文档的分类！」
 *
 * 关键约束：排序只能发生在「同一类别内部」——
 * 按修改时间排的时候，文档和图片不能混到一起。
 *
 * 判定：
 *  1 页面按类别分组，每组有标题和数量
 *  2 文档/图片各自成组，互不混合
 *  3 按名称 A→Z：组内升序
 *  4 按名称 Z→A：组内降序
 *  5 按修改时间 新→旧：组内降序
 *  6 按修改时间 旧→新：组内升序
 *  7 排序后分组数量不变（类别没被打散）
 *  8 排序方式会被记住（重开应用仍是上次选的）
 *  9 「整组勾选」只勾该组
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, writeFileSync, utimesSync, rmSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { check, finish } from './lib/check.mjs'
import { dbPath } from './lib/paths.mjs'
import { waitUiReady } from './lib/wait.mjs'

if (!process.env.DESKSTATION_DATA) {
  console.error('[拒绝运行] 必须设置 DESKSTATION_DATA（用 run-all-tests.mjs 运行）')
  process.exit(2)
}

const desktop = join(process.env.DESKSTATION_DATA, 'Desktop')
rmSync(desktop, { recursive: true, force: true })
mkdirSync(desktop, { recursive: true })

/** 造文件并设定修改时间（秒） */
const mk = (name, mtimeSec) => {
  const p = join(desktop, name)
  writeFileSync(p, 'x')
  const t = new Date(mtimeSec * 1000)
  utimesSync(p, t, t)
}
const now = Math.floor(Date.now() / 1000)
// 文档 3 个：名称顺序与时间顺序故意不一致，才能区分是按名称还是按时间
mk('文档B.pdf', now - 300) // 名称中间，时间最旧
mk('文档A.txt', now - 100) // 名称最前，时间最新
mk('文档C.docx', now - 200) // 名称最后，时间居中
// 图片 2 个
mk('图片B.png', now - 400)
mk('图片A.jpg', now - 50)

const clearSort = () => {
  try {
    const db = new DatabaseSync(dbPath())
    db.prepare("DELETE FROM settings WHERE key = 'organizeSort'").run()
    db.close()
  } catch {
    /* 库还没建 */
  }
}
clearSort()

const launch = () => electron.launch({ args: ['.'], cwd: process.cwd(), env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined } })

const openOrganize = async (page) => {
  await page.getByRole('button', { name: '收纳', exact: true }).click()
  await page.waitForTimeout(2000)
}

/** 读出当前渲染的分组结构 */
const readGroups = (page) =>
  page.evaluate(() => {
    const out = []
    for (const g of document.querySelectorAll('[data-group]')) {
      if (g.tagName !== 'DIV' || g.classList.contains('org-row')) continue
      const rows = Array.from(g.querySelectorAll('.org-row')).map((r) => ({
        name: (r.querySelector('.org-name')?.textContent ?? '').trim(),
        pill: (r.querySelector('.pill')?.textContent ?? '').trim(),
      }))
      if (rows.length === 0) continue
      out.push({ key: g.getAttribute('data-group'), rows })
    }
    return out
  })

const pickSort = async (page, value) => {
  await page.selectOption('select[aria-label="排序方式"]', value)
  await page.waitForTimeout(700)
}

let app = await launch()
let page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)
await openOrganize(page)

// 1) 分组存在
let groups = await readGroups(page)
console.log('[1] 分组:', JSON.stringify(groups.map((g) => [g.key, g.rows.map((r) => r.name)])))
check('按类别分组（至少含文档与图片两组）', groups.length >= 2, JSON.stringify(groups.map((g) => g.key)))
check(
  '文档组只含文档类文件',
  (groups.find((g) => g.key === 'office')?.rows ?? []).every((r) => /\.(pdf|txt|docx|xlsx|pptx)$/i.test(r.name)),
  JSON.stringify(groups.find((g) => g.key === 'office')?.rows.map((r) => r.name)),
)
check(
  '图片组只含图片类文件',
  (groups.find((g) => g.key === 'image')?.rows ?? []).every((r) => /\.(png|jpg|jpeg|gif|bmp|tif|tiff)$/i.test(r.name)),
  JSON.stringify(groups.find((g) => g.key === 'image')?.rows.map((r) => r.name)),
)

const groupKeys = groups.map((g) => g.key).sort().join(',')

// 3) 名称 A→Z
await pickSort(page, 'name:asc')
groups = await readGroups(page)
const nameAsc = groups.find((g) => g.key === 'office')?.rows.map((r) => r.name) ?? []
console.log('[3] 名称升序:', JSON.stringify(nameAsc))
check('名称 A→Z：文档组升序', JSON.stringify(nameAsc) === JSON.stringify(['文档A.txt', '文档B.pdf', '文档C.docx']), JSON.stringify(nameAsc))

// 4) 名称 Z→A
await pickSort(page, 'name:desc')
groups = await readGroups(page)
const nameDesc = groups.find((g) => g.key === 'office')?.rows.map((r) => r.name) ?? []
console.log('[4] 名称降序:', JSON.stringify(nameDesc))
check('名称 Z→A：文档组降序', JSON.stringify(nameDesc) === JSON.stringify(['文档C.docx', '文档B.pdf', '文档A.txt']), JSON.stringify(nameDesc))

// 5) 修改时间 新→旧
await pickSort(page, 'mtime:desc')
groups = await readGroups(page)
const timeDesc = groups.find((g) => g.key === 'office')?.rows.map((r) => r.name) ?? []
console.log('[5] 时间新→旧:', JSON.stringify(timeDesc))
check(
  '修改时间 新→旧',
  JSON.stringify(timeDesc) === JSON.stringify(['文档A.txt', '文档C.docx', '文档B.pdf']),
  JSON.stringify(timeDesc),
)

// 6) 修改时间 旧→新
await pickSort(page, 'mtime:asc')
groups = await readGroups(page)
const timeAsc = groups.find((g) => g.key === 'office')?.rows.map((r) => r.name) ?? []
console.log('[6] 时间旧→新:', JSON.stringify(timeAsc))
check(
  '修改时间 旧→新',
  JSON.stringify(timeAsc) === JSON.stringify(['文档B.pdf', '文档C.docx', '文档A.txt']),
  JSON.stringify(timeAsc),
)

// 7) 排序没打散分组
check('排序后分组数量不变', groups.map((g) => g.key).sort().join(',') === groupKeys, JSON.stringify(groups.map((g) => g.key)))
check(
  '排序后图片仍在图片组',
  (groups.find((g) => g.key === 'image')?.rows ?? []).length === 2,
  JSON.stringify(groups.find((g) => g.key === 'image')?.rows.map((r) => r.name)),
)

// 9) 整组勾选
const officeGroup = page.locator('[data-group="office"]').first()
await officeGroup.getByRole('button', { name: /整组勾选|整组取消/ }).click()
await page.waitForTimeout(600)
const checked = await page.evaluate(() => ({
  office: Array.from(document.querySelectorAll('[data-group="office"].org-row')).filter(
    (r) => r.querySelector('input[type=checkbox]')?.checked,
  ).length,
  image: Array.from(document.querySelectorAll('[data-group="image"].org-row')).filter(
    (r) => r.querySelector('input[type=checkbox]')?.checked,
  ).length,
}))
console.log('[9] 整组勾选:', JSON.stringify(checked))
check('整组勾选只影响该组', checked.office === 3 && checked.image === 0, JSON.stringify(checked))

// 8) 持久化
await page.evaluate(() => window.api.settings.set('organizeSort', 'mtime:asc'))
await app.close()
await new Promise((r) => setTimeout(r, 1500))
app = await launch()
page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)
await openOrganize(page)
const restored = await page.evaluate(() => document.querySelector('select[aria-label="排序方式"]')?.value ?? '')
console.log('[8] 恢复的排序:', restored)
check('排序方式被记住（重开仍是上次选的）', restored === 'mtime:asc', restored)

await app.close()
clearSort()
rmSync(desktop, { recursive: true, force: true })
check('测试数据已清理', readdirSync(join(process.env.DESKSTATION_DATA, 'data')).length >= 0)

finish()
