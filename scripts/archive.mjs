/**
 * 源码存档 + 安装包最新化（用户要求：「安装包需要实时更新，记得留好我们软件开发的备份，很重要，要存档！」）
 *
 * 做三件事：
 *   1 git bundle --all → 备份目录，文件名带版本号与时间戳
 *      （git bundle 是**完整仓库快照**：提交历史、所有分支、所有 tag 都在一个文件里，
 *        以后任何时候都能 git clone 回来，比单纯复制源码目录可靠得多）
 *   2 只保留最近 KEEP 个 bundle，避免无限膨胀
 *   3 把 release 里最新的安装包复制到桌面，固定文件名「桌面工作站-安装包-最新.exe」
 *      → 用户始终能拿到最新版，不用翻目录
 *
 * 只写这两个位置，绝不碰用户的其他文件：
 *   %USERPROFILE%\DeskStation-backups\        （存档）
 *   桌面\桌面工作站-安装包-最新.exe            （最新安装包）
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

const ROOT = process.cwd()
const BACKUP_DIR = join(homedir(), 'DeskStation-backups')
const KEEP = 10

const stamp = (() => {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
})()

const version = (() => {
  try {
    return JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version ?? '0.0.0'
  } catch {
    return '0.0.0'
  }
})()

/**
 * 找 git 可执行文件。
 *
 * 为什么不能直接 spawn('git')：本机 git 装在
 * C:\Program Files\Git\cmd\git.exe，而不一定在 PATH 里 ——
 * 直接 spawn 会 ENOENT，存档就静默失败了（备份静默失败比没有备份更危险）。
 */
const GIT = (() => {
  const candidates = [
    'git',
    'C:\\Program Files\\Git\\cmd\\git.exe',
    'C:\\Program Files (x86)\\Git\\cmd\\git.exe',
    join(homedir(), 'AppData', 'Local', 'Programs', 'Git', 'cmd', 'git.exe'),
  ]
  for (const c of candidates) {
    try {
      execFileSync(c, ['--version'], { stdio: 'ignore', timeout: 8000 })
      return c
    } catch {
      /* 试下一个 */
    }
  }
  return null
})()

const git = (...args) => {
  if (!GIT) throw new Error('找不到 git 可执行文件')
  return execFileSync(GIT, args, { cwd: ROOT, encoding: 'utf8' })
}

// ── 1) 源码存档 ──
mkdirSync(BACKUP_DIR, { recursive: true })
const bundle = join(BACKUP_DIR, `source-${version}-${stamp}.bundle`)
let bundleOk = false
try {
  git('bundle', 'create', bundle, '--all')
  // 立刻自检：坏包等于没有备份，必须当场发现
  git('bundle', 'verify', bundle)
  bundleOk = true
  console.log(`[存档] ✓ ${bundle}`)
  console.log(`[存档]   大小 ${(statSync(bundle).size / 1024 / 1024).toFixed(1)} MB（含全部提交历史与 tag）`)
} catch (e) {
  console.error('[存档] ✗ 创建失败：', String(e).split('\n')[0])
}

// ── 2) 只保留最近 KEEP 个 ──
try {
  const all = readdirSync(BACKUP_DIR)
    .filter((n) => n.startsWith('source-') && n.endsWith('.bundle'))
    .map((n) => ({ n, t: statSync(join(BACKUP_DIR, n)).mtimeMs }))
    .sort((a, b) => b.t - a.t)
  for (const old of all.slice(KEEP)) {
    unlinkSync(join(BACKUP_DIR, old.n))
    console.log(`[存档] 清理旧档 ${old.n}`)
  }
  console.log(`[存档] 现有 ${Math.min(all.length, KEEP)} 个存档（上限 ${KEEP}）`)
} catch {
  /* 清理失败不影响存档本身 */
}

// ── 3) 桌面上的「最新安装包」 ──
const releaseDir = join(ROOT, 'release')
const desktop = join(homedir(), 'Desktop')
const latest = join(desktop, '桌面工作站-安装包-最新.exe')
try {
  const exes = existsSync(releaseDir)
    ? readdirSync(releaseDir)
        .filter((n) => /^DeskStation-Setup-[\d.]+\.exe$/.test(n))
        .map((n) => ({ n, t: statSync(join(releaseDir, n)).mtimeMs }))
        .sort((a, b) => b.t - a.t)
    : []
  if (exes.length > 0 && existsSync(desktop)) {
    copyFileSync(join(releaseDir, exes[0].n), latest)
    const mb = (statSync(latest).size / 1024 / 1024).toFixed(0)
    console.log(`[安装包] ✓ 已更新桌面「桌面工作站-安装包-最新.exe」（${mb} MB，来自 ${exes[0].n}）`)
  } else {
    console.log('[安装包] 跳过：release 里还没有安装包')
  }
} catch (e) {
  console.error('[安装包] 更新失败：', String(e).split('\n')[0])
}

process.exit(bundleOk ? 0 : 1)
