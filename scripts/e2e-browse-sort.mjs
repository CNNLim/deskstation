/**
 * 浏览页主列表：按修改时间倒序（最新修改的在最上面）
 *
 * 用户要求：「我们的主界面这里，也要显示最新修改时间的文件，
 *            从上到下由时间顺序来排布！这个功能缺失」
 *
 * 之前完全是磁盘返回的原始顺序（基本是名称序），没有任何排序。
 *
 * 判定：
 *  1 默认排序值是「修改时间 新 → 旧」
 *  2 列表里文件按 mtime 严格倒序（最新在最前）
 *  3 文件夹始终排在文件前面（与资源管理器一致）
 *  4 切到「名称 A → Z」后按名称升序（文件夹仍在前）
 *  5 切到「大小 大 → 小」后按大小降序
 *  6 排序方式被记住（重开应用仍是上次选的）
 *  7 三种视图下顺序一致（列表/紧凑/图标）
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, writeFileSync, utimesSync, rmSync, existsSync } from 'node:fs'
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
rmSync(desktop, { recursive: true, force: true })
mkdirSync(desktop, { recursive: true })

/** 造文件并设 mtime；名称顺序与时间顺序**故意相反**，才能区分是按名称还是按时间 */
const now = Math.floor(Date.now() / 1000)
const mk = (name, mtimeSec, size = 1) => {
  const p = join(desktop, name)
  writeFileSync(p, 'x'.repeat(size))
  const t = new Date(mtimeSec * 1000)
  utimesSync(p, t, t)
}
mk('AAA-最旧.txt', now - 5000, 1) // 名称最前，时间最旧
mk('MMM-中间.txt', now - 3000, 50) // 名称中间，时间居中
mk('ZZZ-最新.txt', now - 100, 10) // 名称最后，时间最新
mkdirSync(join(desktop, 'ZZZ-一个文件夹'), { recursive: true })
const folderTime = new Date((now - 8000) * 1000)
utimesSync(join(desktop, 'ZZZ-一个文件夹'), folderTime, folderTime)

const clearSort = () => {
  try {
    const db = new DatabaseSync(dbPath())
    db.prepare("DELETE FROM settings WHERE key = 'browseSort'").run()
    db.close()
  } catch {
    /* 空库 */
  }
}
clearSort()

const launch = () =>
  electron.launch({ args: ['.'], cwd: process.cwd(), env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined } })

/** 从 DOM 读出列表顺序（列表视图） */
const readOrder = (page) =>
  page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('.list-row'))
    if (rows.length > 0) {
      // 行结构：图标 + 一个 div（里面第一行是名称，第二行是路径）
      return rows.map((r) => {
        const box = r.querySelector(':scope > div')
        const first = box?.firstElementChild
        return (first?.textContent ?? box?.textContent ?? '').trim()
      })
    }
    // 图标视图
    return Array.from(document.querySelectorAll('.icon-cell')).map((c) =>
      (c.querySelector('span')?.textContent ?? '').trim(),
    )
  })

const setSort = async (page, value) => {
  await page.selectOption('select[aria-label="排序方式"]', value)
  await page.waitForTimeout(700)
}

/** 确保当前是列表视图：图标视图的文件夹格子显示的是 DIR 徽标，读不到文件名 */
const ensureListView = async (page) => {
  const isList = await page.evaluate(() => document.querySelectorAll('.list-row').length > 0)
  if (isList) return
  await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll('button')).find((x) => (x.textContent ?? '').trim() === '列表')
    b?.click()
  })
  await page.waitForTimeout(1200)
}

const goDesktop = async (page) => {
  await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll('aside button')).find((x) =>
      (x.textContent ?? '').includes('桌面'),
    )
    b?.click()
  })
  await page.waitForTimeout(1500)
  await ensureListView(page)
}

let app = await launch()
let page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)

await goDesktop(page)

// 1) 默认排序值（等下拉真正渲染出来再读）
let sortValue = ''
for (let i = 0; i < 30; i++) {
  sortValue = await page.evaluate(
    () => document.querySelector('select[aria-label="排序方式"]')?.value ?? '',
  )
  if (sortValue) break
  await page.waitForTimeout(200)
}
console.log('[1] 默认排序:', sortValue)
check('默认按修改时间 新 → 旧', sortValue === 'mtime:desc', sortValue)
await ensureListView(page)
let order = await readOrder(page)
console.log('[2] 默认顺序:', JSON.stringify(order))

// 2) 文件按 mtime 倒序
const files = order.filter((n) => n.includes('最旧') || n.includes('中间') || n.includes('最新'))
check(
  '文件按修改时间倒序（最新在最上面）',
  JSON.stringify(files) === JSON.stringify(['ZZZ-最新.txt', 'MMM-中间.txt', 'AAA-最旧.txt']),
  JSON.stringify(files),
)

// 3) 文件夹在前
const dirIdx = order.findIndex((n) => n.includes('一个文件夹'))
const firstFileIdx = order.findIndex((n) => n.includes('最旧') || n.includes('中间') || n.includes('最新'))
check('文件夹排在文件前面', dirIdx >= 0 && dirIdx < firstFileIdx, `文件夹@${dirIdx} 首个文件@${firstFileIdx}`)

// 4) 名称升序
await setSort(page, 'name:asc')
await ensureListView(page)
order = await readOrder(page)
const byName = order.filter((n) => n.includes('最旧') || n.includes('中间') || n.includes('最新'))
console.log('[4] 名称升序:', JSON.stringify(byName))
check(
  '名称 A → Z 生效',
  JSON.stringify(byName) === JSON.stringify(['AAA-最旧.txt', 'MMM-中间.txt', 'ZZZ-最新.txt']),
  JSON.stringify(byName),
)
const dirIdx2 = order.findIndex((n) => n.includes('一个文件夹'))
check('名称排序时文件夹仍在前', dirIdx2 === 0, String(dirIdx2))

// 5) 大小降序
await setSort(page, 'size:desc')
await ensureListView(page)
order = await readOrder(page)
const bySize = order.filter((n) => n.includes('最旧') || n.includes('中间') || n.includes('最新'))
console.log('[5] 大小降序:', JSON.stringify(bySize))
check(
  '大小 大 → 小生效',
  JSON.stringify(bySize) === JSON.stringify(['MMM-中间.txt', 'ZZZ-最新.txt', 'AAA-最旧.txt']),
  JSON.stringify(bySize),
)

// 7) 三种视图顺序一致
await setSort(page, 'mtime:desc')
const listOrder = (await readOrder(page)).filter((n) => n.includes('最旧') || n.includes('中间') || n.includes('最新'))
await page.getByRole('button', { name: '图标', exact: true }).click()
await page.waitForTimeout(1200)
const iconOrder = (await readOrder(page)).filter((n) => n.includes('最旧') || n.includes('中间') || n.includes('最新'))
console.log('[7] 列表:', JSON.stringify(listOrder), '图标:', JSON.stringify(iconOrder))
check('图标视图顺序与列表一致', JSON.stringify(iconOrder) === JSON.stringify(listOrder), JSON.stringify({ listOrder, iconOrder }))
await page.getByRole('button', { name: '列表', exact: true }).click()
await page.waitForTimeout(800)

// 6) 持久化
await setSort(page, 'name:asc')
await app.close()
await new Promise((r) => setTimeout(r, 1500))
app = await launch()
page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)
const restored = await page.evaluate(
  () => document.querySelector('select[aria-label="排序方式"]')?.value ?? '',
)
console.log('[6] 重开后的排序:', restored)
check('排序方式被记住', restored === 'name:asc', restored)
await goDesktop(page)
const orderAfter = (await readOrder(page)).filter((n) => n.includes('最旧') || n.includes('中间') || n.includes('最新'))
check(
  '重开后仍按记住的方式排',
  JSON.stringify(orderAfter) === JSON.stringify(['AAA-最旧.txt', 'MMM-中间.txt', 'ZZZ-最新.txt']),
  JSON.stringify(orderAfter),
)

await app.close()
clearSort()
rmSync(desktop, { recursive: true, force: true })
check('测试数据已清理', !existsSync(desktop))

finish()
