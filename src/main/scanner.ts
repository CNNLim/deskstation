import { opendir, readdir, lstat } from 'node:fs/promises'
import { join, basename, extname, dirname } from 'node:path'
import type { FileRow } from '../shared/types'

export type ScanOpts = {
  root: string
  /** 只记录条目、不深入子目录 */
  noRecurse?: string[]
  onBatch: (rows: FileRow[]) => void
  onProgress: (seen: number) => void
  signal?: { aborted: boolean }
}

export type ScanResult = { files: number; dirs: number; skipped: number }

const BATCH = 2000
const PROGRESS_EVERY = 1000
const CONCURRENCY = 4

/** 让出事件循环，避免长时间占用主线程导致界面卡顿 */
const yieldToLoop = (): Promise<void> => new Promise((res) => setImmediate(res))

function toRow(full: string, name: string, isDir: boolean, st: { size: number; mtimeMs: number }, depth: number): FileRow {
  return {
    path: full,
    name,
    ext: isDir ? '' : extname(name).toLowerCase(),
    size: isDir ? 0 : st.size,
    mtime: Math.floor(st.mtimeMs),
    isDir,
    parent: dirname(full),
    depth,
  }
}

/**
 * 全盘扫描。跳过符号链接/junction（防死循环）、容忍无权限目录、批量回调。
 * 不写任何用户文件，只读。
 */
export async function scanAll(opts: ScanOpts): Promise<ScanResult> {
  const noRecurse = new Set((opts.noRecurse ?? []).map((p) => p.toLowerCase()))
  let files = 0
  let dirs = 0
  let skipped = 0
  let seen = 0
  let buffer: FileRow[] = []

  const flush = (): void => {
    if (buffer.length === 0) return
    opts.onBatch(buffer)
    buffer = []
  }

  type Job = { dir: string; depth: number }
  let queue: Job[] = [{ dir: opts.root, depth: 0 }]

  const readDir = async (job: Job): Promise<Job[]> => {
    const next: Job[] = []
    let handle
    try {
      handle = await opendir(job.dir)
    } catch {
      skipped++
      return next
    }
    try {
      for await (const e of handle) {
        if (opts.signal?.aborted) break
        const full = join(job.dir, e.name)
        // 符号链接/junction 一律不跟随，防 All Users → ProgramData 这类死循环
        if (e.isSymbolicLink()) {
          skipped++
          continue
        }
        if (e.isDirectory()) {
          dirs++
          seen++
          let st = { size: 0, mtimeMs: Date.now() }
          try {
            const { lstat } = await import('node:fs/promises')
            const real = await lstat(full)
            st = { size: 0, mtimeMs: real.mtimeMs }
          } catch {
            /* 拿不到时间就用当前时间，不影响可用性 */
          }
          buffer.push(toRow(full, e.name, true, st, job.depth))
          if (!noRecurse.has(full.toLowerCase())) {
            next.push({ dir: full, depth: job.depth + 1 })
          }
        } else {
          files++
          seen++
          let st = { size: 0, mtimeMs: Date.now() }
          try {
            const { lstat } = await import('node:fs/promises')
            const real = await lstat(full)
            st = { size: real.size, mtimeMs: real.mtimeMs }
          } catch {
            skipped++
            continue
          }
          buffer.push(toRow(full, e.name, false, st, job.depth))
        }
        if (buffer.length >= BATCH) {
          flush()
          await yieldToLoop()
        }
        if (seen % PROGRESS_EVERY === 0) opts.onProgress(seen)
      }
    } catch {
      skipped++
    } finally {
      try {
        await handle?.close()
      } catch {
        /* ignore */
      }
    }
    return next
  }

  while (queue.length > 0) {
    if (opts.signal?.aborted) break
    const batch = queue.splice(0, CONCURRENCY)
    const results = await Promise.all(batch.map(readDir))
    for (const r of results) queue.push(...r)
    if (queue.length > 200000) queue = queue.slice(0, 200000)
  }

  flush()
  opts.onProgress(seen)
  return { files, dirs, skipped }
}

export function fileRowOfSync(st: { size: number; mtimeMs: number }, full: string, isDir: boolean): FileRow {
  return toRow(full, basename(full), isDir, st, 0)
}

/**
 * 实时读一个目录（不依赖索引）。
 * 索引还没扫到某个目录时用它兜底，避免用户看到「空文件夹」这种假象。
 */
export async function readDirLive(dir: string): Promise<FileRow[]> {
  const out: FileRow[] = []
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true, encoding: 'utf8' })
  } catch {
    return []
  }
  for (const e of entries) {
    const full = join(dir, e.name)
    try {
      const st = await lstat(full)
      const isDir = st.isDirectory()
      out.push({
        path: full,
        name: e.name,
        ext: isDir ? '' : extname(e.name).toLowerCase(),
        size: isDir ? 0 : st.size,
        mtime: Math.floor(st.mtimeMs),
        isDir,
        parent: dir,
        depth: 0,
      })
    } catch {
      continue
    }
  }
  out.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
    return a.name.localeCompare(b.name, 'zh-Hans-CN')
  })
  return out
}
