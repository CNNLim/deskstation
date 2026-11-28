/**
 * 整理规则 + 任意文件夹整理 + 卸载复原 验证
 *
 * 对应本人要求：
 *  1. 新装的电脑桌面「什么都不能整理」→ 现在默认全部可整理（文件夹/快捷方式/程序都算）
 *  2. 可以规定哪些整理、哪些不整理（名字关键词 / 扩展名 / 类别开关）
 *  3. 盘里的文件夹也能自动整理并支持复原
 *  4. 卸载时原本的东西全部复原，收纳箱里新增的东西全部保留
 *
 * 安全：必须有隔离数据目录；只操作自己造的测试目录。
 */
import { _electron as electron } from 'playwright'
import { writeFileSync, mkdirSync, rmSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { check, finish } from './lib/check.mjs'
import { inboxPath, dbPath } from './lib/paths.mjs'
import { waitUiReady } from './lib/wait.mjs'
import { DatabaseSync } from 'node:sqlite'

if (!process.env.DESKSTATION_DATA) {
  console.error('[拒绝运行] 必须设置 DESKSTATION_DATA（用 run-all-tests.mjs 运行）')
  process.exit(2)
}

const desktop = join(process.env.USERPROFILE, 'Desktop')
const inbox = inboxPath()
const work = join(process.env.TEMP ?? 'C:\\Temp', 'ZZTEST-FOLDER-整理')
mkdirSync(inbox, { recursive: true })
rmSync(work, { recursive: true, force: true })
mkdirSync(work, { recursive: true })

// 桌面造东西：文件夹 + 快捷方式 + 程序式文件 + 普通文件
const deskItems = {
  dir: join(desktop, 'ZZTEST-整理-文件夹'),
  lnk: join(desktop, 'ZZTEST-整理-Steam.lnk'),
  pdf: join(desktop, 'ZZTEST-整理-报告.pdf'),
}
mkdirSync(deskItems.dir, { recursive: true })
writeFileSync(join(deskItems.dir, 'inner.txt'), 'x')
writeFileSync(deskItems.pdf, 'x')
// 快捷方式用 PowerShell 造（失败就跳过该项）
function mkLnk(p) {
  const ps = `$w = New-Object -ComObject WScript.Shell; $s = $w.CreateShortcut('${p.replace(/'/g, "''")}'); $s.TargetPath = 'C:\\Windows\\System32\\notepad.exe'; $s.Save()`
  for (let i = 0; i < 3; i++) {
    try {
      execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { stdio: 'ignore' })
      if (existsSync(p)) return true
    } catch {
      /* retry */
    }
  }
  return false
}
const hasLnk = mkLnk(deskItems.lnk)

// 工作目录造文件，用于「整理文件夹」
const workFiles = ['ZZTEST-A.pdf', 'ZZTEST-B.xlsx', 'ZZTEST-C.png', 'ZZTEST-D.zip']
for (const n of workFiles) writeFileSync(join(work, n), 'x')

function clean() {
  rmSync(deskItems.dir, { recursive: true, force: true })
  for (const p of [deskItems.lnk, deskItems.pdf]) rmSync(p, { force: true })
  rmSync(work, { recursive: true, force: true })
  if (existsSync(inbox)) {
    for (const n of readdirSync(inbox).filter((x) => x.startsWith('ZZTEST'))) {
      rmSync(join(inbox, n), { recursive: true, force: true })
    }
  }
}
clean()
// 重新造（clean 会删掉）
mkdirSync(deskItems.dir, { recursive: true })
writeFileSync(join(deskItems.dir, 'inner.txt'), 'x')
writeFileSync(deskItems.pdf, 'x')
if (hasLnk) mkLnk(deskItems.lnk)
mkdirSync(work, { recursive: true })
for (const n of workFiles) writeFileSync(join(work, n), 'x')

// 规则先恢复默认（全都整理）
{
  const db = new DatabaseSync(dbPath())
  db.prepare("DELETE FROM settings WHERE key='organizeRules'").run()
  db.prepare("DELETE FROM moves WHERE name LIKE 'ZZTEST-整理%' OR name LIKE 'ZZTEST-A%'").run()
  db.close()
}

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
const page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)

// ── 1. 桌面候选：默认什么都可整理 ───────────────────────────
const cands = await page.evaluate(() => window.api.organize.candidates())
const byName = (n) => cands.find((c) => c.name.includes(n))
const dirCand = byName('ZZTEST-整理-文件夹')
const pdfCand = byName('ZZTEST-整理-报告')
const lnkCand = byName('ZZTEST-整理-Steam')
console.log('[1] 文件夹:', JSON.stringify(dirCand))
console.log('[1] pdf:', JSON.stringify(pdfCand))
if (hasLnk) console.log('[1] lnk:', JSON.stringify(lnkCand))

check('桌面文件夹默认可整理（旧版一律跳过）', dirCand?.decision === 'move', dirCand?.reason)
check('桌面普通文件默认可整理', pdfCand?.decision === 'move', pdfCand?.reason)
if (hasLnk) check('桌面快捷方式默认可整理（旧版一律跳过）', lnkCand?.decision === 'move', lnkCand?.reason)

// ── 2. 规则：按名字排除 ───────────────────────────────────
const defaultRules = await page.evaluate(() => window.api.organize.getRules())
check('默认规则：文件夹/快捷方式/程序 全部为整理', 
  defaultRules.organizeFolders === true && defaultRules.organizeShortcuts === true && defaultRules.organizePrograms === true,
  JSON.stringify(defaultRules))

await page.evaluate(() => window.api.organize.setRules({
  organizeFolders: true,
  organizeShortcuts: true,
  organizePrograms: true,
  excludeNames: ['ZZTEST-整理-报告'],
  excludeExts: [],
  maxSizeMB: 0,
}))
const cands2 = await page.evaluate(() => window.api.organize.candidates())
const pdf2 = cands2.find((c) => c.name.includes('ZZTEST-整理-报告'))
const dir2 = cands2.find((c) => c.name.includes('ZZTEST-整理-文件夹'))
check('按名字排除后该文件变为跳过', pdf2?.decision === 'skip', pdf2?.reason)
check('排除规则不影响其它项', dir2?.decision === 'move')

// 复原默认规则
await page.evaluate(() => window.api.organize.setRules({
  organizeFolders: true,
  organizeShortcuts: true,
  organizePrograms: true,
  excludeNames: [],
  excludeExts: [],
  maxSizeMB: 0,
}))

// ── 3. 整理任意文件夹（在目录内建类别子文件夹）────────────────
const folderRes = await page.evaluate((dir) => window.api.organize.folderApply(dir), work)
console.log('[3] 整理文件夹结果:', JSON.stringify(folderRes))
check('文件夹整理成功搬走 4 个', folderRes.moved === 4, `moved=${folderRes.moved}`)
const afterInplace = readdirSync(work)
console.log('[3] 整理后目录内容:', JSON.stringify(afterInplace))
check('按类别建立了子文件夹', afterInplace.some((n) => ['办公文档', '图片', '压缩包'].includes(n)), JSON.stringify(afterInplace))
const inOffice = existsSync(join(work, '办公文档'))
check('办公文档子文件夹里有 pdf/xlsx', inOffice && readdirSync(join(work, '办公文档')).length === 2, inOffice ? JSON.stringify(readdirSync(join(work, '办公文档'))) : '不存在')

// 复原这个文件夹
const restoreFolder = await page.evaluate(() => window.api.organize.undoAll())
console.log('[3] 还原结果:', JSON.stringify(restoreFolder))
const afterUndo = readdirSync(work).filter((n) => n.startsWith('ZZTEST-'))
check('文件夹整理可以一键还原（4 个文件回到原处）', afterUndo.length === 4, JSON.stringify(afterUndo))

// ── 4. 桌面整理 + 卸载复原 ─────────────────────────────────
// 只整理本测试自己造的那几个文件/文件夹。
// 绝不能调用 apply(undefined) —— 那等于「整理整张真实桌面」，
// 在默认规则下会把你桌面上的所有东西搬进收纳箱。
const deskApply = await page.evaluate(
  (paths) => window.api.organize.apply(paths),
  [deskItems.dir, deskItems.pdf, deskItems.lnk],
)
console.log('[4] 桌面整理结果:', JSON.stringify(deskApply))
check('桌面整理搬走了测试项', deskApply.moved >= 2, `moved=${deskApply.moved}`)
check('文件夹已被搬进收纳箱', !existsSync(deskItems.dir))
check('收纳箱里能看到搬走的文件夹', existsSync(join(inbox, 'ZZTEST-整理-文件夹')))

// 收纳箱里再放一个「后来新增的东西」，卸载后必须保留
const newbie = join(inbox, 'ZZTEST-后来新增-必须保留.txt')
writeFileSync(newbie, 'keep me')

await app.close()

// 以 --restore-all 运行（模拟卸载前的复原步骤）
const restoreApp = await electron.launch({
  args: ['.', '--restore-all'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
await restoreApp.firstWindow().catch(() => null)
await restoreApp.close().catch(() => null)
// 复原是异步搬文件，给它时间
await new Promise((r) => setTimeout(r, 2500))

console.log('[4] 复原后桌面是否存在文件夹:', existsSync(deskItems.dir))
console.log('[4] 复原后桌面是否存在 pdf:', existsSync(deskItems.pdf))
check('卸载复原：文件夹回到桌面', existsSync(deskItems.dir) === true)
check('卸载复原：普通文件回到桌面', existsSync(deskItems.pdf) === true)
if (hasLnk) check('卸载复原：快捷方式回到桌面', existsSync(deskItems.lnk) === true)
check('卸载复原：后来新增的东西被保留在收纳箱', existsSync(newbie) === true)
check('卸载复原：没有留下空的收录项', !existsSync(join(inbox, 'ZZTEST-整理-文件夹')))

// 账本应全部标记为已还原
{
  const db = new DatabaseSync(dbPath())
  const pending = db.prepare("SELECT COUNT(*) n FROM moves WHERE undone_at IS NULL").get().n
  db.close()
  check('卸载复原：账本里没有未还原记录', pending === 0, `未还原 ${pending}`)
}

const logPath = join(process.env.DESKSTATION_DATA, 'logs', 'uninstall-restore.log')
check('卸载复原：写了复原日志', existsSync(logPath) === true, logPath)

clean()
check('测试文件已清理', !existsSync(work) && !existsSync(deskItems.dir))

finish()
