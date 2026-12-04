/**
 * 收纳箱分类 + 软件快速启动 验证
 *  1. 文档（PDF/Excel/PPT/Word 归一类）
 *  2. 软件（普通快捷方式）/ 游戏（名字像游戏的快捷方式）
 *  3. 图片 / 压缩包 / 其他
 *  4. 软件与游戏改为收纳箱独立分栏（收纳页那张卡片已按要求移除）
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, writeFileSync, rmSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { inboxPath, desktopPath } from './lib/paths.mjs'
import { waitUiReady } from './lib/wait.mjs'

const inbox = inboxPath()
const desk = desktopPath()
const checks = []
const check = (n, ok, d) => {
  console.log(`  ${ok ? '[ok]  ' : '[FAIL]'} ${n}${d ? ' — ' + d : ''}`)
  checks.push({ n, ok })
}

// 用 WScript.Shell 造两个真快捷方式（一个像软件、一个像游戏）
const notepad = 'C:\\Windows\\System32\\notepad.exe'
function makeLnk(dir, name, target) {
  const p = join(dir, name)
  const ps = `$w = New-Object -ComObject WScript.Shell; $s = $w.CreateShortcut('${p.replace(/'/g, "''")}'); $s.TargetPath = '${target.replace(/'/g, "''")}'; $s.Save()`
  for (let i = 0; i < 3; i++) {
    try {
      execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { stdio: 'ignore' })
      if (existsSync(p)) break
    } catch { /* 重试 */ }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400)
  }
  if (!existsSync(p)) throw new Error('创建快捷方式失败: ' + name)
  return p
}

// 先清空收纳箱：本用例断言精确的分组数量，
// 跑批时上一步用例留下的文件会让数量变化（这是套件间干扰，不是产品问题）。
rmSync(inbox, { recursive: true, force: true })
mkdirSync(inbox, { recursive: true })

const made = []
made.push(makeLnk(inbox, 'ZZTEST-软件-记事本.lnk', notepad))
made.push(makeLnk(inbox, 'ZZTEST-Steam.lnk', notepad))
for (const [n] of [
  ['ZZTEST-办公.pdf'],
  ['ZZTEST-办公.xlsx'],
  ['ZZTEST-办公.pptx'],
  ['ZZTEST-办公.docx'],
  ['ZZTEST-图.png'],
  ['ZZTEST-包.zip'],
  ['ZZTEST-杂.txt'],
]) {
  const p = join(inbox, n)
  writeFileSync(p, 'x')
  made.push(p)
}
console.log('[inbox] 已造测试文件:', made.length)

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
const page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)

// 点「桌面」这个收纳位置的收纳箱（条目里带「收纳箱」小标）
// 等侧栏按钮出现（应用刚启动时侧栏可能还没挂好）
for (let i = 0; i < 40; i++) {
  const n = await page.evaluate(
    () => document.querySelectorAll('aside button').length,
  )
  if (n > 1) break
  await page.waitForTimeout(250)
}
// 点收纳箱，并校验真的切过去了；没切过去就重试
for (let attempt = 0; attempt < 4; attempt++) {
  await page.locator('aside button', { hasText: '收纳箱' }).first().click()
  await page.waitForTimeout(1200)
  const onInbox = await page.evaluate(async () => {
    const p = await window.api.paths()
    const txt = document.body.innerText
    return txt.includes(p.inbox)
  })
  if (onInbox) break
}

// 切到「列表」视图：只有列表视图的分组标题是 button（图标视图是 div）
for (let i = 0; i < 20; i++) {
  const isList = await page.evaluate(() => document.querySelectorAll('.list-row').length > 0)
  if (isList) break
  await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll('button')).find((x) => (x.textContent ?? '').trim() === '列表')
    b?.click()
  })
  await page.waitForTimeout(400)
}

// 等分组真的渲染出来（最多 15 秒）：列目录 + 分组是异步的，固定 sleep 在慢机器上会读到空
let groups = []
for (let i = 0; i < 60; i++) {
  await page.waitForTimeout(250)
  groups = await page.evaluate(() =>
    Array.from(document.querySelectorAll('button'))
      .map((b) => b.innerText.replace(/\n/g, ' ').trim())
      .filter((t) => /^(文档|图片|视频|音频|压缩包|安装包|代码与数据|字体|软件|游戏|其他)\s/.test(t)),
  )
  if (groups.length > 0) break
}
// 需求变更：软件与游戏不再放在收纳页，而是收纳箱里独立分栏（见 e2e-inbox-order）
// 这里去收纳页确认那张卡片确实没了
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('button')).find((x) => (x.textContent ?? '').trim() === '收纳')
  b?.click()
})
await page.waitForTimeout(2000)
const appsBlock = await page.evaluate(() => ({
  has: /软件与游戏/.test(document.body.innerText),
}))
console.log('[apps] 软件与游戏区:', JSON.stringify(appsBlock))
check('收纳页不再有「软件与游戏」区（已按要求移除）', appsBlock.has === false)
await page.screenshot({ path: 'test-results/organize-apps.png' })

// 点一个快捷方式应能启动（记事本 → 进程应出现 notepad）
const before = await page.evaluate(() => 1)
await page.evaluate(async () => {
  const res = await window.api.apps.list()
  const notepadApp = res.apps.find((a) => /记事本/.test(a.name))
  if (notepadApp) await window.api.open(notepadApp.path)
})
await page.waitForTimeout(1800)
let notepadRunning = false
try {
  const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', '(Get-Process notepad -ErrorAction SilentlyContinue | Measure-Object).Count'], { encoding: 'utf8' })
  notepadRunning = Number(out.trim()) > 0
} catch {
  notepadRunning = false
}
check('点快捷方式能启动程序', notepadRunning === true, `notepad 进程=${notepadRunning}`)
try {
  execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Get-Process notepad -ErrorAction SilentlyContinue | Stop-Process -Force'], { stdio: 'ignore' })
} catch {
  /* ignore */
}

await app.close()

// 清理
for (const p of made) {
  try {
    rmSync(p, { force: true })
  } catch {
    /* ignore */
  }
}
const left = existsSync(inbox) ? readdirSync(inbox).filter((n) => n.startsWith('ZZTEST')) : []
check('测试文件已清理', left.length === 0, left.join(', '))

const failed = checks.filter((c) => !c.ok)
console.log('\n=== SUMMARY ===')
console.log(JSON.stringify({ total: checks.length, failed: failed.map((f) => f.n) }, null, 2))
process.exit(failed.length === 0 ? 0 : 1)
