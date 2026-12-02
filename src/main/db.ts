import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { FileRow, MoveRecord, OrganizeRules } from '../shared/types'
import { parseRules } from '../shared/types'

export type Db = DatabaseSync

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA cache_size = -64000;
PRAGMA mmap_size = 268435456;
PRAGMA temp_store = MEMORY;
-- WAL 自动检查点调大：默认每 1000 页（约 4MB）就 checkpoint 一次，
-- 大批量索引时会产生大量细碎写盘；2000 页能明显减少写盘次数，
-- 崩溃安全性不变（WAL 里的记录照样在事务提交时落盘）。
PRAGMA wal_autocheckpoint = 2000;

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
CREATE INDEX IF NOT EXISTS idx_files_name   ON files(name);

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
  undone_at  INTEGER,
  scope      TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- 目录扫描台账：靠目录自身 mtime 判断「这一层没变过」，从而跳过整层
CREATE TABLE IF NOT EXISTS dirs (
  path       TEXT PRIMARY KEY,
  parent     TEXT NOT NULL DEFAULT '',
  mtime      INTEGER NOT NULL DEFAULT 0,
  scanned_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_dirs_parent ON dirs(parent);

-- 隐藏/系统属性条目缓存：界面与收纳都不得显示或移动它们
CREATE TABLE IF NOT EXISTS hidden_paths (
  path TEXT PRIMARY KEY,
  at   INTEGER NOT NULL DEFAULT 0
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

/**
 * 批量入库。
 * 性能要点：
 *  1. 整个批次包在一个事务里（之前是自动提交，每条一次 fsync，这是卡顿主因）
 *  2. 扫描期间不维护 FTS —— 扫描结束后用一条 SQL 整体重建（见 rebuildFts）
 */
export function upsertFiles(db: Db, rows: FileRow[]): void {
  if (rows.length === 0) return
  const stmt = db.prepare(
    `INSERT INTO files(path, name, ext, size, mtime, is_dir, parent, depth)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(path) DO UPDATE SET
       name=excluded.name, ext=excluded.ext, size=excluded.size,
       mtime=excluded.mtime, is_dir=excluded.is_dir,
       parent=excluded.parent, depth=excluded.depth`,
  )
  db.exec('BEGIN')
  try {
    for (const r of rows) {
      stmt.run(r.path, r.name, r.ext, r.size, r.mtime, r.isDir ? 1 : 0, r.parent, r.depth)
    }
    db.exec('COMMIT')
  } catch (e) {
    try {
      db.exec('ROLLBACK')
    } catch {
      /* ignore */
    }
    throw e
  }
}

/**
 * 把全文索引追平到最新。
 * 利用「files.id 单调递增、只增不改」这一点，只补 rowid 大于当前水位线的行，
 * 所以扫描期间可以反复调用，成本只与新增行数成正比。
 */
export function catchUpFts(db: Db, chunk = 50_000): number {
  db.exec('BEGIN')
  try {
    db.exec(
      `INSERT INTO files_fts(rowid, name, path)
       SELECT id, name, path FROM files
       WHERE id > (SELECT COALESCE(MAX(rowid), 0) FROM files_fts)
       ORDER BY id
       LIMIT ${Math.max(1, chunk)}`,
    )
    db.exec('COMMIT')
  } catch (e) {
    try {
      db.exec('ROLLBACK')
    } catch {
      /* ignore */
    }
    throw e
  }
  return ftsCount(db)
}

/** 反复追平直到水位线不再前进，保证收尾时索引是完整的 */
export function drainFts(db: Db, chunk = 50_000): number {
  for (let i = 0; i < 200; i++) {
    const before = ftsCount(db)
    const after = catchUpFts(db, chunk)
    if (after === before) return after
  }
  return ftsCount(db)
}

/** 扫描结束后一次性重建全文索引。650k 条大约 2–5 秒，集中付出一次。 */
export function rebuildFts(db: Db): number {
  db.exec('BEGIN')
  try {
    db.exec('DELETE FROM files_fts')
    db.exec('INSERT INTO files_fts(rowid, name, path) SELECT id, name, path FROM files')
    db.exec('COMMIT')
  } catch (e) {
    try {
      db.exec('ROLLBACK')
    } catch {
      /* ignore */
    }
    throw e
  }
  return ftsCount(db)
}

export function ftsCount(db: Db): number {
  const r = db.prepare('SELECT COUNT(*) AS n FROM files_fts').get() as { n: number }
  return r.n
}

/**
 * 清空索引（只清元数据，绝不碰任何用户文件）。
 * 用于「换了索引范围之后，把旧范围的记录清掉」。
 */
/** 记下某些路径是隐藏/系统的，之后一律不显示 */
export function markHidden(db: Db, paths: string[]): void {
  if (paths.length === 0) return
  const stmt = db.prepare(
    'INSERT INTO hidden_paths(path, at) VALUES(?, ?) ON CONFLICT(path) DO NOTHING',
  )
  const now = Date.now()
  db.exec('BEGIN')
  try {
    for (const p of paths) stmt.run(p, now)
    db.exec('COMMIT')
  } catch {
    try {
      db.exec('ROLLBACK')
    } catch {
      /* ignore */
    }
  }
}

export function isHiddenPath(db: Db, path: string): boolean {
  const r = db.prepare('SELECT 1 AS x FROM hidden_paths WHERE path = ?').get(path) as
    | { x: number }
    | undefined
  return !!r
}

export function clearIndex(db: Db): void {
  db.exec('BEGIN')
  try {
    db.exec('DELETE FROM files_fts')
    db.exec('DELETE FROM files')
    db.exec('DELETE FROM dirs')
    db.exec('COMMIT')
  } catch (e) {
    try {
      db.exec('ROLLBACK')
    } catch {
      /* ignore */
    }
    throw e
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

export function countDirs(db: Db): number {
  const r = db.prepare('SELECT COUNT(*) AS n FROM dirs').get() as { n: number }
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

// ── 增量扫描用：目录台账 ─────────────────────────────

export function getDirMtimeMap(db: Db, parent: string): Map<string, number> {
  const rows = db.prepare('SELECT path, mtime FROM dirs WHERE parent = ?').all(parent) as {
    path: string
    mtime: number
  }[]
  const m = new Map<string, number>()
  for (const r of rows) m.set(r.path.toLowerCase(), r.mtime)
  return m
}

export function getDirMtime(db: Db, path: string): number | null {
  const r = db.prepare('SELECT mtime FROM dirs WHERE path = ?').get(path) as
    | { mtime: number }
    | undefined
  return r ? r.mtime : null
}

export function listChildDirs(db: Db, parent: string): string[] {
  const rows = db.prepare('SELECT path FROM dirs WHERE parent = ?').all(parent) as {
    path: string
  }[]
  return rows.map((r) => r.path)
}

export function upsertDir(db: Db, path: string, parent: string, mtime: number): void {
  db.prepare(
    `INSERT INTO dirs(path, parent, mtime, scanned_at) VALUES(?, ?, ?, ?)
     ON CONFLICT(path) DO UPDATE SET parent=excluded.parent, mtime=excluded.mtime,
       scanned_at=excluded.scanned_at`,
  ).run(path, parent, mtime, Date.now())
}

/** 目录内容变了：把这一层已不存在的子目录台账删掉 */
export function pruneChildDirs(db: Db, parent: string, aliveDirs: string[]): void {
  const rows = db.prepare('SELECT path FROM dirs WHERE parent = ?').all(parent) as {
    path: string
  }[]
  if (rows.length === 0) return
  const alive = new Set(aliveDirs.map((p) => p.toLowerCase()))
  const del = db.prepare('DELETE FROM dirs WHERE path = ?')
  for (const r of rows) if (!alive.has(r.path.toLowerCase())) del.run(r.path)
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

/** 老库补 scope 列（新库建表时已有；重复执行安全） */
function ensureMoveScope(db: Db): void {
  try {
    const cols = db.prepare("PRAGMA table_info(moves)").all() as { name: string }[]
    if (!cols.some((c) => c.name === 'scope')) {
      db.exec("ALTER TABLE moves ADD COLUMN scope TEXT NOT NULL DEFAULT ''")
    }
  } catch {
    /* ignore */
  }
}

export function insertMove(
  db: Db,
  m: { src: string; dst: string; name: string; size: number; sha256: string; scope?: string },
): number {
  ensureMoveScope(db)
  const r = db
    .prepare(
      `INSERT INTO moves(src_path, dst_path, name, size, sha256, created_at, undone_at, scope)
       VALUES(?, ?, ?, ?, ?, ?, NULL, ?)`,
    )
    .run(m.src, m.dst, m.name, m.size, m.sha256, Date.now(), m.scope ?? '')
  return Number(r.lastInsertRowid)
}

/**
 * 把一条账本记录标记为「已还原」。
 * 用于对账：收纳箱里已经找不到文件时，说明用户自己搬回去了或删了，
 * 不该再显示成「待还原」。
 */
export function markMoveUndone(db: Db, id: number): void {
  ensureMoveScope(db)
  db.prepare('UPDATE moves SET undone_at = ? WHERE id = ? AND undone_at IS NULL').run(Date.now(), id)
}

export function listMoves(db: Db, limit = 200, scope?: string): MoveRecord[] {
  ensureMoveScope(db)
  const rows = (
    scope
      ? db
          .prepare(
            `SELECT id, src_path, dst_path, name, size, created_at, undone_at, scope
             FROM moves WHERE scope = ? ORDER BY created_at DESC LIMIT ?`,
          )
          .all(scope, limit)
      : db
          .prepare(
            `SELECT id, src_path, dst_path, name, size, created_at, undone_at, scope
             FROM moves ORDER BY created_at DESC LIMIT ?`,
          )
          .all(limit)
  ) as any[]
  return rows.map((r) => ({
    id: r.id,
    srcPath: r.src_path,
    dstPath: r.dst_path,
    name: r.name,
    size: r.size,
    createdAt: r.created_at,
    undoneAt: r.undone_at,
    // scope 必须带出来：界面/测试要按收纳位置区分记录
    scope: r.scope ?? '',
  }))
}

export function markUndone(db: Db, id: number): void {
  db.prepare('UPDATE moves SET undone_at = ? WHERE id = ?').run(Date.now(), id)
}

/** 今天已经收纳了多少件（不含已还原的），小窗底栏用 */
export function countMovesToday(db: Db): number {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  const r = db
    .prepare('SELECT COUNT(*) AS n FROM moves WHERE created_at >= ? AND undone_at IS NULL')
    .get(d.getTime()) as { n: number } | undefined
  return r?.n ?? 0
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

/** 读取整理规则（默认：什么都整理） */
export function readRules(db: Db): OrganizeRules {
  return parseRules(getSetting(db, 'organizeRules'))
}

/** 写入整理规则 */
export function writeRules(db: Db, rules: OrganizeRules): void {
  setSetting(db, 'organizeRules', JSON.stringify(rules))
}
