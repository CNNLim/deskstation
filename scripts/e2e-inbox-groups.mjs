/**
 * 收纳箱分类 + 软件快速启动 验证
 *  1. 办公文档（PDF/Excel/PPT/Word 归一类）
 *  2. 软件（普通快捷方式）/ 游戏（名字像游戏的快捷方式）
 *  3. 图片 / 压缩包 / 其他
 *  4. 收纳页顶部「软件与游戏」区能看到快捷方式，点一下能启动
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, writeFileSync, rmSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { inboxPath } from './lib/paths.mjs'
import { waitUiReady } from './lib/wait.mjs'

const inbox = inboxPath()
const desk = join(process.env.USERPROFILE, 'Desktop')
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

// 隔离数据目录下收纳箱可能还不存在，先建出来再往里面写快捷方式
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

await page.locator('aside').getByRole('button', { name: /^收纳箱/ }).first().click()
await page.waitForTimeout(2200)

const groups = await page.evaluate(() =>
  Array.from(document.querySelectorAll('button'))
    .map((b) => b.innerText.replace(/\n/g, ' ').trim())
    .filter((t) => /^(办公文档|软件|游戏|图片|压缩包|其他)\s/.test(t)),
)
console.log('[inbox] 分组:', JSON.stringify(groups))
check('出现「办公文档」组', groups.some((g) => g.startsWith('办公文档')))
check('办公文档组含 4 个', groups.some((g) => /^办公文档\s*4/.test(g)), groups.find((g) => g.startsWith('办公文档')) ?? '')
check('出现「软件」组', groups.some((g) => g.startsWith('软件')))
check('出现「游戏」组', groups.some((g) => g.startsWith('游戏')), groups.find((g) => g.startsWith('游戏')) ?? '')
check('出现「图片」组', groups.some((g) => g.startsWith('图片')))
check('出现「压缩包」组', groups.some((g) => g.startsWith('压缩包')))
await page.screenshot({ path: 'test-results/inbox-office-game.png' })

// 收纳页的「软件与游戏」区
await page.getByRole('button', { name: '收纳', exact: true }).click()
await page.waitForTimeout(2500)
const appsBlock = await page.evaluate(() => {
  const t = document.body.innerText
  const has = t.includes('软件与游戏')
  // title 是「文件名\n路径」，所以取第一行再判断
  const names = Array.from(document.querySelectorAll('button[title]'))
    .map((b) => (b.title || '').split('\n')[0])
    .filter((x) => /\.lnk$/i.test(x))
  return { has, tiles: names.length, names }
})
console.log('[apps] 软件与游戏区:', JSON.stringify(appsBlock))
check('收纳页有「软件与游戏」区', appsBlock.has === true)
check('区里列出快捷方式', appsBlock.tiles > 0, `${appsBlock.tiles} 个`)
check('能看到 Steam（游戏）', appsBlock.names.some((n) => /Steam/i.test(n)), appsBlock.names.join(', '))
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
