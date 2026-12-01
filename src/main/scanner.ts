import os from 'node:os'
import { opendir, readdir, lstat, stat } from 'node:fs/promises'
import { join, basename, extname, dirname } from 'node:path'
import type { FileRow } from '../shared/types'

export type ScanOpts = {
  root: string
  /** 只记录条目、不深入子目录 */
  noRecurse?: string[]
  /**
   * 按**目录名**排除（不含路径）。
   *
   * 比整条路径更稳：node_modules / .vite / out / dist 这些目录，
   * 不管项目放在哪个盘、哪一层，名字一命中就不再往里扫。
   * 测试数据目录里常常出现同名文件夹，所以测试可以传空数组关掉它。
   */
  noRecurseNames?: string[]
  /** 忽略目录台账，强制重扫（用户在设置里点「重新索引」时用） */
  force?: boolean
  /** 上次扫描时该目录的 mtime；null 表示没扫过 */
  getDirMtime: (path: string) => number | null
  /** 台账里该目录下已知的子目录（用来在跳过时仍能递归） */
  childDirs: (parent: string) => string[]
  /** 这一层扫完了，回报新的 mtime 与现存子目录/文件，供落台账与清理幽灵行 */
  onDir: (
    path: string,
    parent: string,
    mtime: number,
    aliveDirs: string[],
    aliveFiles: string[],
  ) => void
  onBatch: (rows: FileRow[]) => void
  onProgress: (seen: number) => void
  signal?: { aborted: boolean }
  /** 并发目录数。弱机器上应调小，避免同时发起大量磁盘请求 */
  concurrency?: number
  /** 每批入库行数 */
  batchSize?: number
  /** 每批之间主动停顿的毫秒数，把磁盘让给用户的其他程序 */
  yieldMs?: number
}

export type ScanResult = {
  files: number
  dirs: number
  skipped: number
  /** 因为 mtime 没变而整层跳过的目录数 */
  skippedDirs: number
}

const BATCH = 2000
const PROGRESS_EVERY = 1000
const CONCURRENCY = 4

/**
 * 并发数按机器能力自适应。
 *
 * 固定 4 是在开发机（i5-12600KF / 32GB）上调出来的数字，
 * 搬到 4 核 / 8GB 的机器上就是压榨：队列越宽，随机 IO 越多，
 * 机械硬盘尤其吃亏（寻道放大），弱机还可能因为内存压力卡死。
 *
 * 规则：
 *  · 机械硬盘 / 核数 <= 4 / 内存 < 8GB → 2
 *  · 其余 → 4
 * 可用 DS_SCAN_CONCURRENCY 显式覆盖（测试与排查用）。
 */
export function adaptiveConcurrency(): number {
  const env = Number(process.env['DS_SCAN_CONCURRENCY'] ?? '')
  if (Number.isFinite(env) && env >= 1 && env <= 16) return Math.floor(env)
  try {
    const cores = os.cpus()?.length ?? 4
    const ramGb = os.totalmem() / 1024 / 1024 / 1024
    if (cores <= 4 || ramGb < 8) return 2
  } catch {
    /* 拿不到信息就按保守值 */
    return 2
  }
  return 4
}

/** 让出事件循环，避免长时间占用主线程导致界面卡顿 */
const yieldToLoop = (ms = 0): Promise<void> =>
  new Promise((res) => (ms > 0 ? setTimeout(res, ms) : setImmediate(res)))

function toRow(
  full: string,
  name: string,
  isDir: boolean,
  st: { size: number; mtimeMs: number },
  depth: number,
): FileRow {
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
 * 增量扫描。
 *
 * 关键：目录的 mtime 只在「它自己这一层增删改名」时变化，
 * 所以 mtime 没变 = 这一层的文件名集合没变，可以直接跳过整层的 stat，
 * 只按台账里记下的子目录继续往下递归检查。这是「第二次扫几乎不花时间」的原因。
 */
export async function scanAll(opts: ScanOpts): Promise<ScanResult> {
  const noRecurse = new Set((opts.noRecurse ?? []).map((p) => p.toLowerCase()))
  const noRecurseNames = new Set((opts.noRecurseNames ?? []).map((n) => n.toLowerCase()))
  const batchSize = Math.max(200, opts.batchSize ?? BATCH)
  const concurrency = Math.max(1, Math.min(16, opts.concurrency ?? adaptiveConcurrency()))
  const yieldMs = Math.max(0, opts.yieldMs ?? 0)
  let files = 0
  let dirs = 0
  let skipped = 0
  let skippedDirs = 0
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

    // 先看这一层有没有变过
    let dirMtime = 0
    try {
      const st = await stat(job.dir)
      dirMtime = Math.floor(st.mtimeMs)
    } catch {
      skipped++
      return next
    }

    const known = opts.getDirMtime(job.dir)
    if (!opts.force && known !== null && known === dirMtime) {
      // 这一层没动过：不读目录、不做 stat，只沿台账把已知子目录排进队列
      skippedDirs++
      for (const child of opts.childDirs(job.dir)) {
        const base = child.split(/[\\/]/).pop()?.toLowerCase() ?? ''
      if (!noRecurse.has(child.toLowerCase()) && !noRecurseNames.has(base)) {
        next.push({ dir: child, depth: job.depth + 1 })
      }
      }
      return next
    }

    let handle
    try {
      handle = await opendir(job.dir)
    } catch {
      skipped++
      return next
    }

    const aliveDirs: string[] = []
    const aliveFiles: string[] = []
    try {
      for await (const e of handle) {
        if (opts.signal?.aborted) break
        const full = join(job.dir, e.name)
        if (e.isSymbolicLink()) {
          skipped++
          continue
        }
        let st
        try {
          st = await lstat(full)
        } catch {
          skipped++
          continue
        }
        if (st.isDirectory()) {
          dirs++
          seen++
          buffer.push(toRow(full, e.name, true, { size: 0, mtimeMs: st.mtimeMs }, job.depth))
          if (!noRecurse.has(full.toLowerCase())) {
            next.push({ dir: full, depth: job.depth + 1 })
            aliveDirs.push(full)
          }
        } else {
          files++
          seen++
          aliveFiles.push(full)
          buffer.push(toRow(full, e.name, false, { size: st.size, mtimeMs: st.mtimeMs }, job.depth))
        }
        if (buffer.length >= batchSize) {
          flush()
          await yieldToLoop(yieldMs)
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

    opts.onDir(job.dir, dirname(job.dir), dirMtime, aliveDirs, aliveFiles)
    return next
  }

  while (queue.length > 0) {
    if (opts.signal?.aborted) break
    const batch = queue.splice(0, concurrency)
    const results = await Promise.all(batch.map(readDir))
    for (const r of results) queue.push(...r)
    if (queue.length > 300000) queue = queue.slice(0, 300000)
  }

  flush()
  opts.onProgress(seen)
  return { files, dirs, skipped, skippedDirs }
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
