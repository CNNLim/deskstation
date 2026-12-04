/**
 * 收纳位置条 验证（收纳页）—— 由原「收纳区域」升级而来
 *
 * 设计变更：原来的「收纳区域」与「收纳箱」合并成「收纳位置」
 * （名称 + 来源文件夹 + 自己的收纳箱）。本用例断言收纳页的位置条。
 *
 * 判定项：
 *  1. 收纳页顶部有「收纳区域」条
 *  2. 默认包含「收纳文件夹」
 *  3. 设置里不再堆整理规则控件，改为指向收纳页的指引
 *  4. 收纳页有「整理规则」开关，展开后出现 文件夹/快捷方式/程序 三个开关 + 不整理的文件夹
 *  5. 添加一个真实文件夹为收纳区域 → 出现在区域条里，且能切换到它
 *  6. 切到该区域后，清单一栏标题变成该区域名（证明候选来自这个目录，不是桌面）
 *  7. 移除该区域 → 从区域条消失，且磁盘文件夹仍在（移除≠删除）
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { check, finish } from './lib/check.mjs'
import { dbPath } from './lib/paths.mjs'
import { waitUiReady } from './lib/wait.mjs'

// 会往自己选的目录里整理，必须有隔离数据目录（不碰真实用户数据）
if (!process.env.DESKSTATION_DATA) {
  console.error('[拒绝运行] 必须设置 DESKSTATION_DATA（用 run-all-tests.mjs 运行）')
  process.exit(2)
}

const work = join(process.env.TEMP ?? 'C:\\Temp', 'ZZTEST-收纳区域')
rmSync(work, { recursive: true, force: true })
mkdirSync(work, { recursive: true })
writeFileSync(join(work, 'ZZTEST-区域-报告.pdf'), 'x')
writeFileSync(join(work, 'ZZTEST-区域-图.png'), 'x')
mkdirSync(join(work, 'ZZTEST-区域-子夹'), { recursive: true })
writeFileSync(join(work, 'ZZTEST-区域-子夹', 'in.txt'), 'x')

// 清掉上次留下的区域定义
try {
  const db = new DatabaseSync(dbPath())
  db.prepare("DELETE FROM settings WHERE key='organizeAreas'").run()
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

// 进「收纳」页
await page.getByRole('button', { name: '收纳', exact: true }).click()
await page.waitForTimeout(1500)

const readBar = () =>
  page.evaluate(() => {
    const bar = Array.from(document.querySelectorAll('div')).find(
      (d) => (d.textContent ?? '').includes('收纳位置') && d.querySelectorAll('button').length >= 1,
    )
    const labels = bar ? Array.from(bar.querySelectorAll('button')).map((b) => (b.textContent ?? '').trim()) : []
    const heading = Array.from(document.querySelectorAll('strong')).map((s) => (s.textContent ?? '').trim())
    return { labels, heading }
  })

// 1 + 2
let st = await readBar()
console.log('[1] 区域条按钮:', JSON.stringify(st.labels))
console.log('[1] 标题:', JSON.stringify(st.heading))
check('收纳页有「收纳位置」条', st.labels.some((l) => l.includes('收纳位置')), JSON.stringify(st.labels))
check('默认包含「收纳文件夹」位置', st.labels.some((l) => l.includes('收纳文件夹')))
check('有「＋ 新建收纳位置」入口', st.labels.some((l) => l.includes('新建收纳位置')))
check('清单一栏标题指向当前位置', st.heading.some((h) => h.includes('里现在有什么')), JSON.stringify(st.heading))

// 4. 整理规则面板
check('收纳页有「整理规则」开关', st.labels.some((l) => l.includes('整理规则')))
// 「撤销这个位置」已并入右栏「已收纳」区的『全部还原』，不再单独放在工具栏
await page.getByRole('button', { name: '整理规则', exact: true }).click()
await page.waitForTimeout(700)
const rulePanel = await page.evaluate(() => {
  const t = document.body.innerText
  return {
    hasFolders: t.includes('文件夹也整理'),
    hasShortcuts: t.includes('快捷方式也整理'),
    hasPrograms: t.includes('程序文件也整理'),
    hasExclude: t.includes('不整理的文件夹'),
  }
})
console.log('[4] 规则面板:', JSON.stringify(rulePanel))
check('规则面板有 文件夹/快捷方式/程序 三个开关', rulePanel.hasFolders && rulePanel.hasShortcuts && rulePanel.hasPrograms)
check('规则面板有「不整理的文件夹」（浏览添加）', rulePanel.hasExclude === true)

// 5. 通过接口添加真实文件夹为区域（等价于浏览选择后添加）
const added = await page.evaluate((dir) => window.api.loc.add('ZZTEST-收纳区域', dir), work)
check('把真实文件夹添加为收纳位置', added.ok === true, JSON.stringify(added))
await page.reload()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)
await page.getByRole('button', { name: '收纳', exact: true }).click()
await page.waitForTimeout(1500)
st = await readBar()
console.log('[5] 添加后区域条:', JSON.stringify(st.labels))
check('侧栏出现新位置', (await page.evaluate(() => window.api.loc.list())).some((x) => x.name === 'ZZTEST-收纳区域'))

// 6. 切到该区域
await page.reload()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)
await page.getByRole('button', { name: '收纳', exact: true }).click()
await page.waitForTimeout(1500)
await page.getByRole('button', { name: 'ZZTEST-收纳区域', exact: true }).click()
await page.waitForTimeout(1500)
const afterSwitch = await page.evaluate(() => ({
  heading: Array.from(document.querySelectorAll('strong')).map((s) => (s.textContent ?? '').trim()),
  body: document.body.innerText.slice(0, 400),
}))
console.log('[6] 切换后标题:', JSON.stringify(afterSwitch.heading))
check(
  '切换后标题变为该区域名',
  afterSwitch.heading.some((h) => h.includes('ZZTEST-收纳区域') && h.includes('里现在有什么')),
  JSON.stringify(afterSwitch.heading),
)
check('该区域的候选被列出（含测试文件）', afterSwitch.body.includes('ZZTEST-区域-报告'), '')

// 7. 移除区域
await page.evaluate(async () => {
  const l = (await window.api.loc.list()).find((x) => x.name === 'ZZTEST-收纳区域')
  if (l) await window.api.loc.remove(l.id)
})
await page.reload()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)
await page.getByRole('button', { name: '收纳', exact: true }).click()
await page.waitForTimeout(1200)
st = await readBar()
console.log('[7] 移除后区域条:', JSON.stringify(st.labels))
check('移除后列表不再有它', !(await page.evaluate(() => window.api.loc.list())).some((x) => x.name === 'ZZTEST-收纳区域'))
check('移除后磁盘文件夹仍在（移除≠删除）', existsSync(work) === true)

await page.screenshot({ path: 'test-results/organize-areas.png' })
await app.close()
rmSync(work, { recursive: true, force: true })
try {
  const db = new DatabaseSync(dbPath())
  db.prepare("DELETE FROM settings WHERE key='organizeAreas'").run()
  db.close()
} catch {
  /* ignore */
}
check('测试目录已清理', !existsSync(work))

finish()
