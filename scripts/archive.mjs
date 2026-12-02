/**
 * 源码存档 + 安装包最新化（用户要求：「安装包需要实时更新，记得留好我们软件开发的备份，很重要，要存档！」）
 *
 * 做三件事：
 *   1 git bundle --all → 备份目录，文件名带版本号与时间戳
 *      （git bundle 是**完整仓库快照**：提交历史、所有分支、所有 tag 都在一个文件里，
 *        以后任何时候都能 git clone 回来，比单纯复制源码目录可靠得多）
 *   2 只保留最近 KEEP 个 bundle，避免无限膨胀
 *   3 把 release 里最新的安装包复制到桌面，**固定**文件名「桌面工作站-安装包.exe」
 *      → 用户始终能拿到最新版，而且桌面上永远只有一个、位置不变、不闪
 *
 * 只写这两个位置，绝不碰用户的其他文件：
 *   %USERPROFILE%\DeskStation-backups\        （存档）
 *   桌面\桌面工作站-安装包.exe                 （最新安装包）
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync } from 'node:fs'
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

// ── 3) 桌面上的安装包（**固定文件名，原地覆盖**）──
//
// 演变史：
//   0.1.83 之前叫「桌面工作站-安装包-最新.exe」—— 看不出是哪个版本；
//   0.1.83 ~ 0.1.85 改成「桌面工作站-安装包-<版本>.exe」—— 一眼知道版本，
//     但每发一版桌面上就**换一个文件**（旧的删、新的建），图标位置乱跳、
//     有时还残留两个，用户反馈「安装包不能时刻刷新，得连贯平滑」。
//   现在：固定叫「桌面工作站-安装包.exe」，**内容原地覆盖**，
//     版本信息在文件属性 → 详细信息里（electron-builder 已写入 ProductVersion）。
//   同时：内容没变就不动文件（不刷新时间戳，桌面不闪），
//        写入走「先写 .tmp 再 rename」，避免出现半截文件。
const releaseDir = join(ROOT, 'release')
const desktop = join(homedir(), 'Desktop')
const targetName = '桌面工作站-安装包.exe'
const target = join(desktop, targetName)
try {
  const exes = existsSync(releaseDir)
    ? readdirSync(releaseDir)
        .filter((n) => /^DeskStation-Setup-[\d.]+\.exe$/.test(n))
        .map((n) => ({ n, t: statSync(join(releaseDir, n)).mtimeMs, s: statSync(join(releaseDir, n)).size }))
        .sort((a, b) => b.t - a.t)
    : []
  if (exes.length > 0 && existsSync(desktop)) {
    const src = join(releaseDir, exes[0].n)
    let needCopy = true
    try {
      const cur = statSync(target)
      // 大小一致且不比源文件旧 → 已经是这一版，不碰它
      needCopy = !(cur.size === exes[0].s && cur.mtimeMs >= exes[0].t)
    } catch {
      needCopy = true // 桌面上还没有
    }
    if (needCopy) {
      const tmp = `${target}.tmp`
      copyFileSync(src, tmp)
      renameSync(tmp, target) // 同盘 rename 是原子的：要么旧文件、要么新文件
      const mb = (statSync(target).size / 1024 / 1024).toFixed(0)
      console.log(`[安装包] ✓ 桌面「${targetName}」（${mb} MB，来自 ${exes[0].n}）`)
    } else {
      console.log(`[安装包] = 桌面「${targetName}」已是这一版，跳过刷新`)
    }

    /*
     * 清掉历史命名（带版本号 / 带「最新」），它们和固定名不是同一个文件，
     * 留着就是桌面上两个安装包。只匹配我们自己的命名格式，用户自建的 exe 不碰。
     */
    const ownPatterns = [
      /^桌面工作站-安装包-\d+\.\d+\.\d+\.exe$/i,
      /^桌面工作站-安装包-最新\.exe$/i,
      /^桌面工作站-安装包\.exe\.tmp$/i,
    ]
    for (const n of readdirSync(desktop)) {
      if (!ownPatterns.some((p) => p.test(n))) continue
      try {
        unlinkSync(join(desktop, n))
        console.log(`[安装包] 清理旧命名「${n}」`)
      } catch {
        /* 被占用就下次再说，不影响本次 */
      }
    }
  } else {
    console.log('[安装包] 跳过：release 里还没有安装包')
  }
} catch (e) {
  console.error('[安装包] 更新失败：', String(e).split('\n')[0])
}

process.exit(bundleOk ? 0 : 1)
