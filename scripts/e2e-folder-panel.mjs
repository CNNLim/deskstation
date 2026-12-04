/**
 * 右键建「文件夹小窗」+ 图标一致性 真实用户路径测试
 *
 * 1. 造一个含中英文名、多类型的测试文件夹
 * 2. 主界面进入该文件夹的父目录，右键这一行
 * 3. 菜单里应有「为此文件夹建立小窗」
 * 4. 点击后应出现一个新窗口，内容是那个文件夹
 * 5. 文件夹面板不该有搜索框（按用户要求简化）
 * 6. 该面板所有行都要有真实图标（不能有的有、有的没有）
 * 7. 重开后该面板自动恢复；取消钉住后关闭
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { dbPath, desktopPath } from './lib/paths.mjs'
import { waitUiReady } from './lib/wait.mjs'

// 启动前先把「已钉住」清空：否则上次运行残留的面板会让右键菜单变成「关闭」，
// 测试就会误判为功能失效（这属于测试前置状态问题，不是产品问题）。
try {
  const dbFile = dbPath()
  const db = new DatabaseSync(dbFile)
  db.prepare("INSERT INTO settings(key,value) VALUES('miniPinned','[]') ON CONFLICT(key) DO UPDATE SET value='[]'").run()
  db.close()
  console.log('[setup] 已清空 miniPinned')
} catch (e) {
  console.log('[setup] 清空 miniPinned 失败:', String(e).slice(0, 80))
}

const parent = desktopPath()
const folderName = 'ZZTEST-文件夹面板'
const folder = join(parent, folderName)
rmSync(folder, { recursive: true, force: true })
mkdirSync(folder, { recursive: true })
const names = ['甲-报告.txt', 'yi.pdf', '丙-数据.xlsx', 'ding.md', 'sub-子目录']
for (const n of names.slice(0, 4)) writeFileSync(join(folder, n), 'x')
mkdirSync(join(folder, 'sub-子目录'), { recursive: true })

const check = (name, ok, detail) => {
  console.log(`  ${ok ? '[ok]  ' : '[FAIL]'} ${name}${detail ? ' — ' + detail : ''}`)
  if (!ok) failures.push(name)
}
const failures = []

async function launch() {
  const app = await electron.launch({
    args: ['.'],
    cwd: process.cwd(),
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
  })
  const main = await app.firstWindow()
  await main.waitForLoadState('domcontentloaded')
  await waitUiReady(main)
  return { app, main }
}

let { app, main } = await launch()

// 再确认一次（应用内接口），保证渲染层读到的 pinned 也是空的
await main.evaluate(async () => {
  const p = await window.api.mini.pinned()
  for (const f of p) await window.api.mini.unpin(f)
})
await main.waitForTimeout(500)

console.log('=== 1. 主界面定位到桌面并右键目标文件夹 ===')
await main.locator('aside').getByRole('button', { name: /^桌面/ }).first().click()
await main.waitForTimeout(1200)

const row = main.locator('.list-row', { hasText: folderName }).first()
const rowCount = await row.count()
check('桌面列表里找到测试文件夹', rowCount > 0, `匹配 ${rowCount} 行`)

await row.click({ button: 'right' })
await main.waitForTimeout(600)
const menuText = await main.evaluate(() => document.querySelector('[role="menu"]')?.innerText ?? '')
console.log('  菜单项:', menuText.replace(/\n/g, ' | '))
check('右键出现菜单', menuText.length > 0)
check('菜单里有「为此文件夹建立小窗」', menuText.includes('为此文件夹建立小窗'))
await main.screenshot({ path: 'test-results/ctx-menu.png' })

console.log('\n=== 2. 点击建立小窗 ===')
await main.getByRole('menuitem', { name: '为此文件夹建立小窗' }).click()
await main.waitForTimeout(3000)

const pages = app.windows()
const folderPage = pages.find((p) => p.url().includes('mini.html') && p.url().includes('folder='))
check('出现文件夹小窗', !!folderPage, folderPage ? decodeURIComponent(folderPage.url().split('folder=')[1]) : '无')

if (folderPage) {
  await folderPage.waitForLoadState('domcontentloaded')
  await folderPage.waitForTimeout(2500)

  const info = await folderPage.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('.mini-list .mini-row'))
    return {
      title: document.querySelector('.mini-title-text')?.textContent ?? '',
      hasSearch: !!document.querySelector('.mini-search input'),
      searchBtn: document.querySelectorAll('.mini-iconbtn').length,
      rows: rows.map((r) => r.innerText.trim()),
      // 文件用系统真实图标 <img>；文件夹用 SVG 文件夹图形。两者都算「有图标」，
      // 真正不该出现的是「只剩一个字母方块」的兜底徽章。
      withVisualIcon: rows.filter((r) => r.querySelector('img, svg')).length,
      badgeOnly: rows.filter((r) => !r.querySelector('img, svg') && r.querySelector('span')).length,
      foot: document.querySelector('.mini-foot')?.innerText ?? '',
    }
  })
  console.log('  ' + JSON.stringify(info, null, 2).replace(/\n/g, ' '))
  check('面板标题是文件夹名', info.title.includes(folderName), info.title)
  check('文件夹面板没有搜索框', info.hasSearch === false)
  check('列出该文件夹内容', info.rows.length >= 5, `${info.rows.length} 项`)
  check(
    '每行都有图标（真实图标或文件夹图形）',
    info.withVisualIcon === info.rows.length,
    `${info.withVisualIcon}/${info.rows.length} 行有图标`,
  )
  await folderPage.screenshot({ path: 'test-results/folder-panel.png' })
}

console.log('\n=== 3. 已钉住 + 重启恢复 ===')
const pinned = await main.evaluate(() => window.api.mini.pinned())
check('写入已钉住列表', pinned.some((p) => p.toLowerCase().includes(folderName.toLowerCase())), JSON.stringify(pinned))

await app.close()
await new Promise((r) => setTimeout(r, 1500))
;({ app, main } = await launch())

const pages2 = app.windows()
const restoredPanel = pages2.find((p) => p.url().includes('mini.html') && p.url().includes('folder='))
check('重启后文件夹小窗自动恢复', !!restoredPanel)

console.log('\n=== 4. 取消钉住 → 窗口关闭 ===')
if (restoredPanel) {
  await restoredPanel.waitForTimeout(1200)
}
await main.locator('aside').getByRole('button', { name: /^桌面/ }).first().click()
await main.waitForTimeout(1000)
const row2 = main.locator('.list-row', { hasText: folderName }).first()
if ((await row2.count()) > 0) {
  await row2.click({ button: 'right' })
  await main.waitForTimeout(500)
  const menu2 = await main.evaluate(() => document.querySelector('[role="menu"]')?.innerText ?? '')
  check('已钉住时菜单显示「关闭」', menu2.includes('关闭这个文件夹的小窗'), menu2.replace(/\n/g, ' | '))
  await main.getByRole('menuitem', { name: '关闭这个文件夹的小窗' }).click()
  await main.waitForTimeout(1500)
} else {
  check('已钉住时菜单显示「关闭」', false, '没找到文件夹行')
}

const after = app.windows().filter((p) => p.url().includes('folder='))
check('取消后该面板已关闭', after.length === 0, `剩余 ${after.length} 个`)
const pinnedAfter = await main.evaluate(() => window.api.mini.pinned())
check('已钉住列表已清空', pinnedAfter.length === 0, JSON.stringify(pinnedAfter))

await app.close()
rmSync(folder, { recursive: true, force: true })

console.log('\n=== SUMMARY ===')
console.log(JSON.stringify({ failed: failures }, null, 2))
console.log(failures.length === 0 ? '全部通过' : '有失败项')
process.exit(failures.length === 0 ? 0 : 1)
