import type { Db } from './db'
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

  if (pickSearchMode(query) === 'fts') {
    try {
      const rows = db
        .prepare(
          `SELECT ${COLS}, bm25(files_fts) AS score
           FROM files_fts JOIN files f ON f.id = files_fts.rowid
           WHERE files_fts MATCH ?
           ORDER BY score, f.mtime DESC
           LIMIT ?`,
        )
        .all(toFtsQuery(query), limit) as any[]
      if (rows.length > 0) return rows.map((r) => norm(r, r.score ?? 0))
    } catch {
      // FTS 语法异常时静默降级到 LIKE
    }
  }

  const like = `%${escapeLike(query)}%`
  const rows = db
    .prepare(
      `SELECT ${COLS}, 0 AS score FROM files f
       WHERE f.name LIKE ? ESCAPE '\\'
       ORDER BY f.is_dir DESC, f.mtime DESC
       LIMIT ?`,
    )
    .all(like, limit) as any[]
  return rows.map((r) => norm(r, 0))
}

export function recent(db: Db, limit = 8): FileRow[] {
  const rows = db
    .prepare(
      `SELECT ${COLS} FROM files f WHERE f.is_dir = 0 ORDER BY f.mtime DESC LIMIT ?`,
    )
    .all(limit) as any[]
  return rows.map((r) => norm(r, 0))
}
