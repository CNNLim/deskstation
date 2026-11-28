import { readdir, lstat, rename, copyFile, unlink, mkdir, open } from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import { join, extname, basename, dirname } from 'node:path'
import { createHash } from 'node:crypto'
import type { Db } from './db'
import { getBaseline, insertMove, listMoves, markUndone, isHiddenPath } from './db'
import { detectHidden } from './hidden'
import { decideOrganize } from '../shared/types'
import type { OrganizeCandidate } from '../shared/types'

const MAX_AUTO_SIZE = 2 * 1024 * 1024 * 1024 // 2 GB
const HASH_LIMIT = 64 * 1024 * 1024 // 超过 64MB 不算哈希，避免拖慢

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

/** 扫描桌面根目录，给出「该搬 / 不该搬」的完整清单（只读，不动文件） */
export async function listDesktopCandidates(
  db: Db,
  desktopDir: string,
  inboxDir: string,
): Promise<OrganizeCandidate[]> {
  const baseline = getBaseline(db)
  const hidden = new Set((await detectHidden(desktopDir)).map((p) => p.toLowerCase()))
  const out: OrganizeCandidate[] = []
  let entries: Dirent<string>[]
  try {
    entries = (await readdir(desktopDir, { withFileTypes: true, encoding: 'utf8' })) as Dirent<string>[]
  } catch {
    return out
  }

  for (const e of entries) {
    const full = join(desktopDir, e.name)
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
      { baseline, inboxDir, maxSize: MAX_AUTO_SIZE },
    )
    out.push({ path: full, name: e.name, ext, size, mtime, decision: d.decision, reason: d.reason })
  }
  return out.sort((a, b) => Number(b.decision === 'move') - Number(a.decision === 'move'))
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

/** 执行收纳。只搬 decision==='move' 的文件；每个文件先记哈希，失败回滚 */
export async function applyOrganize(
  db: Db,
  desktopDir: string,
  inboxDir: string,
  onlyPaths?: string[],
  opts?: { minAgeMs?: number; exclude?: Set<string> },
): Promise<ApplyResult> {
  await mkdir(inboxDir, { recursive: true })
  const candidates = await listDesktopCandidates(db, desktopDir, inboxDir)
  const allow = onlyPaths ? new Set(onlyPaths.map((p) => p.toLowerCase())) : null
  const minAge = opts?.minAgeMs ?? 0
  const exclude = opts?.exclude ?? null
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

    const dst = await freeName(inboxDir, c.name)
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

    insertMove(db, { src: c.path, dst, name: c.name, size: c.size, sha256: before })
    res.moved++
    res.details.push({ path: c.path, ok: true, dst })
  }

  return res
}

/** 还原一次搬运 */
/**
 * 一键还原全部：把账本里所有「未还原」的记录逐条还原。
 *
 * 逐条复用 undoMove 而不是自己搬文件，这样「原位置已有同名文件」「收纳箱里已不在」
 * 这些安全判断与单条还原完全一致，不会因为批量而绕过保护。
 */
export async function undoAllMoves(
  db: Db,
): Promise<{ ok: boolean; restored: number; failed: number; skipped: { name: string; reason: string }[] }> {
  const rows = listMoves(db, 5000)
  const pending = rows.filter((r) => !r.undoneAt)
  let restored = 0
  let failed = 0
  const skipped: { name: string; reason: string }[] = []

  for (const rec of pending) {
    const r = await undoMove(db, rec.id)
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
export async function undoMove(db: Db, id: number): Promise<{ ok: boolean; error?: string }> {
  const rows = listMoves(db, 1000)
  const rec = rows.find((r) => r.id === id)
  if (!rec) return { ok: false, error: '找不到这条记录' }
  if (rec.undoneAt) return { ok: false, error: '这条已经还原过了' }

  try {
    await lstat(rec.dstPath)
  } catch {
    return { ok: false, error: '收纳箱里的文件已不在（可能被你手动移走了）' }
  }

  try {
    await lstat(rec.srcPath)
    return { ok: false, error: '原位置已有同名文件，为免覆盖，未还原' }
  } catch {
    /* 原位置空着，可以还原 */
  }

  try {
    await mkdir(dirname(rec.srcPath), { recursive: true })
    await rename(rec.dstPath, rec.srcPath)
    markUndone(db, id)
    return { ok: true }
  } catch {
    // 退化为复制+删除
    try {
      await copyFile(rec.dstPath, rec.srcPath)
      await unlink(rec.dstPath)
      markUndone(db, id)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: String(err) }
    }
  }
}
