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

export function recent(db: Db, limit = 8): FileRow[] {
  const rows = db
    .prepare(
      `SELECT ${COLS} FROM files f
       WHERE f.is_dir = 0
         AND NOT EXISTS (SELECT 1 FROM hidden_paths h WHERE h.path = f.path)
       ORDER BY f.mtime DESC LIMIT ?`,
    )
    .all(limit) as any[]
  return rows.map((r) => norm(r, 0))
}
