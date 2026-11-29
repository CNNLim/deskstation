/**
 * 自定义整理范围（二级界面）的端到端验证
 *
 * 用户诉求：「在这里可以点完弹出二级界面继续进行自定义哪些可以整理哪些不能整理，
 *            不做这个功能这一页这个功能就等于0」
 *
 * 判定：
 *  1 收纳页有「自定义范围」按钮
 *  2 点开弹出二级对话框，列出类别与每类实际内容
 *  3 点某一类 → 该行从「整理」变为「不整理」（可来回切换）
 *  4 切到「按项目」，逐项也能标记
 *  5 保存后对话框关闭，候选立刻重算：被排除的项变成 skip 且理由写明
 *  6 界面标签同步（保留 / 可整理）
 *  7 偏好持久化：重开应用后仍然生效
 *  8 「全部允许」能一键清空设置
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { check, finish } from './lib/check.mjs'
import { dbPath } from './lib/paths.mjs'
import { waitUiReady } from './lib/wait.mjs'

if (!process.env.DESKSTATION_DATA) {
  console.error('[拒绝运行] 必须设置 DESKSTATION_DATA（用 run-all-tests.mjs 运行）')
  process.exit(2)
}

const work = join(process.env.TEMP ?? 'C:\\Temp', 'ZZTEST-自定义')
rmSync(work, { recursive: true, force: true })
mkdirSync(work, { recursive: true })
const desktop = join(process.env.DESKSTATION_DATA, 'Desktop')
mkdirSync(desktop, { recursive: true })
for (const f of ['报告.pdf', '表格.xlsx', '图片1.png', '图片2.png', '视频.mp4', '压缩.zip', '笔记.txt']) {
  writeFileSync(join(desktop, f), 'x')
}

const clearPrefs = () => {
  try {
    const db = new DatabaseSync(dbPath())
    db.prepare("DELETE FROM settings WHERE key LIKE 'orgPrefs:%'").run()
    db.close()
  } catch {
    /* 库还没建 */
  }
}
clearPrefs()

const launch = async () =>
  electron.launch({
    args: ['.'],
    cwd: process.cwd(),
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
  })

const openOrganize = async (page) => {
  await page.getByRole('button', { name: '收纳', exact: true }).click()
  await page.waitForTimeout(1800)
}

let app = await launch()
let page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)
await openOrganize(page)

// 1) 按钮存在
const hasBtn = (await page.getByRole('button', { name: /自定义范围/ }).count()) > 0
check('收纳页有「自定义范围」按钮', hasBtn)

// 2) 打开对话框
await page.getByRole('button', { name: /自定义范围/ }).first().click()
await page.waitForTimeout(800)
const dlg = page.locator('[role="dialog"][aria-label="自定义整理范围"]')
check('二级对话框已打开', (await dlg.count()) === 1)

const catRows = await page.evaluate(() => {
  const d = document.querySelector('[role="dialog"][aria-label="自定义整理范围"]')
  return Array.from(d?.querySelectorAll('.org-row') ?? []).map((r) => ({
    name: (r.querySelector('.org-name')?.textContent ?? '').trim(),
    pill: (r.querySelector('.pill')?.textContent ?? '').trim(),
  }))
})
console.log('[1] 类别行:', JSON.stringify(catRows))
check('列出类别（文档/图片/视频/压缩包）', catRows.length >= 4 && catRows.every((r) => r.pill === '整理'))

// 3) 点「图片」→ 不整理，再点回来
const imgRow = dlg.locator('.org-row', { hasText: '图片' }).first()
await imgRow.click()
await page.waitForTimeout(300)
const off1 = await page.evaluate(() => {
  const d = document.querySelector('[role="dialog"][aria-label="自定义整理范围"]')
  const r = Array.from(d?.querySelectorAll('.org-row') ?? []).find((x) => (x.querySelector('.org-name')?.textContent ?? '').includes('图片'))
  return (r?.querySelector('.pill')?.textContent ?? '').trim()
})
check('点一下变成「不整理」', off1 === '不整理', off1)

await imgRow.click()
await page.waitForTimeout(300)
const back1 = await page.evaluate(() => {
  const d = document.querySelector('[role="dialog"][aria-label="自定义整理范围"]')
  const r = Array.from(d?.querySelectorAll('.org-row') ?? []).find((x) => (x.querySelector('.org-name')?.textContent ?? '').includes('图片'))
  return (r?.querySelector('.pill')?.textContent ?? '').trim()
})
check('再点一下能切回「整理」', back1 === '整理', back1)

// 4) 按项目
await page.getByRole('button', { name: /按项目/ }).click()
await page.waitForTimeout(400)
const itemRows = await page.evaluate(() => {
  const d = document.querySelector('[role="dialog"][aria-label="自定义整理范围"]')
  return Array.from(d?.querySelectorAll('.org-row') ?? []).length
})
check('「按项目」列出每一项', itemRows >= 7, String(itemRows))

// 回到按类别，关掉图片 + 保存
await page.getByRole('button', { name: /按类别/ }).click()
await page.waitForTimeout(300)
await dlg.locator('.org-row', { hasText: '图片' }).first().click()
await page.waitForTimeout(300)
await page.getByRole('button', { name: '保存', exact: true }).click()
await page.waitForTimeout(1600)

// 5) 保存后候选重算
const afterSave = await page.evaluate(async () => {
  const c = await window.api.loc.candidates('desktop')
  return {
    closed: document.querySelector('[role="dialog"][aria-label="自定义整理范围"]') === null,
    skips: c.filter((x) => x.decision === 'skip').map((x) => ({ n: x.name, r: x.reason })),
  }
})
console.log('[5] 保存后 skip:', JSON.stringify(afterSave.skips))
check('保存后对话框关闭', afterSave.closed)
check(
  '图片被排除且理由写明',
  afterSave.skips.some((s) => s.n === '图片1.png' && s.r.includes('图片')),
  JSON.stringify(afterSave.skips),
)

// 6) 界面标签同步
await page.waitForTimeout(900)
const pills = await page.evaluate(() =>
  Array.from(document.querySelectorAll('.org-row .pill')).map((p) => (p.textContent ?? '').trim()),
)
console.log('[6] 界面标签:', JSON.stringify(pills))
check('界面出现「保留」标签', pills.filter((p) => p === '保留').length >= 2, JSON.stringify(pills))
check('界面仍有「可整理」', pills.filter((p) => p === '可整理').length >= 3)

// 7) 持久化：重开应用
await app.close()
await new Promise((r) => setTimeout(r, 1500))
app = await launch()
page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)
const persisted = await page.evaluate(async () => {
  const p = await window.api.loc.prefs('desktop')
  const c = await window.api.loc.candidates('desktop')
  return {
    disabled: p.disabledCategories,
    imageSkip: c.some((x) => x.name === '图片1.png' && x.decision === 'skip'),
  }
})
check('偏好持久化：类别仍然被排除', persisted.disabled.includes('image'), JSON.stringify(persisted))
check('偏好持久化：图片仍不可整理', persisted.imageSkip === true)

// 8) 全部允许
await openOrganize(page)
await page.getByRole('button', { name: /自定义范围/ }).first().click()
await page.waitForTimeout(800)
await page.getByRole('button', { name: '全部允许', exact: true }).click()
await page.waitForTimeout(300)
await page.getByRole('button', { name: '保存', exact: true }).click()
await page.waitForTimeout(1400)
const cleared = await page.evaluate(async () => {
  const p = await window.api.loc.prefs('desktop')
  const c = await window.api.loc.candidates('desktop')
  return {
    disabled: p.disabledCategories.length,
    movable: c.filter((x) => x.decision === 'move').length,
  }
})
check('「全部允许」清空设置后可整理项恢复', cleared.disabled === 0 && cleared.movable >= 6, JSON.stringify(cleared))

await app.close()
clearPrefs()
rmSync(work, { recursive: true, force: true })
rmSync(desktop, { recursive: true, force: true })
check('测试数据已清理', true)

finish()
