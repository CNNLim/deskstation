import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useDismissMenu } from './useDismissMenu'

/**
 * 今日待办面板
 *
 * 参考用户给的视频：深色半透明卡片、标题栏、一行快速输入、可折叠分组、
 * 每条左侧一个优先级色块、右侧日期。
 *
 * 交互决定：
 *  - 输入框回车即创建（默认「今天」），不弹任何对话框：随手记是最高频动作。
 *  - 优先级：左键点一下循环切换（快），右键弹出三色菜单直接选（准）。
 *    两种都留 —— 熟手用左键连点，想精确指定时用右键。
 *  - 标题栏右上角有快捷按钮：钉住（总在最上方）、贴靠、收起。
 *    参考视频里就是这排小图标，用户明确要求「有个钉住的快捷键」。
 *  - 勾选完成不删除，移到「已完成」分组，默认折叠，不干扰视线。
 *  - 双击文字可以直接改，回车保存、Esc 取消。
 *  - 所有动效都走 --dur-* 令牌，并在「减少动效」开启时自动关掉。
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
const PRIORITY_HINT = ['普通（蓝）', '重要（橙）', '紧急（红）'] as const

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
  panelKey = 'todo',
  onToast,
  onMenu,
}: {
  panelKey?: string
  onToast?: (m: string) => void
  onMenu?: (at: { x: number; y: number } | null) => void
}): JSX.Element {
  const [todos, setTodos] = useState<Todo[]>([])
  const [text, setText] = useState('')
  const [priority, setPriority] = useState<0 | 1 | 2>(0)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [editText, setEditText] = useState('')
  // 折叠状态：默认「已完成」收起，其余展开
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({ done: true })
  // 标题栏快捷状态：钉住 = 不自动收起（和「总在最上方」是两件事）
  const [pinned, setPinned] = useState(false)
  // 优先级右键菜单：给哪一条、弹在哪
  const [colorMenu, setColorMenu] = useState<{ id: number; x: number; y: number } | null>(null)
  // 颜色菜单的最终位置：先渲染再量高度，放不下就往上翻（之前会被窗口底部截断）
  const colorMenuRef = useRef<HTMLDivElement>(null)
  const [colorPos, setColorPos] = useState<{ left: number; top: number } | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  // 刚添加的那条，用来播「出现」动画
  const [justAdded, setJustAdded] = useState<number | null>(null)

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

  // 读「钉住」的真实状态；主进程改过（开收纳会自动取消钉住）也要跟上
  useEffect(() => {
    void window.api.mini.pinOpen(panelKey).then((v) => setPinned(!!v))
    const off = window.api.mini.onPinChanged((p) => {
      if (p && typeof p.key === 'string' && p.key !== panelKey) return
      setPinned(!!p?.pinned)
    })
    return off
  }, [panelKey])

  // 内容一变就报高度：待办面板是常驻小窗，条数会增减，
  // 只在小窗首次渲染时贴合一次会导致后面越加越挤。
  useEffect(() => {
    const h = rootRef.current?.scrollHeight ?? 0
    if (h > 0) void window.api.mini.fit(panelKey, h + 6)
  }, [todos, collapsed, panelKey])

  useDismissMenu(
    colorMenu,
    useCallback(() => {
      setColorMenu(null)
      setColorPos(null)
    }, []),
  )

  /**
   * 颜色菜单定位：按**实测高度**夹进窗口。
   * 之前只做了「top 不超过 innerHeight - 96」这种粗估，
   * 菜单实际比 96 高，于是最下面「紧急（红）」被窗口底边切掉。
   * 现在放不下就整体往上翻，保证三项都看得见。
   */
  useLayoutEffect(() => {
    const el = colorMenuRef.current
    if (!el) {
      setColorPos(null)
      return
    }
    if (!colorMenu) return
    const vh = window.innerHeight
    const vw = window.innerWidth
    const h = el.offsetHeight
    const w = el.offsetWidth
    let left = Math.max(4, Math.min(colorMenu.x, vw - w - 4))
    let top = colorMenu.y
    if (top + h > vh - 4) {
      // 下面放不下 → 翻到锚点上方
      top = colorMenu.y - h - 4
    }
    top = Math.max(4, Math.min(top, Math.max(4, vh - h - 4)))
    setColorPos({ left, top })
  }, [colorMenu])

  const add = async (): Promise<void> => {
    const v = text.trim()
    if (!v) return
    await window.api.todo.add(v, priority, todayStr())
    setText('')
    await load()
    // 找到刚加的那条播动画（最新的未完成、文本相同）
    const after = await window.api.todo.list()
    const mine = after.find((t) => !t.doneAt && t.text === v)
    if (mine) {
      setJustAdded(mine.id)
      window.setTimeout(() => setJustAdded(null), 400)
    }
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

  const setPriorityOf = async (id: number, p: 0 | 1 | 2): Promise<void> => {
    await window.api.todo.priority(id, p)
    setColorMenu(null)
    await load()
  }

  const saveEdit = async (): Promise<void> => {
    if (editingId == null) return
    const v = editText.trim()
    if (v) await window.api.todo.text(editingId, v)
    setEditingId(null)
    await load()
  }

  const togglePinned = async (): Promise<void> => {
    const next = !pinned
    setPinned(next)
    await window.api.mini.setPinOpen(panelKey, next)
    onToast?.(next ? '已钉住：不会再自动收起' : '已取消钉住：鼠标移开会自动收起')
  }

  const openCount = todos.filter((t) => !t.doneAt).length

  /** 标题栏小圆按钮，参考视频里右上角那排 */
  const iconBtn = (
    label: string,
    title: string,
    active: boolean,
    onClick: () => void,
    glyph: JSX.Element,
  ): JSX.Element => (
    <button
      className="mini-nodrag todo-iconbtn"
      aria-label={label}
      aria-pressed={active}
      title={title}
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
      style={{
        width: 20,
        height: 20,
        borderRadius: 5,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        color: active ? 'var(--accent)' : 'var(--text-3)',
        background: active ? 'color-mix(in srgb, var(--accent) 16%, transparent)' : 'transparent',
        flexShrink: 0,
      }}
    >
      {glyph}
    </button>
  )

  return (
    <div ref={rootRef} style={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      {/* 标题栏：左边标题，右边钉住 / 收起；右键出完整菜单 */}
      <div
        className="mini-drag"
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          onMenu?.({ x: e.clientX, y: e.clientY })
        }}
      >
        <div
          className="mini-grip"
          title="按住这里可拖动"
          onContextMenu={(e) => {
            e.preventDefault()
            e.stopPropagation()
            onMenu?.({ x: e.clientX, y: e.clientY })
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
        <span style={{ flex: 1 }} />
        {/* 钉住：用户明确要求的快捷按钮 */}
        {iconBtn(
          pinned ? '取消钉住' : '钉住（不自动收起）',
          pinned ? '已钉住：不会再自动收起（点击取消）' : '钉住：让待办一直留在桌面上',
          pinned,
          () => void togglePinned(),
          <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden>
            <path
              d="M6.2 1.8h3.6l-.5 3.4 2 1.9v1.3H4.7V7.1l2-1.9z"
              fill={pinned ? 'currentColor' : 'none'}
              stroke="currentColor"
              strokeWidth="1.2"
              strokeLinejoin="round"
            />
            <path d="M8 8.6v5.6" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          </svg>,
        )}
        {/* 收起：和参考视频右上角的 × 一致 */}
        {iconBtn(
          '收起待办',
          '收起（托盘或设置里可以再叫回来）',
          false,
          () => void window.api.mini.hide(panelKey),
          <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden>
            <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          </svg>,
        )}
      </div>

      {/* 快速输入：回车即建 */}
      <div style={{ padding: '6px 10px 8px', display: 'flex', alignItems: 'center', gap: 6 }}>
        <button
          className="mini-nodrag todo-dot"
          onClick={() => setPriority((p) => ((p + 1) % 3) as 0 | 1 | 2)}
          data-item-menu="1"
          onContextMenu={(e) => {
            e.preventDefault()
            e.stopPropagation()
            // 新建时的颜色：右键直接选
            const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
            onMenu?.(null) // 先关掉窗口级菜单，避免两个菜单叠在一起
            setColorMenu({ id: -1, x: rect.left, y: rect.bottom + 2 })
          }}
          title={`优先级：${PRIORITY_HINT[priority]}（左键循环 / 右键选择）`}
          aria-label={`新建优先级 ${PRIORITY_LABEL[priority]}`}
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
                className="mini-nodrag todo-group"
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
                <span
                  className="todo-caret"
                  style={{
                    width: 8,
                    display: 'inline-block',
                    transform: isCollapsed ? 'rotate(0deg)' : 'rotate(90deg)',
                  }}
                >
                  ▸
                </span>
                <span>{g.title}</span>
                <span style={{ marginLeft: 2, opacity: 0.75 }}>{g.items.length}</span>
              </button>

              {!isCollapsed &&
                g.items.map((t) => (
                  <div
                    key={t.id}
                    className={'todo-row' + (justAdded === t.id ? ' todo-row--new' : '')}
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
                      className="mini-nodrag todo-check"
                      onClick={async () => {
                        await window.api.todo.done(t.id, !t.doneAt)
                        await load()
                      }}
                      title={t.doneAt ? '标记为未完成' : '标记为完成'}
                      aria-label={t.doneAt ? '标记为未完成' : '标记为完成'}
                      aria-pressed={!!t.doneAt}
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
                    {/* 优先级色点：左键循环 / 右键选颜色 */}
                    {!isDone && (
                      <button
                        className="mini-nodrag todo-dot"
                        onClick={() => void cyclePriority(t)}
                        data-item-menu="1"
                        onContextMenu={(e) => {
                          e.preventDefault()
                          e.stopPropagation()
                          onMenu?.(null) // 同上：开颜色菜单前先关窗口菜单
                          setColorMenu({ id: t.id, x: e.clientX, y: e.clientY })
                        }}
                        title={`优先级：${PRIORITY_HINT[t.priority]}（左键循环 / 右键选择）`}
                        aria-label={`优先级 ${PRIORITY_LABEL[t.priority]}`}
                        style={{
                          width: 7,
                          height: 7,
                          flexShrink: 0,
                          borderRadius: 4,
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
                      className="mini-nodrag todo-del"
                      onClick={async () => {
                        await window.api.todo.remove(t.id)
                        await load()
                        onToast?.('已删除')
                      }}
                      title="删除这条"
                      aria-label="删除这条"
                      style={{ flexShrink: 0, fontSize: 11, color: 'var(--text-3)', padding: '0 2px' }}
                    >
                      ✕
                    </button>
                  </div>
                ))}
            </div>
          )
        })}
      </div>

      {/* 优先级颜色菜单：右键色点弹出 */}
      {colorMenu && (
        <div
          ref={colorMenuRef}
          role="menu"
          className="todo-colormenu"
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            left: colorPos?.left ?? colorMenu.x,
            top: colorPos?.top ?? colorMenu.y,
            maxHeight: 'calc(100vh - 8px)',
            overflowY: 'auto',
            zIndex: 9999,
            minWidth: 120,
            padding: 4,
            borderRadius: 8,
            border: '1px solid var(--mini-stroke)',
            background: 'var(--mini-bg)',
            backdropFilter: 'blur(24px)',
            boxShadow: '0 6px 24px rgba(0,0,0,0.35)',
          }}
        >
          {([0, 1, 2] as const).map((p) =>
            colorMenu.id === -1 ? (
              <button
                key={p}
                role="menuitem"
                className="todo-menuitem"
                onClick={() => {
                  setPriority(p)
                  setColorMenu(null)
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  width: '100%',
                  textAlign: 'left',
                  padding: '6px 9px',
                  borderRadius: 6,
                  fontSize: 12,
                  color: 'var(--text)',
                }}
              >
                <span style={{ width: 9, height: 9, borderRadius: 3, background: PRIORITY_COLOR[p] }} />
                <span>{PRIORITY_HINT[p]}</span>
                {priority === p && <span style={{ marginLeft: 'auto', color: 'var(--accent)' }}>✓</span>}
              </button>
            ) : (
              <button
                key={p}
                role="menuitem"
                className="todo-menuitem"
                onClick={() => void setPriorityOf(colorMenu.id, p)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  width: '100%',
                  textAlign: 'left',
                  padding: '6px 9px',
                  borderRadius: 6,
                  fontSize: 12,
                  color: 'var(--text)',
                }}
              >
                <span style={{ width: 9, height: 9, borderRadius: 3, background: PRIORITY_COLOR[p] }} />
                <span>{PRIORITY_HINT[p]}</span>
              </button>
            ),
          )}
        </div>
      )}
    </div>
  )
}
