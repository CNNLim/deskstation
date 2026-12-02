import { setShellIconVisible, clsidFromPath } from './shell-icons'
import { readdir, lstat, rename, copyFile, unlink, mkdir, open, stat, cp, rm } from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { join, extname, basename, dirname } from 'node:path'
import os from 'node:os'
import * as path from 'node:path'
import { createHash } from 'node:crypto'
import type { Db } from './db'
import { insertMove, listMoves, markUndone, markMoveUndone, isHiddenPath } from './db'
import { detectHidden } from './hidden'
import { decideOrganize, docCategory, CATEGORY_LABEL } from '../shared/types'
import type { OrganizeCandidate, OrganizeRules } from '../shared/types'

const HASH_LIMIT = 64 * 1024 * 1024 // 超过 64MB 不算哈希，避免拖慢

/** 本程序自己的文件名片段：无论规则怎么配都不收纳，否则用户会把自己装的东西收进箱里 */
const SELF_HINTS = ['桌面工作站', 'deskstation']

async function sha256Of(path: string, size: number): Promise<string> {
  if (size > HASH_LIMIT) return ''
  try {
    const fh = await open(path, 'r')
    try {
      const hash = createHash('sha256')
      const buf = Buffer.allocUnsafe(1024 * 1024)
      let pos = 0
      for (;;) {
        const { bytesRead } = await fh.read(buf, 0, buf.length, pos)
        if (bytesRead <= 0) break
        hash.update(buf.subarray(0, bytesRead))
        pos += bytesRead
      }
      return hash.digest('hex')
    } finally {
      await fh.close()
    }
  } catch {
    return ''
  }
}

/**
 * 扫描一个目录的根层，给出「该搬 / 不该搬」的完整清单（只读，不动文件）。
 * 桌面和各盘里的文件夹都走这一套逻辑：默认全都能整理，只有规则排除的才跳过。
 */
export async function listCandidates(
  db: Db,
  dir: string,
  opts: {
    inboxDir?: string
    rules: OrganizeRules
    /** 决定时用的模式：inplace 时已有子文件夹保持原样 */
    mode?: 'inbox' | 'inplace'
  },
): Promise<OrganizeCandidate[]> {
  const hidden = new Set((await detectHidden(dir)).map((p) => p.toLowerCase()))
  const out: OrganizeCandidate[] = []
  let entries: Dirent<string>[]
  try {
    entries = (await readdir(dir, { withFileTypes: true, encoding: 'utf8' })) as Dirent<string>[]
  } catch {
    return out
  }

  for (const e of entries) {
    const full = join(dir, e.name)
    // 隐藏 / 系统文件一律不列、不搬
    if (hidden.has(full.toLowerCase()) || isHiddenPath(db, full)) continue
    let size = 0
    let mtime = 0
    try {
      const st = await lstat(full)
      size = st.size
      mtime = Math.floor(st.mtimeMs)
    } catch {
      continue
    }
    const isDir = e.isDirectory()
    const ext = isDir ? '' : extname(e.name).toLowerCase()
    const d = decideOrganize(
      { path: full, name: e.name, ext, size, isDir },
      { inboxDir: opts.inboxDir, rules: opts.rules, selfNames: SELF_HINTS, mode: opts.mode },
    )
    out.push({
      path: full,
      name: e.name,
      ext,
      size,
      mtime,
      isDir,
      decision: d.decision,
      reason: d.reason,
    })
  }
  return out.sort((a, b) => Number(b.decision === 'move') - Number(a.decision === 'move'))
}

/** 兼容老调用方：桌面收纳 */
export async function listDesktopCandidates(
  db: Db,
  desktopDir: string,
  inboxDir: string,
  rules: OrganizeRules,
): Promise<OrganizeCandidate[]> {
  return listCandidates(db, desktopDir, { inboxDir, rules })
}

async function freeName(inboxDir: string, name: string): Promise<string> {
  const ext = extname(name)
  const stem = basename(name, ext)
  let candidate = join(inboxDir, name)
  let i = 1
  for (;;) {
    try {
      await lstat(candidate)
      candidate = join(inboxDir, `${stem} (${i})${ext}`)
      i++
    } catch {
      return candidate
    }
  }
}

export type ApplyResult = {
  moved: number
  failed: number
  skipped: number
  details: { path: string; ok: boolean; dst?: string; error?: string }[]
}

/**
 * 执行整理（通用版）。
 *
 * 两种目标：
 *  - mode='inbox'：文件搬进收纳箱根目录（桌面用这个）
 *  - mode='inplace'：在同一个文件夹里按类别建子文件夹再搬进去（盘里的文件夹用这个，
 *    这样资源管理器里看也是整理好的）
 *
 * 无论哪种，每一条都写进账本，卸载时能全部还原。
 */
export async function applyOrganizeTo(
  db: Db,
  srcDir: string,
  opts: {
    mode: 'inbox' | 'inplace'
    inboxDir: string
    rules: OrganizeRules
    onlyPaths?: string[]
    minAgeMs?: number
    exclude?: Set<string>
    /** 这次整理属于哪个收纳位置（用于按位置一键撤销） */
    scope?: string
    /** 是否在目标里再按类别分子夹（收纳位置用；桌面沿用平铺，保持原样） */
    categorize?: boolean
    /**
     * 这一次整理是不是**用户主动发起的**。
     *
     * 【硬闸门，故意设成必填】用户桌面文件曾被反复莫名搬进收纳箱（41 项 → 4 项），
     * 每次靠账本还原了，但根因没抓死。已查明：设置键 organizeMode 根本不存在，
     * 所以「自动整理」那条链路其实不会跑；能搬文件的只剩 IPC 那几条。
     *
     * 与其继续猜是谁调的，不如让代码在结构上只允许用户操作触发：
     * 只有明确传 true 的调用才执行，其余一律拒绝并打印调用栈 ——
     * 下次万一还有东西乱搬，日志里直接就有调用来源。
     */
    userInitiated: boolean
  },
): Promise<ApplyResult> {
  const { mode, inboxDir, rules } = opts
  if (!opts.userInitiated) {
    console.error(
      '[organize] 已拒绝：这次整理不是用户主动发起的（缺少 userInitiated）。调用栈：\n' +
        String(new Error().stack ?? ''),
    )
    return { moved: 0, failed: 0, skipped: 0, details: [] }
  }
  if (mode === 'inbox') await mkdir(inboxDir, { recursive: true })

  const candidates = await listCandidates(db, srcDir, { inboxDir, rules })
  const allow = opts.onlyPaths ? new Set(opts.onlyPaths.map((p) => p.toLowerCase())) : null
  const minAge = opts.minAgeMs ?? 0
  const exclude = opts.exclude ?? null
  const now = Date.now()

  const res: ApplyResult = { moved: 0, failed: 0, skipped: 0, details: [] }

  for (const c of candidates) {
    if (allow && !allow.has(c.path.toLowerCase())) {
      res.skipped++
      continue
    }
    if (c.decision !== 'move') {
      res.skipped++
      continue
    }
    // 监测启动时就已经在桌面上的东西，自动模式下也绝不碰
    if (exclude && exclude.has(c.path.toLowerCase())) {
      res.skipped++
      continue
    }
    // 刚落进桌面的文件可能还在被写入（下载中），先别动
    if (minAge > 0 && now - c.mtime < minAge) {
      res.skipped++
      continue
    }

    // 目标目录：收纳箱根目录（可选按类别分子夹），或同目录下按类别建的子文件夹
    let targetDir = inboxDir
    if (mode === 'inplace' || opts.categorize) {
      const cat = docCategory(c.ext, c.name)
      targetDir = join(mode === 'inplace' ? srcDir : inboxDir, CATEGORY_LABEL[cat])
      try {
        await mkdir(targetDir, { recursive: true })
      } catch {
        /* 建目录失败，下面 freeName 会报错 */
      }
    }

    const dst = await freeName(targetDir, c.name)
    const before = await sha256Of(c.path, c.size)
    let movedOk = false
    try {
      await rename(c.path, dst)
      movedOk = true
    } catch {
      // 跨卷或占用：退化为复制+删除
      try {
        await copyFile(c.path, dst)
        await unlink(c.path)
        movedOk = true
      } catch (err) {
        // 回滚：复制成功但删除失败时，清理目标副本
        try {
          await lstat(dst)
          await unlink(dst)
        } catch {
          /* ignore */
        }
        res.failed++
        res.details.push({ path: c.path, ok: false, error: String(err) })
        continue
      }
    }

    if (movedOk && before) {
      const after = await sha256Of(dst, c.size)
      if (after && after !== before) {
        // 哈希不一致：搬回原处并报错
        try {
          await rename(dst, c.path)
        } catch {
          /* ignore */
        }
        res.failed++
        res.details.push({ path: c.path, ok: false, error: '哈希校验失败，已回滚' })
        continue
      }
    }

    insertMove(db, { src: c.path, dst, name: c.name, size: c.size, sha256: before, scope: opts.scope })
    res.moved++
    res.details.push({ path: c.path, ok: true, dst })
  }

  return res
}

/**
 * 写一份「卸载复原清单」到磁盘：每行「原始路径<TAB>当前位置」。
 *
 * 为什么要这个文件：实测本机 NSIS 卸载器用 nsExec 启动主程序会失败（返回 9），
 * 所以复原绝不能依赖"卸载时再调一次 exe"。改成让卸载器直接照着这份清单搬文件，
 * 纯文件操作，不依赖任何进程。
 *
 * 顺带保证：收纳箱里后来新增的东西不在这份清单里，卸载时不会被碰。
 */
export function writeRestorePlan(db: Db, dir: string, inboxPath?: string): void {
  try {
    // 系统图标不是文件，写进 NSIS 清单会让卸载器去 rename 一个不存在的路径
  const rows = listMoves(db, 50000).filter(
    (r) => !r.undoneAt && !r.srcPath.startsWith('shell:') && r.dstPath !== '__shell_hidden__',
  )
    // 写成两个平行清单：一行一个路径，行号一一对应。
    // 不用 TAB 拼接是因为 NSIS 里拆字符串很容易出错，平行文件最稳。
    const clean = (s: string): string => (s.includes('\n') || s.includes('\r') ? '' : s)
    const src = rows.map((r) => clean(r.srcPath))
    const dst = rows.map((r) => clean(r.dstPath))
    const keep = src.map((s, i) => (s && dst[i] ? i : -1)).filter((i) => i >= 0)
    mkdirSync(dir, { recursive: true })
    // UTF-16LE + BOM：NSIS 是 Unicode 安装器，UTF-8 的中文路径会被读坏
    const enc = (s: string): Buffer => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(s, 'utf16le')])
    writeFileSync(join(dir, 'restore-src.txt'), enc(keep.map((i) => src[i]).join('\r\n')))
    writeFileSync(join(dir, 'restore-dst.txt'), enc(keep.map((i) => dst[i]).join('\r\n')))
    // 卸载器需要知道「当前收纳箱在哪」才能整份备份（用户可能建了多个箱）
    if (inboxPath) writeFileSync(join(dir, 'inbox-path.txt'), enc(inboxPath))
  } catch {
    /* 写不了清单也不能影响整理本身 */
  }
}

/** 兼容老调用方：桌面 → 收纳箱 */
export async function applyOrganize(
  db: Db,
  desktopDir: string,
  inboxDir: string,
  rules: OrganizeRules,
  onlyPaths?: string[],
  opts?: { minAgeMs?: number; exclude?: Set<string>; scope?: string; userInitiated?: boolean },
): Promise<ApplyResult> {
  return applyOrganizeTo(db, desktopDir, {
    mode: 'inbox',
    inboxDir,
    rules,
    onlyPaths,
    minAgeMs: opts?.minAgeMs,
    exclude: opts?.exclude,
    scope: opts?.scope,
    userInitiated: opts?.userInitiated === true,
  })
}

/** 盘里的文件夹：在同目录内按类别建子文件夹并归位 */
export async function applyOrganizeInPlace(
  db: Db,
  folder: string,
  inboxDir: string,
  rules: OrganizeRules,
  onlyPaths?: string[],
  scope?: string,
  userInitiated: boolean = false,
): Promise<ApplyResult> {
  return applyOrganizeTo(db, folder, {
    mode: 'inplace',
    inboxDir,
    rules,
    onlyPaths,
    scope,
    userInitiated,
  })
}
/**
 * 一键还原全部：把账本里所有「未还原」的记录逐条还原。
 *
 * 逐条复用 undoMove 而不是自己搬文件，这样「原位置已有同名文件」「收纳箱里已不在」
 * 这些安全判断与单条还原完全一致，不会因为批量而绕过保护。
 */
/**
 * 账本对账：收纳箱里已经找不到的文件，说明它已不在「待还原」状态
 * （用户自己搬回去了、手动删了、或被别的软件移走）。
 *
 * 不做这一步，界面就会一直挂着一堆「还原」按钮 —— 用户手动复原后软件还在提示要还原。
 * 返回本次修正了多少条。
 */
export async function reconcileMoves(db: Db): Promise<number> {
  /**
   * 系统图标（dst = '__shell_hidden__'）不参与文件对账。
   *
   * 它们是靠注册表隐藏的，收纳箱里本来就没有对应文件；
   * 如果不排除，对账会认为「文件不见了 = 用户自己搬回去了」，
   * 直接把账本标记成已还原 —— 于是用户点了收纳却还原不了（实测踩到）。
   */
  const rows = listMoves(db, 5000).filter(
    (r) => !r.undoneAt && !r.srcPath.startsWith('shell:') && r.dstPath !== '__shell_hidden__',
  )
  let fixed = 0
  for (const r of rows) {
    let exists = false
    try {
      await stat(r.dstPath)
      exists = true
    } catch {
      exists = false
    }
    if (!exists) {
      markMoveUndone(db, r.id)
      fixed++
    }
  }
  return fixed
}

export async function undoAllMoves(
  db: Db,
  scope?: string,
  /** 兜底目录：写不回原位置时放到这里（隔离运行时是沙盒桌面） */
  userDesktop?: string,
): Promise<{ ok: boolean; restored: number; failed: number; skipped: { name: string; reason: string }[] }> {
  // scope 有值 = 只撤销这个收纳位置的整理
  const rows = scope ? listMoves(db, 5000, scope) : listMoves(db, 5000)
  const pending = rows.filter((r) => !r.undoneAt)
  let restored = 0
  let failed = 0
  const skipped: { name: string; reason: string }[] = []

  for (const rec of pending) {
    const r = await undoMove(db, rec.id, userDesktop)
    if (r.ok) {
      restored++
    } else {
      failed++
      skipped.push({ name: rec.name, reason: r.error ?? '未知原因' })
    }
  }

  return { ok: failed === 0, restored, failed, skipped }
}

/** 单条还原 */
export async function undoMove(
  db: Db,
  id: number,
  /** 兜底目录：写不回原位置时放到这里（隔离运行时是沙盒桌面） */
  userDesktop?: string,
): Promise<{ ok: boolean; error?: string; renamedTo?: string }> {
  const rows = listMoves(db, 1000)
  const rec = rows.find((r) => r.id === id)
  if (!rec) return { ok: false, error: '找不到这条记录' }
  if (rec.undoneAt) return { ok: false, error: '这条已经还原过了' }

  /*
   * 系统图标（此电脑 / 回收站 / 网络 / 控制面板）的「收纳」不是搬文件，
   * 而是从桌面隐藏。还原就是把注册表值改回 0 让它重新显示。
   * dst 用的是占位符 '__shell_hidden__'，所以不能走下面的文件 rename 流程。
   */
  if (rec.srcPath.startsWith('shell:') || rec.dstPath === '__shell_hidden__') {
    const clsid = clsidFromPath(rec.srcPath)
    const r = setShellIconVisible(clsid, true)
    if (!r.ok) return { ok: false, error: r.error ?? '恢复桌面图标失败' }
    markMoveUndone(db, rec.id)
    return { ok: true }
  }

  try {
    await lstat(rec.dstPath)
  } catch {
    return { ok: false, error: '收纳箱里的文件已不在（可能被你手动移走了）' }
  }

  /**
   * 目标路径：原位置空着就用原名；被占用就换一个不重名的名字。
   * 绝不覆盖用户已有文件（保护），也绝不让文件留在收纳箱里回不来（用户要的结果）。
   */
  let destPath = rec.srcPath
  let renamedTo = ''
  try {
    await lstat(rec.srcPath)
    // 原位置被占用 → 找一个不重名的
    const dir = dirname(rec.srcPath)
    const base = rec.name
    const dot = base.lastIndexOf('.')
    const stem = dot > 0 ? base.slice(0, dot) : base
    const ext = dot > 0 ? base.slice(dot) : ''
    for (let n = 2; n <= 99; n++) {
      const cand = path.join(dir, `${stem} (还原 ${n})${ext}`)
      try {
        await lstat(cand)
      } catch {
        destPath = cand
        renamedTo = path.basename(cand)
        break
      }
    }
    if (!renamedTo) {
      return { ok: false, error: '原位置同名文件太多，换名还原也失败了（请手动处理）' }
    }
  } catch {
    /* 原位置空着，用原名 */
  }

  try {
    await mkdir(dirname(destPath), { recursive: true })
    await rename(rec.dstPath, destPath)
    markUndone(db, id)
    return { ok: true, renamedTo }
  } catch {
    // 退化为复制+删除。目录不能用 copyFile（会 EISDIR），要用 cp 递归。
    try {
      const isDir = (await lstat(rec.dstPath)).isDirectory()
      if (isDir) {
        await cp(rec.dstPath, destPath, { recursive: true })
        await rm(rec.dstPath, { recursive: true, force: true })
      } else {
        await copyFile(rec.dstPath, rec.srcPath)
        await unlink(rec.dstPath)
      }
      markUndone(db, id)
      return { ok: true }
    } catch (err) {
      /**
       * 真的写不回去（典型：原位置是「公共桌面」C:\Users\Public\Desktop，
       * 普通用户没有写权限 → EPERM）。这种时候绝不能把文件留在收纳箱里：
       * 用户会以为文件丢了。
       * 兜底：复制到「你的桌面」同名文件旁边，并把这条记录标记为已还原，
       * 同时把「本来该回哪」写进返回值，界面上明确告诉用户。
       */
      const fallback = userDesktop
        ? await tryRestoreToUserDesktop(rec, userDesktop)
        : null
      if (fallback) {
        try {
          await unlink(rec.dstPath)
        } catch {
          /* 删不掉就留着，至少副本已经在你桌面上了 */
        }
        markUndone(db, id)
        return {
          ok: true,
          movedTo: fallback,
          error:
            '原位置是公共桌面（所有用户共享），当前账户没有写权限，' +
            '已改放到「你的桌面」：' + fallback,
        } as { ok: boolean; error?: string; movedTo?: string }
      }
      return { ok: false, error: String(err) }
    }
  }
}

/**
 * 还原兜底：把收纳箱里的文件复制到「用户桌面」。
 * 只在写回原位置失败时调用，保证文件始终能被用户拿到。
 */
async function tryRestoreToUserDesktop(
  rec: { dstPath: string; name: string },
  userDesktop: string,
): Promise<string | null> {
  try {
    const desk = userDesktop
    await mkdir(desk, { recursive: true })
    const target = path.join(desk, rec.name)
    if (existsSync(target)) return null
    const isDir = (await lstat(rec.dstPath)).isDirectory()
    if (isDir) await cp(rec.dstPath, target, { recursive: true })
    else await copyFile(rec.dstPath, target)
    return target
  } catch {
    return null
  }
}
