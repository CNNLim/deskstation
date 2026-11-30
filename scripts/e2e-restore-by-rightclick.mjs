/**
 * 浏览页：右键收纳箱里的文件 → 「还原到原位置」（精准复原）
 *
 * 用户要求：「希望在这页展示的时候，右键某个已收纳的软件也能精准复原，这样更加方便」
 * 也就是在浏览页看收纳箱内容时，不用跑去收纳页翻账本，直接右键放回去。
 *
 * 判定：
 *  1 收纳箱里的文件，右键菜单出现「还原到原位置」
 *  2 点它之后：文件回到原位置（桌面），收纳箱里不再有它
 *  3 账本里那条记录被标记为已还原
 *  4 只还原这一个，其它已收纳的文件不受影响
 *  5 不在收纳箱里的普通文件，右键菜单**没有**这一项
 *  6 对不属于收纳箱的文件调用接口，如实报错而不是乱还原
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, writeFileSync, existsSync, rmSync, readdirSync } from 'node:fs'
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
for (const f of ['ZZTEST-甲.pdf', 'ZZTEST-乙.png', 'ZZTEST-丙.txt']) {
  writeFileSync(join(desktop, f), 'x')
}
// 再造一个带子目录的文件夹：验证「文件夹也能还原」且深层内容完整
mkdirSync(join(desktop, 'ZZTEST-丁文件夹', '子目录'), { recursive: true })
writeFileSync(join(desktop, 'ZZTEST-丁文件夹', 'inner.txt'), 'x')
writeFileSync(join(desktop, 'ZZTEST-丁文件夹', '子目录', 'deep.txt'), 'x')

const clear = () => {
  try {
    const db = new DatabaseSync(dbPath())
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

// 先把三个文件收纳进收纳箱
const organized = await page.evaluate(async () => {
  const c = await window.api.loc.candidates('desktop')
  const pick = c.filter((x) => x.name.startsWith('ZZTEST-')).map((x) => x.path)
  return window.api.loc.organize('desktop', pick)
})
console.log('[setup] 收纳:', JSON.stringify(organized))
check('三个文件 + 一个文件夹已收纳', organized?.moved === 4, JSON.stringify(organized))

const paths = await page.evaluate(() => window.api.paths())
const inboxFiles = () => {
  try {
    const out = []
    // 只数收纳箱**顶层**的 ZZTEST 项（文件夹算一个，不进去数里面的文件）
    for (const e of readdirSync(paths.inbox, { withFileTypes: true })) {
      if (e.name.startsWith('ZZTEST-')) out.push(join(paths.inbox, e.name))
    }
    return out
  } catch {
    return []
  }
}
const inInbox = inboxFiles()
console.log('[setup] 收纳箱里的测试文件:', JSON.stringify(inInbox.map((p) => p.replace(paths.inbox, ''))))
check('收纳箱里现在有 4 个', inInbox.length === 4, String(inInbox.length))

// 进浏览页 → 收纳箱
await page.reload()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('aside button')).find((x) => (x.textContent ?? '').includes('收纳箱'))
  b?.click()
})
await page.waitForTimeout(1800)
// 切到「列表」视图：只有列表视图才渲染 .list-row（图标/紧凑视图结构不同）
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('button')).find((x) => (x.textContent ?? '').trim() === '列表')
  b?.click()
})
await page.waitForTimeout(1200)

// 1) 右键收纳箱里的文件 → 菜单里有「还原到原位置」
const target = 'ZZTEST-乙.png'
const row = page.locator('.list-row', { hasText: target }).first()
await row.click({ button: 'right' })
await page.waitForTimeout(700)
const menuItems = await page.evaluate(() =>
  Array.from(document.querySelectorAll('[role="menu"] button, [role="menu"] [role="menuitem"]')).map((b) =>
    (b.textContent ?? '').trim(),
  ),
)
console.log('[1] 菜单:', JSON.stringify(menuItems))
check('右键菜单出现「还原到原位置」', menuItems.some((t) => t.includes('还原到原位置')), JSON.stringify(menuItems))

// 2) 点它 → 文件回到桌面
await page.getByRole('menuitem', { name: /还原到原位置/ }).click()
await page.waitForTimeout(2500)
const backOnDesk = existsSync(join(desktop, target))
const stillInInbox = inboxFiles().some((p) => p.endsWith(target))
console.log('[2] 回到桌面:', backOnDesk, '| 仍在收纳箱:', stillInInbox)
check('文件回到了原位置（桌面）', backOnDesk)
check('收纳箱里不再有它', !stillInInbox, JSON.stringify(inboxFiles().map((p) => p.replace(paths.inbox, ''))))

// 3) 账本记录被标记为已还原
const ledger = await page.evaluate(() => window.api.organize.list())
const rec = ledger.find((m) => m.name === target)
console.log('[3] 账本记录:', JSON.stringify(rec ? { name: rec.name, undone: !!rec.undoneAt } : null))
check('账本里这条已标记为已还原', !!rec?.undoneAt, JSON.stringify(rec))

// 4) 其它两个不受影响
const remaining = inboxFiles()
check('其它三个仍在收纳箱里', remaining.length === 3, JSON.stringify(remaining.map((p) => p.replace(paths.inbox, ''))))

// 4b) 文件夹也要能右键还原，且子目录内容完整
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('aside button')).find((x) => (x.textContent ?? '').includes('收纳箱'))
  b?.click()
})
await page.waitForTimeout(1500)
await page.locator('.list-row', { hasText: 'ZZTEST-丁文件夹' }).first().click({ button: 'right' })
await page.waitForTimeout(700)
const dirMenu = await page.evaluate(() =>
  Array.from(document.querySelectorAll('[role="menu"] button, [role="menu"] [role="menuitem"]')).map((b) =>
    (b.textContent ?? '').trim(),
  ),
)
console.log('[4b] 文件夹菜单:', JSON.stringify(dirMenu))
check(
  '文件夹右键也有「还原到原位置」',
  dirMenu.some((t) => t.includes('还原到原位置')),
  JSON.stringify(dirMenu),
)
await page.getByRole('menuitem', { name: /还原到原位置/ }).first().click()
await page.waitForTimeout(2500)
check('文件夹回到了桌面', existsSync(join(desktop, 'ZZTEST-丁文件夹')))
check('文件夹里的文件还在', existsSync(join(desktop, 'ZZTEST-丁文件夹', 'inner.txt')))
check('文件夹的子目录深层文件也在', existsSync(join(desktop, 'ZZTEST-丁文件夹', '子目录', 'deep.txt')))
check('收纳箱里不再有这个文件夹', !existsSync(join(paths.inbox, 'ZZTEST-丁文件夹')))

// 5) 普通文件（桌面上的）右键没有这一项
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('aside button')).find((x) =>
    (x.textContent ?? '').trim().startsWith('桌面'),
  )
  b?.click()
})
await page.waitForTimeout(1500)
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('button')).find((x) => (x.textContent ?? '').trim() === '列表')
  b?.click()
})
await page.waitForTimeout(1000)
await page.locator('.list-row', { hasText: 'ZZTEST-乙.png' }).first().click({ button: 'right' })
await page.waitForTimeout(700)
const deskMenu = await page.evaluate(() =>
  Array.from(document.querySelectorAll('[role="menu"] button, [role="menu"] [role="menuitem"]')).map((b) =>
    (b.textContent ?? '').trim(),
  ),
)
console.log('[5] 桌面文件的菜单:', JSON.stringify(deskMenu))
check('桌面上的普通文件没有「还原到原位置」', !deskMenu.some((t) => t.includes('还原到原位置')), JSON.stringify(deskMenu))
await page.keyboard.press('Escape')

// 6) 对非收纳箱路径调用接口，如实报错
const bogus = await page.evaluate((p) => window.api.organize.restoreByPath(p), join(desktop, 'ZZTEST-乙.png'))
console.log('[6] 对桌面文件调用:', JSON.stringify(bogus))
check('对不在收纳箱的文件调用会如实报错', bogus?.ok === false && !!bogus?.error, JSON.stringify(bogus))

await app.close()
clear()
rmSync(desktop, { recursive: true, force: true })
rmSync(paths.inbox, { recursive: true, force: true })
check('测试数据已清理', !existsSync(desktop))

finish()
