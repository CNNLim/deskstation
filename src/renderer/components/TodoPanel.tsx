import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

/**
 * 今日待办面板
 *
 * 参考用户给的视频：深色半透明卡片、标题栏、一行快速输入、可折叠分组、
 * 每条左侧一个优先级色块、右侧日期。
 *
 * 交互上的几个决定：
 *  - 输入框回车即创建（默认「今天」），不弹任何对话框：随手记是最高频动作。
 *  - 优先级点一下就循环切换（普通 → 重要 → 紧急 → 普通），比下拉菜单快。
 *  - 勾选完成不删除，移到「已完成」分组，默认折叠，不干扰视线。
 *  - 双击文字可以直接改，回车保存、Esc 取消。
 *  - 分组标题可以折叠，折叠状态记在本地，下次还是这样。
 */

type Todo = {
  id: number
  text: string
  priority: 0 | 1 | 2
  due: string
  doneAt: number | null
  createdAt: number
}

const PRIORITY_COLOR = ['#0a84ff', '#f5a623', '#e5484d'] as const
const PRIORITY_LABEL = ['普通', '重要', '紧急'] as const

function todayStr(d = new Date()): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** 「今天 / 明天 / 昨天 / 09-21」这种人话 */
function humanDate(due: string): string {
  if (!due) return ''
  const today = todayStr()
  if (due === today) return '今天'
  const d = new Date(today + 'T00:00:00')
  const t = new Date(due + 'T00:00:00')
  const diff = Math.round((t.getTime() - d.getTime()) / 86400000)
  if (diff === 1) return '明天'
  if (diff === -1) return '昨天'
  return due.slice(5)
}

export default function TodoPanel({
  onToast,
  onMenu,
}: {
  onToast?: (m: string) => void
  onMenu?: (at: { x: number; y: number }) => void
}): JSX.Element {
  const [todos, setTodos] = useState<Todo[]>([])
  const [text, setText] = useState('')
  const [priority, setPriority] = useState<0 | 1 | 2>(0)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [editText, setEditText] = useState('')
  // 折叠状态：默认「已完成」收起，其余展开
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({ done: true })
  const inputRef = useRef<HTMLInputElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)

  const load = useCallback(async (): Promise<void> => {
    const list = await window.api.todo.list()
    setTodos(list)
  }, [])

  useEffect(() => {
    void load()
    // 面板是常驻小窗，定时刷新一下（跨天/别处改动也能跟上）
    const t = window.setInterval(() => void load(), 30_000)
    return () => window.clearInterval(t)
  }, [load])

  useEffect(() => {
    const h = rootRef.current?.scrollHeight ?? 0
    if (h > 0) void window.api.mini.fit('todo', h + 6)
  }, [todos, collapsed])

  const add = async (): Promise<void> => {
    const v = text.trim()
    if (!v) return
    await window.api.todo.add(v, priority, todayStr())
    setText('')
    // 保持优先级不变：连续记多条同类事项时不用重复点
    await load()
    inputRef.current?.focus()
  }

  const groups = useMemo(() => {
    const today = todayStr()
    const open = todos.filter((t) => !t.doneAt)
    const done = todos.filter((t) => !!t.doneAt)
    const overdue = open.filter((t) => t.due && t.due < today)
    const tday = open.filter((t) => t.due === today)
    const later = open.filter((t) => t.due && t.due > today)
    const someday = open.filter((t) => !t.due)
    return [
      { key: 'overdue', title: '已过期', items: overdue },
      { key: 'today', title: '今天', items: tday },
      { key: 'later', title: '以后', items: later },
      { key: 'someday', title: '未排期', items: someday },
      { key: 'done', title: '已完成', items: done },
    ].filter((g) => g.items.length > 0)
  }, [todos])

  const toggleGroup = (k: string): void => setCollapsed((c) => ({ ...c, [k]: !c[k] }))

  const cyclePriority = async (t: Todo): Promise<void> => {
    const next = ((t.priority + 1) % 3) as 0 | 1 | 2
    await window.api.todo.priority(t.id, next)
    await load()
  }

  const saveEdit = async (): Promise<void> => {
    if (editingId == null) return
    const v = editText.trim()
    if (v) await window.api.todo.text(editingId, v)
    setEditingId(null)
    await load()
  }

  const openCount = todos.filter((t) => !t.doneAt).length

  return (
    <div ref={rootRef} style={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      {/* 标题栏：和 mini 一致，右键出菜单 */}
      <div
        className="mini-drag"
        onContextMenu={(e) => {
          e.preventDefault()
          onMenu?.({ x: Math.min(e.clientX, 120), y: e.clientY })
        }}
      >
        <div
          className="mini-grip"
          title="按住这里可拖动"
          onContextMenu={(e) => {
            e.preventDefault()
            onMenu?.({ x: Math.min(e.clientX, 120), y: e.clientY })
          }}
        >
          <svg width="8" height="12" viewBox="0 0 8 12" aria-hidden>
            {[0, 4, 8].map((y) =>
              [1.5, 6].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y + 1.5} r="1.1" fill="currentColor" />),
            )}
          </svg>
        </div>
        <div className="mini-title">
          <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden style={{ flexShrink: 0 }}>
            <rect x="2.2" y="3.4" width="11.6" height="10.4" rx="2" fill="none" stroke="currentColor" strokeWidth="1.3" />
            <path d="M5 6.6h6M5 9.2h6M5 11.8h3.6" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          </svg>
          <span className="mini-title-text">今日待办</span>
          <span className="mini-title-count">{openCount}</span>
        </div>
      </div>

      {/* 快速输入：回车即建 */}
      <div style={{ padding: '6px 10px 8px', display: 'flex', alignItems: 'center', gap: 6 }}>
        <button
          className="mini-nodrag"
          onClick={() => setPriority((p) => ((p + 1) % 3) as 0 | 1 | 2)}
          title={`优先级：${PRIORITY_LABEL[priority]}（点一下切换）`}
          aria-label={`优先级 ${PRIORITY_LABEL[priority]}`}
          style={{
            width: 14,
            height: 14,
            borderRadius: 4,
            flexShrink: 0,
            background: PRIORITY_COLOR[priority],
            border: '1px solid var(--mini-stroke)',
            cursor: 'pointer',
          }}
        />
        <input
          ref={inputRef}
          className="mini-nodrag"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void add()
          }}
          placeholder="添加待办，回车即可"
          spellCheck={false}
          autoComplete="off"
          style={{
            flex: 1,
            minWidth: 0,
            fontSize: 12,
            padding: '6px 8px',
            borderRadius: 7,
            border: '1px solid var(--mini-stroke)',
            background: 'var(--mini-input)',
            color: 'inherit',
            outline: 'none',
          }}
        />
        <button
          className="mini-nodrag"
          onClick={() => void add()}
          title="添加"
          style={{
            flexShrink: 0,
            fontSize: 11.5,
            padding: '5px 9px',
            borderRadius: 7,
            border: '1px solid var(--mini-stroke)',
            background: 'var(--mini-input)',
            color: 'var(--accent)',
          }}
        >
          添加
        </button>
      </div>

      {/* 列表 */}
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '0 8px 8px' }}>
        {groups.length === 0 && (
          <div style={{ padding: '18px 8px', fontSize: 11.5, color: 'var(--text-3)', textAlign: 'center' }}>
            今天还没有待办，上面输入框写一条吧
          </div>
        )}
        {groups.map((g) => {
          const isDone = g.key === 'done'
          const isCollapsed = !!collapsed[g.key]
          return (
            <div key={g.key} style={{ marginTop: 6 }}>
              <button
                className="mini-nodrag"
                onClick={() => toggleGroup(g.key)}
                aria-expanded={!isCollapsed}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 5,
                  width: '100%',
                  padding: '4px 4px',
                  fontSize: 10.5,
                  color: 'var(--text-3)',
                  textAlign: 'left',
                }}
              >
                <span style={{ width: 8, display: 'inline-block' }}>{isCollapsed ? '▸' : '▾'}</span>
                <span>{g.title}</span>
                <span style={{ marginLeft: 2, opacity: 0.75 }}>{g.items.length}</span>
              </button>

              {!isCollapsed &&
                g.items.map((t) => (
                  <div
                    key={t.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 7,
                      padding: '5px 6px',
                      borderRadius: 7,
                    }}
                  >
                    {/* 勾选 */}
                    <button
                      className="mini-nodrag"
                      onClick={async () => {
                        await window.api.todo.done(t.id, !t.doneAt)
                        await load()
                      }}
                      title={t.doneAt ? '标记为未完成' : '标记为完成'}
                      aria-label={t.doneAt ? '标记为未完成' : '标记为完成'}
                      style={{
                        width: 13,
                        height: 13,
                        flexShrink: 0,
                        borderRadius: 4,
                        border: `1.5px solid ${isDone ? 'var(--text-3)' : PRIORITY_COLOR[t.priority]}`,
                        background: isDone ? 'var(--text-3)' : 'transparent',
                        cursor: 'pointer',
                      }}
                    />
                    {/* 优先级色点：点一下循环切换 */}
                    {!isDone && (
                      <button
                        className="mini-nodrag"
                        onClick={() => void cyclePriority(t)}
                        title={`优先级：${PRIORITY_LABEL[t.priority]}（点一下切换）`}
                        aria-label={`优先级 ${PRIORITY_LABEL[t.priority]}`}
                        style={{
                          width: 6,
                          height: 6,
                          flexShrink: 0,
                          borderRadius: 3,
                          background: PRIORITY_COLOR[t.priority],
                          cursor: 'pointer',
                        }}
                      />
                    )}
                    {/* 文字：双击可改 */}
                    {editingId === t.id ? (
                      <input
                        className="mini-nodrag"
                        value={editText}
                        autoFocus
                        onChange={(e) => setEditText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void saveEdit()
                          if (e.key === 'Escape') setEditingId(null)
                        }}
                        onBlur={() => void saveEdit()}
                        style={{
                          flex: 1,
                          minWidth: 0,
                          fontSize: 12,
                          padding: '2px 5px',
                          borderRadius: 5,
                          border: '1px solid var(--accent)',
                          background: 'var(--mini-input)',
                          color: 'inherit',
                          outline: 'none',
                        }}
                      />
                    ) : (
                      <span
                        onDoubleClick={() => {
                          setEditingId(t.id)
                          setEditText(t.text)
                        }}
                        title="双击可修改"
                        style={{
                          flex: 1,
                          minWidth: 0,
                          fontSize: 12,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          textDecoration: isDone ? 'line-through' : 'none',
                          color: isDone ? 'var(--text-3)' : 'inherit',
                          cursor: 'text',
                        }}
                      >
                        {t.text}
                      </span>
                    )}
                    <span style={{ fontSize: 9.5, color: 'var(--text-3)', flexShrink: 0 }}>
                      {humanDate(t.due)}
                    </span>
                    <button
                      className="mini-nodrag"
                      onClick={async () => {
                        await window.api.todo.remove(t.id)
                        await load()
                        onToast?.('已删除')
                      }}
                      title="删除这条"
                      aria-label="删除这条"
                      style={{
                        flexShrink: 0,
                        fontSize: 11,
                        color: 'var(--text-3)',
                        padding: '0 2px',
                      }}
                    >
                      ✕
                    </button>
                  </div>
                ))}
            </div>
          )
        })}
      </div>
    </div>
  )
}
