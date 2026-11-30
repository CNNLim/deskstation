/**
 * 收纳箱分栏 + 长按拖动排序 验证
 *  1. 收纳箱按类别分栏（文档 / 软件 / 游戏 / 图片 / 压缩包 / 其他）
 *  2. 长按栏标题后拖动可调整顺序（真实鼠标按下-移动-松开）
 *  3. 新顺序写进设置，重启后保持
 *  4. 短按（不拖动）仍然只是展开/收起
 */
import { _electron as electron } from 'playwright'
import { writeFileSync, mkdirSync, rmSync, existsSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { check, finish } from './lib/check.mjs'
import { inboxPath, dbPath } from './lib/paths.mjs'
import { waitUiReady } from './lib/wait.mjs'
import { DatabaseSync } from 'node:sqlite'

// 安全闸门：会往收纳箱写测试文件，必须有隔离目录
if (!process.env.DESKSTATION_DATA) {
  console.error('[拒绝运行] 必须设置 DESKSTATION_DATA（用 run-all-tests.mjs 运行）')
  process.exit(2)
}

const inbox = inboxPath()
mkdirSync(inbox, { recursive: true })

// 造各类文件（内容随意，只要扩展名能归类）
const made = []
const files = [
  ['ZZTEST-办公.pdf', 'office'],
  ['ZZTEST-办公.xlsx', 'office'],
  ['ZZTEST-办公.pptx', 'office'],
  ['ZZTEST-图.png', 'image'],
  ['ZZTEST-包.zip', 'archive'],
  ['ZZTEST-杂.txt', 'other'],
]
for (const [n] of files) {
  const p = join(inbox, n)
  writeFileSync(p, 'x')
  made.push(p)
}
// 软件 / 游戏：用 .lnk 名字区分（游戏靠名字关键字识别）
const notepad = join(process.env['WINDIR'] ?? 'C:\\Windows', 'System32', 'notepad.exe')
function lnk(name, target) {
  const p = join(inbox, name)
  const ps = `$w = New-Object -ComObject WScript.Shell; $s = $w.CreateShortcut('${p.replace(/'/g, "''")}'); $s.TargetPath = '${target.replace(/'/g, "''")}'; $s.Save()`
  for (let i = 0; i < 3; i++) {
    try {
      execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { stdio: 'ignore' })
      if (existsSync(p)) break
    } catch {
      /* retry */
    }
  }
  made.push(p)
  return existsSync(p)
}
const okSoft = lnk('ZZTEST-软件-记事本.lnk', notepad)
const okGame = lnk('ZZTEST-Steam-游戏.lnk', notepad)
console.log('[setup] 造文件:', made.length, '| 软件lnk:', okSoft, '| 游戏lnk:', okGame)

// 清掉上次跑留下的顺序设置。
// 注意：库可能是空的（没复制种子 / 首次运行），此时表还不存在，
// 不能因此挂掉 —— 让应用自己建库即可。
{
  try {
    const db = new DatabaseSync(dbPath())
    db.prepare("DELETE FROM settings WHERE key='inboxGroupOrder'").run()
    db.prepare("INSERT INTO settings(key,value) VALUES('inboxGroupOrder','')").run()
    db.close()
  } catch (e) {
    console.log('[setup] 顺序设置预置跳过（库还没建好）:', String(e).slice(0, 60))
  }
}

const launch = async () => {
  /**
 * 把鼠标挪到桌面中下部。
 * 这套用例里有拖动操作，如果上一套测试把光标留在了某个小窗上，
 * 拖动起点会被干扰（串跑时偶发失败，单独跑必过）。
 */
const parkMouse = () => {
  try {
    const ps = `
Add-Type @"
using System; using System.Runtime.InteropServices;
public class Pk { [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); }
"@
[Pk]::SetCursorPos(960, 800)
`
    execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { stdio: 'ignore' })
  } catch {
    /* 挪不动就算了 */
  }
}
parkMouse()

const app = await electron.launch({
    args: ['.'],
    cwd: process.cwd(),
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
  })
  const page = await app.firstWindow()
  page.on('console', (m) => { if (m.text().includes('[drag]')) console.log('  PAGE:', m.text()) })
  await page.waitForLoadState('domcontentloaded')
  await waitUiReady(page)
  return { app, page }
}

let { app, page } = await launch()

// 进入收纳箱
await page.locator('aside button', { hasText: '收纳箱' }).first().click()
await page.waitForTimeout(1500)

const readHeaders = () =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-cat]')).map((el) => ({
      cat: el.dataset.cat,
      label: (el.textContent ?? '').trim(),
      y: Math.round(el.getBoundingClientRect().top),
    })),
  )

let headers = await readHeaders()
console.log('[step] 分栏:', JSON.stringify(headers.map((h) => h.cat)))
check('收纳箱出现多个分栏（>=4）', headers.length >= 4, `${headers.length} 栏`)
check('存在「文档」栏', headers.some((h) => h.cat === 'office'))
check('存在「软件」栏', headers.some((h) => h.cat === 'app'))
check('存在「游戏」栏', headers.some((h) => h.cat === 'game'))
check('「软件」和「游戏」是各自独立的一栏', headers.filter((h) => ['app', 'game'].includes(h.cat)).length === 2)

// 长按「文档」拖动到最下面一栏的位置
const officeBox = await page.locator('[data-cat="office"]').boundingBox()
const lastCat = headers[headers.length - 1].cat
const lastBox = await page.locator(`[data-cat="${lastCat}"]`).boundingBox()
console.log('[step] office box', JSON.stringify(officeBox), '| last box', JSON.stringify(lastBox))
check('能取到栏标题的位置', !!officeBox && !!lastBox)

const cx = officeBox.x + officeBox.width / 2
const cy = officeBox.y + officeBox.height / 2
await page.mouse.move(cx, cy)
await page.mouse.down()
await page.waitForTimeout(600) // 长按超过 320ms 进入拖动

// 确认真的进入了拖动状态（透明度变 0.5 且光标为 grabbing）
const dragState = await page.evaluate(() => {
  const el = document.querySelector('[data-cat="office"]')
  if (!el) return null
  const cs = getComputedStyle(el)
  return { opacity: cs.opacity, cursor: cs.cursor }
})
console.log('[step] 拖动中样式', JSON.stringify(dragState))
check('长按已进入拖动状态', dragState !== null && Number(dragState.opacity) < 0.9, JSON.stringify(dragState))

const ty = lastBox.y + lastBox.height / 2
await page.mouse.move(cx, ty, { steps: 15 })
await page.waitForTimeout(250)
const overState = await page.evaluate((c) => {
  const el = document.querySelector(`[data-cat="${c}"]`)
  return el ? getComputedStyle(el).background.slice(0, 40) : null
}, lastCat)
console.log('[step] 目标栏背景', overState)
await page.mouse.up()
await page.waitForTimeout(1200)

const after = await readHeaders()
console.log('[step] 拖动后顺序:', JSON.stringify(after.map((h) => h.cat)))
const officeIdx = after.findIndex((h) => h.cat === 'office')
check('拖动后「文档」不再排在第一位', officeIdx > 0, `位置 ${officeIdx}`)
check('拖动后总栏数不变', after.length === headers.length, `${after.length} vs ${headers.length}`)

// 顺序已持久化
const saved = await page.evaluate(() => window.api.settings.get().then((s) => s.inboxGroupOrder))
console.log('[step] 已保存顺序:', saved)
check('顺序已写入设置', typeof saved === 'string' && saved.includes('office'))

// 短按仍然只是展开/收起（不产生拖动）
const beforeCollapse = await page.evaluate(
  () => document.querySelectorAll('[data-cat]').length,
)
const firstHeader = await readHeaders()
if (firstHeader.length > 0) {
  await page.mouse.click(200, firstHeader[0].y + 12)
  await page.waitForTimeout(600)
  const afterCollapse = await page.evaluate(() => document.querySelectorAll('[data-cat]').length)
  check('短按不会改变分栏数量', afterCollapse === beforeCollapse, `${afterCollapse} vs ${beforeCollapse}`)
}

// 重启后顺序保持
await app.close()
;({ app, page } = await launch())
await page.locator('aside button', { hasText: '收纳箱' }).first().click()
await page.waitForTimeout(1500)
const afterRestart = await readHeaders()
console.log('[step] 重启后顺序:', JSON.stringify(afterRestart.map((h) => h.cat)))
check(
  '重启后「文档」仍在拖动后的位置',
  afterRestart.findIndex((h) => h.cat === 'office') === officeIdx,
  `${afterRestart.findIndex((h) => h.cat === 'office')} vs ${officeIdx}`,
)

await page.screenshot({ path: 'test-results/inbox-group-order.png' })
await app.close()

// 清理
for (const p of made) {
  try {
    rmSync(p, { force: true })
  } catch {
    /* ignore */
  }
}
{
  const db = new DatabaseSync(dbPath())
  db.prepare("DELETE FROM settings WHERE key='inboxGroupOrder'").run()
  db.close()
}
check('测试文件已清理', made.every((p) => !existsSync(p)))

finish()
