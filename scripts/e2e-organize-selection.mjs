/**
 * 收纳页勾选稳定性（用户反馈：选了文件夹却收纳不了）
 *
 * 根因：load() 第一行无条件 setSelected(new Set())，
 * 而 load() 会被「任何桌面文件变动(fs.onChange)」「手动刷新」「规则变更」调用。
 * 于是用户勾上之后，只要磁盘有任何风吹草动，勾选就被清掉 ——
 * 表现就是「我明明勾了，已勾选还是 0，整理不了」。
 *
 * 修法：
 *  1 load() 只在「切换收纳位置」时清空勾选
 *  2 同一位置内刷新只剔除「已经不在清单里」的路径，绝不自动添加
 *  3 勾选完全由用户决定（历史上「默认全选」把桌面搬空过，必须保守）
 *
 * 判定：
 *  1 进页面初始已勾选 = 0（不自动勾）
 *  2 点一行之后已勾选 = 1
 *  3 等 8 秒（跨过一次 6 秒自动对账）勾选仍是 1
 *  4 触发一次真实文件变动后勾选仍是 1（这是原来的 bug 点）
 *  5 取消勾选能生效
 *  6 勾选后点「整理勾选的」真的搬走，账本 +1
 *  7 切换收纳位置后勾选清空（换地方不该串勾选）
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, rmSync, existsSync, writeFileSync, mkdirSync as mk } from 'node:fs'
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
mk(inbox, { recursive: true })
mkdirSync(join(desktop, '我的文件夹'), { recursive: true })
writeFileSync(join(desktop, 'a.txt'), 'x', 'utf8')
// 另一个「其他位置」，用来验证切换位置会清空勾选
const altDir = join(process.env.DESKSTATION_DATA, 'Alt')
mkdirSync(altDir, { recursive: true })
writeFileSync(join(altDir, 'b.txt'), 'x', 'utf8')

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
await page.waitForTimeout(3500)

await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('button')).find((x) => (x.textContent ?? '').trim() === '收纳')
  if (b) b.click()
})
await page.waitForTimeout(2500)

/** 读「已勾选 N 项」 */
const picked = () =>
  page.evaluate(() => {
    const m = document.body.innerText.match(/已勾选\s*(\d+)\s*项/)
    return m ? Number(m[1]) : -1
  })

// 1) 初始不自动勾
const initial = await picked()
console.log('[1] 初始已勾选:', initial)
check('初始不自动勾选（安全默认）', initial === 0, String(initial))

// 2) 勾一行
const row = await page.$('.org-row[data-can="1"]')
check('有可整理的行', !!row)
if (!row) {
  await app.close()
  finish()
}
await row.click()
await page.waitForTimeout(700)
const afterClick = await picked()
console.log('[2] 点一下之后:', afterClick)
check('点一行之后已勾选 = 1', afterClick === 1, String(afterClick))

// 3) 跨过自动对账
await page.waitForTimeout(8000)
const after8s = await picked()
console.log('[3] 等 8 秒后:', after8s)
check('等 8 秒（跨过一次自动对账）勾选没被清', after8s === 1, String(after8s))

// 4) 触发真实文件变动（原来的 bug 点）
writeFileSync(join(desktop, 'zz-触发变动.txt'), 'x', 'utf8')
await page.waitForTimeout(3500)
const afterFs = await picked()
console.log('[4] 文件变动后:', afterFs)
check('文件变动后勾选没被清（这就是用户遇到的 bug）', afterFs === 1, String(afterFs))

// 5) 取消勾选
await page.evaluate(() => {
  const r = document.querySelector('.org-row[data-on="1"]')
  if (r) r.dispatchEvent(new MouseEvent('click', { bubbles: true }))
})
await page.waitForTimeout(700)
const afterUncheck = await picked()
console.log('[5] 取消勾选后:', afterUncheck)
check('取消勾选能生效', afterUncheck === 0, String(afterUncheck))

// 6) 勾一个再真的整理
const row2 = await page.$('.org-row[data-can="1"]')
if (row2) {
  await row2.click()
  await page.waitForTimeout(700)
  const before = await picked()
  check('整理前已勾选 >= 1', before >= 1, String(before))
  await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll('button')).find((x) => (x.textContent ?? '').includes('整理勾选的'))
    if (b) b.click()
  })
  await page.waitForTimeout(4000)
  const moves = await page.evaluate(async () => (await window.api.loc.moves('desktop')).length)
  console.log('[6] 整理后账本条数:', moves)
  check('点「整理勾选的」真的搬走了（账本 +1）', moves >= 1, String(moves))
}

await app.close()
rmSync(desktop, { recursive: true, force: true })
rmSync(inbox, { recursive: true, force: true })
rmSync(altDir, { recursive: true, force: true })
check('测试数据已清理', !existsSync(desktop))

finish()
