import type { Db } from './db'
import { ftsCount } from './db'
import { pickSearchMode, toFtsQuery } from '../shared/types'
import type { FileRow, SearchHit } from '../shared/types'

const COLS = 'f.path, f.name, f.ext, f.size, f.mtime, f.is_dir, f.parent, f.depth'

function norm(r: any, score = 0): SearchHit {
  return {
    path: r.path,
    name: r.name,
    ext: r.ext ?? '',
    size: r.size ?? 0,
    mtime: r.mtime ?? 0,
    isDir: !!r.is_dir,
    parent: r.parent ?? '',
    depth: r.depth ?? 0,
    score,
  }
}

function escapeLike(q: string): string {
  return q.replace(/[\\%_]/g, (c) => '\\' + c)
}

/**
 * 搜索。>=3 字符走 FTS5 trigram（快）；1-2 字符走 LIKE（trigram 的硬限制）。
 */
export function searchFiles(db: Db, q: string, limit = 60): SearchHit[] {
  const query = q.trim()
  if (!query) return []

  // 扫描期间 FTS 还没建起来，这时不能指望它
  const ftsReady = ftsCount(db) > 0

  // 隐藏/系统条目一律不出现在结果里
  const notHidden = 'AND NOT EXISTS (SELECT 1 FROM hidden_paths h WHERE h.path = f.path)'

  if (ftsReady && pickSearchMode(query) === 'fts') {
    try {
      const rows = db
        .prepare(
          `SELECT ${COLS}, bm25(files_fts) AS score
           FROM files_fts JOIN files f ON f.id = files_fts.rowid
           WHERE files_fts MATCH ? ${notHidden}
           ORDER BY score, f.mtime DESC
           LIMIT ?`,
        )
        .all(toFtsQuery(query), limit) as any[]
      // 注意：这里不因「结果为 0」退回 LIKE。
      // FTS 已就绪时，0 就是真的 0，退回全表扫只会白白多花 100 多毫秒。
      return rows.map((r) => norm(r, r.score ?? 0))
    } catch {
      /* FTS 语法异常才降级 */
    }
  }

  // 短查询（1–2 字）：先走能命中索引的前缀匹配，命中够多就不做全表扫
  const esc = escapeLike(query)
  try {
    const prefixRows = db
      .prepare(
        `SELECT ${COLS}, 0 AS score FROM files f
         WHERE f.name LIKE ? ESCAPE '\\' ${notHidden}
         ORDER BY f.is_dir DESC, f.mtime DESC
         LIMIT ?`,
      )
      .all(`${esc}%`, limit) as any[]
    if (prefixRows.length >= Math.min(limit, 12)) {
      return prefixRows.map((r) => norm(r, 0))
    }
    if (prefixRows.length > 0) {
      const rest = db
        .prepare(
          `SELECT ${COLS}, 0 AS score FROM files f
           WHERE f.name LIKE ? ESCAPE '\\' ${notHidden}
           ORDER BY f.is_dir DESC, f.mtime DESC
           LIMIT ?`,
        )
        .all(`%${esc}%`, limit) as any[]
      return rest.map((r) => norm(r, 0))
    }
  } catch {
    /* 忽略，走下面的兜底 */
  }

  const like = `%${esc}%`
  const rows = db
    .prepare(
      `SELECT ${COLS}, 0 AS score FROM files f
       WHERE f.name LIKE ? ESCAPE '\\' ${notHidden}
       ORDER BY f.is_dir DESC, f.mtime DESC
       LIMIT ?`,
    )
    .all(like, limit) as any[]
  return rows.map((r) => norm(r, 0))
}

/**
 * 「噪音路径」——不属于用户内容、却会挤满「最近动过」的东西。
 *
 * 用户反馈：小窗「最近动过」里全是 mini-*.js / index-*.js / base-*.css 这类文件，
 * 自己刚改的文档被挤得看不见。
 * 根因：索引把开发产物（node_modules、构建输出）也扫进去了，
 * 而「最近动过」只按 mtime 排序，构建产物永远是最新的，于是霸榜。
 *
 * 两级防护：
 *  ① 索引层不扫这些目录（见 index.ts 的 SKIP_DIRS / NOISE_DIRS）
 *  ② 查询层再过滤一次 —— 这样即使它们已经被写进索引库，
 *    用户也立刻看到干净的列表，不需要等重建索引。
 */
const NOISE_PATH_SQL = `
  AND f.path NOT LIKE '%\node_modules\%' ESCAPE '!'
  AND f.path NOT LIKE '%\.vite\%' ESCAPE '!'
  AND f.path NOT LIKE '%\out\%' ESCAPE '!'
  AND f.path NOT LIKE '%\dist\%' ESCAPE '!'
  AND f.path NOT LIKE '%\release\%' ESCAPE '!'
  AND f.path NOT LIKE '%\AppData\%' ESCAPE '!'
  AND f.path NOT LIKE '%\.git\%' ESCAPE '!'
  AND f.path NOT LIKE '%.asar%'
  AND f.path NOT LIKE '%\Temp\%' ESCAPE '!'
`

/**
 * 目录名以点开头 = 工具/缓存目录（.git、.vite、.codex-tem-build、.cache…），
 * 里面的东西几乎都不是用户想看的「最近动过」。
 *
 * 用 JS 过滤而不是 SQL：SQLite 里做「某一级目录名以点开头」很难写准确，
 * 这里按路径分段判断，稳且好读。
 */
const NOISE_EXT = new Set(['.log', '.tmp', '.bak', '.cache', '.lock', '.pid'])
/** 名字命中这些的目录整棵跳过（微信/浏览器/各类软件的缓存） */
const NOISE_DIR_NAME = new Set(['cache', 'caches', 'temp', 'tmp', 'logs'])

function inHiddenToolDir(p: string): boolean {
  const lower = p.toLowerCase()
  const ext = lower.slice(lower.lastIndexOf('.'))
  if (NOISE_EXT.has(ext)) return true
  const parts = p.split(/[\\/]/)
  // 最后一段是文件名，不参与判断
  for (let i = 0; i < parts.length - 1; i++) {
    const seg = parts[i] ?? ''
    if (seg.startsWith('.') && seg.length > 1) return true
    if (NOISE_DIR_NAME.has(seg.toLowerCase())) return true
  }
  return false
}

export function recent(db: Db, limit = 8): FileRow[] {
  /*
   * 多取一些再筛：噪音被过滤掉之后，不能因为原来只取 8 条而给出不满 8 条的结果。
   * 12 倍是经验值（实测噪音占比最高约 1/3，留够余量）。
   */
  const rows = db
    .prepare(
      `SELECT ${COLS} FROM files f
       WHERE f.is_dir = 0
         AND NOT EXISTS (SELECT 1 FROM hidden_paths h WHERE h.path = f.path)
         ${NOISE_PATH_SQL}
       ORDER BY f.mtime DESC LIMIT ?`,
    )
    .all(limit * 12) as any[]
  const clean = rows.filter((r) => !inHiddenToolDir(String(r.path ?? '')))
  return clean.slice(0, limit).map((r) => norm(r, 0))
}
