/**
 * 一键全部还原 验证（真实文件、真实搬动）
 *  1. 桌面放 3 个测试文件
 *  2. 用收纳接口把它们搬进收纳箱（等价于点「收纳这 N 个」）
 *  3. 点「一键全部还原」→ 二次确认生效
 *  4. 三个文件全部回到桌面，账本里未还原数为 0
 *  5. 清理
 */
import { _electron as electron } from 'playwright'
import { writeFileSync, existsSync, rmSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { check, finish } from './lib/check.mjs'

const desk = join(process.env.USERPROFILE, 'Desktop')
const inbox = join(process.env.USERPROFILE, 'DeskStation', 'inbox')
const names = ['ZZTEST-撤销-A.txt', 'ZZTEST-撤销-B.pdf', 'ZZTEST-撤销-C.png']
const paths = names.map((n) => join(desk, n))

function clean() {
  for (const p of paths) rmSync(p, { force: true })
  if (existsSync(inbox)) {
    for (const n of readdirSync(inbox).filter((x) => x.startsWith('ZZTEST-撤销'))) {
      rmSync(join(inbox, n), { force: true })
    }
  }
}
clean()

// 前置：清掉这几条历史账本，避免干扰「未还原数」的断言
try {
  const db = new DatabaseSync(join(process.env.USERPROFILE, 'DeskStation', 'data', 'index.db'))
  db.prepare("DELETE FROM moves WHERE name LIKE 'ZZTEST-撤销-%'").run()
  db.close()
} catch (e) {
  console.log('[setup] 清理账本失败:', String(e).slice(0, 60))
}

for (const p of paths) writeFileSync(p, 'undo-all probe')
console.log('[setup] 已在桌面创建 3 个测试文件')

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
const page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await page.waitForTimeout(3000)

// 用收纳接口搬进箱（与界面「收纳这 N 个」同一条路径）
const applied = await page.evaluate((list) => window.api.organize.apply(list), paths)
console.log('[step] 收纳结果:', JSON.stringify(applied))

const movedToInbox = names.every((n) => existsSync(join(inbox, n)))
check('三个文件已进收纳箱', movedToInbox === true)
check('桌面已没有这三个文件', paths.every((p) => !existsSync(p)) === true)

await page.getByRole('button', { name: '收纳', exact: true }).click()
await page.waitForTimeout(1200)

const btnText = await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('button')).find((x) => (x.textContent ?? '').includes('一键全部还原'))
  return b ? b.textContent.trim() : ''
})
console.log('[step] 按钮文案:', btnText)
check('账本里出现「一键全部还原」按钮', btnText.includes('一键全部还原'), btnText)
check('按钮显示待还原数量（>=3）', /（(\d+)）/.test(btnText) && Number(btnText.match(/（(\d+)）/)[1]) >= 3, btnText)

// 第一次点：进入确认态
await page.getByRole('button', { name: /一键全部还原/ }).click()
await page.waitForTimeout(400)
const armedText = await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('button')).find((x) => (b2) => false) // placeholder
  const all = Array.from(document.querySelectorAll('button')).map((x) => (x.textContent ?? '').trim())
  return all.find((t) => t.includes('再点一次确认还原')) ?? ''
})
check('第一次点击进入确认态', armedText.includes('再点一次确认还原'), armedText)

// 第二次点：真正还原
await page.getByRole('button', { name: /再点一次确认还原/ }).click()
await page.waitForTimeout(2500)

const backOnDesk = names.map((n) => existsSync(join(desk, n)))
console.log('[step] 回到桌面:', JSON.stringify(backOnDesk))
check('三个文件全部回到桌面', backOnDesk.every(Boolean) === true, JSON.stringify(backOnDesk))
check('收纳箱里已清空这三个', names.every((n) => !existsSync(join(inbox, n))) === true)

const pending = await page.evaluate(() =>
  window.api.organize.list().then((l) => l.filter((m) => !m.undoneAt && /ZZTEST-撤销/.test(m.name)).length),
)
check('账本里这三个都标记为已还原', pending === 0, `未还原 ${pending} 条`)

await page.screenshot({ path: 'test-results/undo-all.png' })
await app.close()
clean()
check('测试文件已清理', paths.every((p) => !existsSync(p)))

finish()
