import { type Db, getSetting, setSetting } from './db'

/**
 * 待办（今日待办小面板）
 *
 * 设计取舍：
 *  - 数据只存本地 SQLite，不进索引、不上传、不参与文件搜索。
 *  - 优先级用三档整数：0 普通 / 1 重要 / 2 紧急。
 *    「点一下循环切换」比让用户去下拉菜单选要快得多。
 *  - 日期只存 YYYY-MM-DD 文本：本地时区下的「哪一天」才是用户关心的，
 *    存 UTC 时间戳反而会让「今天」在跨时区/夏令时出错。
 *  - 完成后不删除，只打 done_at 标记，留在「已完成」分组里（默认折叠）。
 */

export type TodoPriority = 0 | 1 | 2

export type Todo = {
  id: number
  text: string
  priority: TodoPriority
  /** YYYY-MM-DD，空串表示「 someday / 没定日期」 */
  due: string
  doneAt: number | null
  createdAt: number
}

/** 建表（幂等） */
export function ensureTodos(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS todos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      text TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 0,
      due TEXT NOT NULL DEFAULT '',
      done_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS todos_due ON todos(due);
    CREATE INDEX IF NOT EXISTS todos_done ON todos(done_at);
  `)
}

/** 本地时区的今天，YYYY-MM-DD */
export function todayStr(d = new Date()): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function clampPriority(v: unknown): TodoPriority {
  const n = Number(v)
  return n === 2 ? 2 : n === 1 ? 1 : 0
}

/** 全部待办：未完成的按「优先级高→低、创建早→晚」排，已完成按完成时间倒序 */
export function listTodos(db: Db): Todo[] {
  ensureTodos(db)
  const rows = db
    .prepare(
      `SELECT id, text, priority, due, done_at AS doneAt, created_at AS createdAt
       FROM todos
       ORDER BY (done_at IS NULL) DESC, priority DESC, created_at ASC`,
    )
    .all() as Todo[]
  return rows
}

export function addTodo(db: Db, text: string, priority: unknown, due: string): Todo | null {
  const t = String(text ?? '').trim()
  if (!t) return null
  ensureTodos(db)
  const info = db
    .prepare('INSERT INTO todos (text, priority, due, done_at, created_at) VALUES (?, ?, ?, NULL, ?)')
    .run(t.slice(0, 500), clampPriority(priority), String(due ?? '') || todayStr(), Date.now())
  const id = Number(info.lastInsertRowid)
  return db
    .prepare(
      'SELECT id, text, priority, due, done_at AS doneAt, created_at AS createdAt FROM todos WHERE id = ?',
    )
    .get(id) as Todo
}

/** 勾选/取消完成 */
export function setTodoDone(db: Db, id: number, done: boolean): void {
  ensureTodos(db)
  db.prepare('UPDATE todos SET done_at = ? WHERE id = ?').run(done ? Date.now() : null, id)
}

export function setTodoPriority(db: Db, id: number, priority: unknown): void {
  ensureTodos(db)
  db.prepare('UPDATE todos SET priority = ? WHERE id = ?').run(clampPriority(priority), id)
}

export function setTodoText(db: Db, id: number, text: string): void {
  const t = String(text ?? '').trim()
  if (!t) return
  ensureTodos(db)
  db.prepare('UPDATE todos SET text = ? WHERE id = ?').run(t.slice(0, 500), id)
}

export function removeTodo(db: Db, id: number): void {
  ensureTodos(db)
  db.prepare('DELETE FROM todos WHERE id = ?').run(id)
}

/** 清掉已完成（超过 N 天的），避免越积越多 */
export function pruneDoneTodos(db: Db, days = 100): void {
  ensureTodos(db)
  const cutoff = Date.now() - days * 86400_000
  db.prepare('DELETE FROM todos WHERE done_at IS NOT NULL AND done_at < ?').run(cutoff)
}

/** 待办面板是否启用（设置页/托盘开关） */
export function todoEnabled(db: Db): boolean {
  return getSetting(db, 'todoEnabled') === '1'
}

export function setTodoEnabled(db: Db, on: boolean): void {
  setSetting(db, 'todoEnabled', on ? '1' : '0')
}
