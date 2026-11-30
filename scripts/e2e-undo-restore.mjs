/**
 * 收纳页：整理（左）与还原（右）两个方向必须清晰，不能重复
 *
 * 用户反馈：「撤销和还原的功能重叠了，你再好好优化这一页的交互逻辑，
 *            这个应该更加明显一些」
 *
 * 原来有三处做同一件事：
 *   工具栏「撤销这个位置」 / 右栏「一键全部还原」 / 每条记录「还原」
 * 而且右栏标题叫「搬运账本」，看不出那是「已经搬走、可以拿回来的东西」。
 *
 * 判定：
 *  1 工具栏不再有重复的「撤销这个位置」
 *  2 右栏标题是「已收纳」并能看出待还原数量
 *  3 两个方向各有一句说明（勾选后整理 / 点还原搬回去）
 *  4 整理后右栏出现该文件，可单条还原
 *  5 单条还原后文件回到原位置
 *  6 「全部还原」只作用于当前位置，不碰别的位置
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
const other = join(root, 'ZZTEST-另一个位置')
for (const d of [desktop, other]) {
  rmSync(d, { recursive: true, force: true })
  mkdirSync(d, { recursive: true })
}
// 桌面 2 个文件，另一个位置 1 个文件
for (const f of ['ZZTEST-桌面甲.pdf', 'ZZTEST-桌面乙.png']) writeFileSync(join(desktop, f), 'x')
writeFileSync(join(other, 'ZZTEST-别处丙.txt'), 'x')

const clear = () => {
  try {
    const db = new DatabaseSync(dbPath())
    db.prepare("DELETE FROM settings WHERE key='archiveLocations'").run()
    db.prepare("DELETE FROM moves").run()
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

// 建一个「另一个位置」，用来验证作用域
const added = await page.evaluate((p) => window.api.loc.add('另一个位置', p), other)
check('另一个收纳位置已创建', added?.ok === true, JSON.stringify(added))
await page.reload()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)
await page.getByRole('button', { name: '收纳', exact: true }).click()
await page.waitForTimeout(2200)

// 1) 工具栏无重复按钮
const toolbarText = await page.evaluate(() => {
  const sec = document.querySelector('section')
  const bar = sec?.querySelector('.toolbar') ?? sec
  return (bar?.textContent ?? '').replace(/\s+/g, ' ')
})
console.log('[1] 工具栏:', toolbarText.slice(0, 120))
check('工具栏不再有「撤销这个位置」', !toolbarText.includes('撤销这个位置'), toolbarText.slice(0, 120))

// 2) 右栏标题
const rightTitle = await page.evaluate(() => {
  const heads = Array.from(document.querySelectorAll('.panel-title, strong'))
  const t = heads.map((h) => (h.textContent ?? '').trim())
  return t.filter((x) => x.includes('已收纳') || x.includes('搬运账本'))
})
console.log('[2] 右栏标题:', JSON.stringify(rightTitle))
check('右栏标题改为「已收纳」', rightTitle.includes('已收纳'), JSON.stringify(rightTitle))
check('右栏不再叫「搬运账本」', !rightTitle.includes('搬运账本'), JSON.stringify(rightTitle))

// 3) 两个方向的说明都在
const hints = await page.evaluate(() => document.body.innerText)
check(
  '左栏用主按钮表达「勾选 → 整理」（原来的小字提示已去掉，避免窄窗口被截断）',
  /整理勾选的\s*\d+\s*个/.test(hints),
  hints.match(/整理勾选的\s*\d+\s*个/)?.[0] ?? '',
)
check('右栏有「就搬回原位置」的说明', hints.includes('就搬回原位置'), '')

// 4) 整理桌面 → 右栏出现记录
const deskCands = await page.evaluate(() => window.api.loc.candidates('desktop'))
const deskPick = deskCands.filter((c) => c.name.startsWith('ZZTEST-')).map((c) => c.path)
const applied = await page.evaluate((p) => window.api.loc.organize('desktop', p), deskPick)
console.log('[4] 整理:', JSON.stringify(applied))
check('桌面整理成功', applied?.moved === 2, JSON.stringify(applied))

await page.reload()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)
await page.getByRole('button', { name: '收纳', exact: true }).click()
await page.waitForTimeout(2200)

const rightList = await page.evaluate(() => {
  const items = Array.from(document.querySelectorAll('button')).map((b) => (b.textContent ?? '').trim())
  return {
    restoreBtns: items.filter((x) => x === '还原').length,
    hasAll: items.some((x) => x.includes('全部还原')),
    hasLocate: items.some((x) => x.includes('在收纳箱中显示')),
  }
})
console.log('[4] 右栏按钮:', JSON.stringify(rightList))
check('右栏每条都有「还原」按钮', rightList.restoreBtns === 2, JSON.stringify(rightList))
check('右栏有「全部还原」', rightList.hasAll, JSON.stringify(rightList))

// 5) 单条还原
await page.getByRole('button', { name: '还原', exact: true }).first().click()
await page.waitForTimeout(1800)
const afterOne = readdirSync(desktop)
console.log('[5] 桌面文件:', JSON.stringify(afterOne))
check('单条还原后有一个文件回到桌面', afterOne.filter((f) => f.startsWith('ZZTEST-')).length === 1, JSON.stringify(afterOne))

// 6) 全部还原（只作用于当前位置）
await page.reload()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)
await page.getByRole('button', { name: '收纳', exact: true }).click()
await page.waitForTimeout(2000)
// 先把「另一个位置」也整理一次，制造干扰
const otherCands = await page.evaluate(async () => {
  const l = await window.api.loc.list()
  const o = l.find((x) => x.name === '另一个位置')
  return { id: o?.id, cands: await window.api.loc.candidates(o?.id ?? '') }
})
if (otherCands.id) {
  const pick = otherCands.cands.filter((c) => c.name.startsWith('ZZTEST-')).map((c) => c.path)
  await page.evaluate(([id, p]) => window.api.loc.organize(id, p), [otherCands.id, pick])
}
await page.reload()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)
await page.getByRole('button', { name: '收纳', exact: true }).click()
await page.waitForTimeout(2000)

// 明确切回「收纳文件夹」（作用域断言的前提）
const tabBefore = await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('button')).find(
    (x) => (x.textContent ?? '').trim() === '收纳文件夹',
  )
  b?.click()
  return !!b
})
console.log('[6] 切回收纳文件夹:', tabBefore)
await page.waitForTimeout(2000)

const allBtn = page.getByRole('button', { name: /全部还原/ }).first()
await allBtn.click()
await page.waitForTimeout(600)
// 二次确认（防误触）：再点一次
const confirmBtn = page.getByRole('button', { name: /再点一次确认还原/ }).first()
if ((await confirmBtn.count()) > 0) {
  await confirmBtn.click()
  await page.waitForTimeout(2200)
} else {
  await page.waitForTimeout(2200)
}

const deskAfter = readdirSync(desktop).filter((f) => f.startsWith('ZZTEST-'))
// 整理后文件应在 <other>\收纳箱... 里；看它是否还在收纳箱（= 没被误还原）
const stillInOtherInbox = (() => {
  const hit = []
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, e.name)
      if (e.isDirectory()) walk(full)
      else if (e.name.startsWith('ZZTEST-')) hit.push(full)
    }
  }
  try {
    walk(join(other, '收纳箱'))
  } catch {
    /* 没有收纳箱 */
  }
  return hit
})()
console.log(
  '[6] 桌面:',
  JSON.stringify(deskAfter),
  '另一个位置的收纳箱里:',
  JSON.stringify(stillInOtherInbox.map((x) => x.replace(other, ''))),
)
check('全部还原把桌面文件都要回来', deskAfter.length === 2, JSON.stringify(deskAfter))
check(
  '全部还原没有碰「另一个位置」（它的文件仍在自己的收纳箱里）',
  stillInOtherInbox.length === 1,
  JSON.stringify(stillInOtherInbox),
)

await app.close()
clear()
for (const d of [desktop, other]) rmSync(d, { recursive: true, force: true })
check('测试数据已清理', true)

finish()
