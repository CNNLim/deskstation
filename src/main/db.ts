import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { FileRow, MoveRecord } from '../shared/types'

export type Db = DatabaseSync

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;

CREATE TABLE IF NOT EXISTS files (
  id      INTEGER PRIMARY KEY,
  path    TEXT NOT NULL UNIQUE,
  name    TEXT NOT NULL,
  ext     TEXT NOT NULL DEFAULT '',
  size    INTEGER NOT NULL DEFAULT 0,
  mtime   INTEGER NOT NULL DEFAULT 0,
  is_dir  INTEGER NOT NULL DEFAULT 0,
  parent  TEXT NOT NULL DEFAULT '',
  depth   INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_files_parent ON files(parent);
CREATE INDEX IF NOT EXISTS idx_files_mtime  ON files(mtime);
CREATE INDEX IF NOT EXISTS idx_files_ext    ON files(ext);

CREATE VIRTUAL TABLE IF NOT EXISTS files_fts USING fts5(
  name, path, tokenize='trigram'
);

CREATE TABLE IF NOT EXISTS baseline (
  path        TEXT PRIMARY KEY,
  captured_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS moves (
  id         INTEGER PRIMARY KEY,
  src_path   TEXT NOT NULL,
  dst_path   TEXT NOT NULL,
  name       TEXT NOT NULL,
  size       INTEGER NOT NULL DEFAULT 0,
  sha256     TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  undone_at  INTEGER
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`

export function openDb(dbPath: string): Db {
  mkdirSync(dirname(dbPath), { recursive: true })
  const db = new DatabaseSync(dbPath)
  db.exec(SCHEMA)
  return db
}

export function getSetting(db: Db, key: string): string | null {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined
  return row ? row.value : null
}

export function setSetting(db: Db, key: string, value: string): void {
  db.prepare(
    'INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(key, value)
}

export function upsertFiles(db: Db, rows: FileRow[]): void {
  const stmt = db.prepare(
    `INSERT INTO files(path, name, ext, size, mtime, is_dir, parent, depth)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(path) DO UPDATE SET
       name=excluded.name, ext=excluded.ext, size=excluded.size,
       mtime=excluded.mtime, is_dir=excluded.is_dir,
       parent=excluded.parent, depth=excluded.depth`,
  )
  const getId = db.prepare('SELECT id FROM files WHERE path = ?')
  const delFts = db.prepare('DELETE FROM files_fts WHERE rowid = ?')
  const insFts = db.prepare('INSERT INTO files_fts(rowid, name, path) VALUES(?, ?, ?)')

  for (const r of rows) {
    stmt.run(r.path, r.name, r.ext, r.size, r.mtime, r.isDir ? 1 : 0, r.parent, r.depth)
    const got = getId.get(r.path) as { id: number } | undefined
    if (got) {
      delFts.run(got.id)
      insFts.run(got.id, r.name, r.path)
    }
  }
}

export function removeFile(db: Db, path: string): void {
  const got = db.prepare('SELECT id FROM files WHERE path = ?').get(path) as
    | { id: number }
    | undefined
  if (!got) return
  db.prepare('DELETE FROM files_fts WHERE rowid = ?').run(got.id)
  db.prepare('DELETE FROM files WHERE id = ?').run(got.id)
}

export function countFiles(db: Db): number {
  const r = db.prepare('SELECT COUNT(*) AS n FROM files').get() as { n: number }
  return r.n
}

/** 删掉某个目录下已经不存在的索引行，避免界面显示「已删除的幽灵文件」 */
export function removeMissingIn(db: Db, parent: string, alivePaths: string[]): void {
  const rows = db.prepare('SELECT path FROM files WHERE parent = ?').all(parent) as {
    path: string
  }[]
  if (rows.length === 0) return
  const alive = new Set(alivePaths.map((p) => p.toLowerCase()))
  const del = db.prepare('DELETE FROM files WHERE path = ?')
  const delFts = db.prepare('DELETE FROM files_fts WHERE rowid = ?')
  const getId = db.prepare('SELECT id FROM files WHERE path = ?')
  for (const r of rows) {
    if (alive.has(r.path.toLowerCase())) continue
    const got = getId.get(r.path) as { id: number } | undefined
    if (got) delFts.run(got.id)
    del.run(r.path)
  }
}

export function listDir(db: Db, parent: string): FileRow[] {
  const rows = db
    .prepare(
      `SELECT path, name, ext, size, mtime, is_dir, parent, depth
       FROM files WHERE parent = ? ORDER BY is_dir DESC, name COLLATE NOCASE ASC LIMIT 2000`,
    )
    .all(parent) as unknown as FileRow[]
  return rows.map(normalizeRow)
}

export function recentFiles(db: Db, limit = 8): FileRow[] {
  const rows = db
    .prepare(
      `SELECT path, name, ext, size, mtime, is_dir, parent, depth
       FROM files WHERE is_dir = 0 ORDER BY mtime DESC LIMIT ?`,
    )
    .all(limit) as unknown as FileRow[]
  return rows.map(normalizeRow)
}

function normalizeRow(r: any): FileRow {
  return {
    path: r.path,
    name: r.name,
    ext: r.ext ?? '',
    size: r.size ?? 0,
    mtime: r.mtime ?? 0,
    isDir: !!r.is_dir,
    parent: r.parent ?? '',
    depth: r.depth ?? 0,
  }
}

export function insertMove(
  db: Db,
  m: { src: string; dst: string; name: string; size: number; sha256: string },
): number {
  const r = db
    .prepare(
      `INSERT INTO moves(src_path, dst_path, name, size, sha256, created_at, undone_at)
       VALUES(?, ?, ?, ?, ?, ?, NULL)`,
    )
    .run(m.src, m.dst, m.name, m.size, m.sha256, Date.now())
  return Number(r.lastInsertRowid)
}

export function listMoves(db: Db, limit = 200): MoveRecord[] {
  const rows = db
    .prepare(
      `SELECT id, src_path, dst_path, name, size, created_at, undone_at
       FROM moves ORDER BY created_at DESC LIMIT ?`,
    )
    .all(limit) as any[]
  return rows.map((r) => ({
    id: r.id,
    srcPath: r.src_path,
    dstPath: r.dst_path,
    name: r.name,
    size: r.size,
    createdAt: r.created_at,
    undoneAt: r.undone_at,
  }))
}

export function markUndone(db: Db, id: number): void {
  db.prepare('UPDATE moves SET undone_at = ? WHERE id = ?').run(Date.now(), id)
}

export function getBaseline(db: Db): Set<string> {
  const rows = db.prepare('SELECT path FROM baseline').all() as { path: string }[]
  return new Set(rows.map((r) => r.path.toLowerCase()))
}

export function addBaseline(db: Db, paths: string[]): void {
  const stmt = db.prepare(
    'INSERT INTO baseline(path, captured_at) VALUES(?, ?) ON CONFLICT(path) DO NOTHING',
  )
  const now = Date.now()
  for (const p of paths) stmt.run(p, now)
}
