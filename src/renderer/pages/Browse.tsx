import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FileRow, SearchHit, ViewMode, IconSize } from '../../shared/types'
import ExtBadge from '../components/ExtBadge'
import { Glyph } from '../components/Glyph'
import { useList, fmtSize, fmtDate } from '../hooks'

type Props = {
  query: string
  onOpen: (p: string) => void
  onToast: (m: string) => void
}

/** 一次最多渲染多少项。超过就提示用搜索，避免超大目录把界面拖死 */
const ROW_CAP = 600

const GRID: Record<IconSize, { min: number; glyph: number; lines: number; font: number; showMeta: boolean }> = {
  sm: { min: 94, glyph: 28, lines: 2, font: 10.5, showMeta: false },
  md: { min: 126, glyph: 44, lines: 4, font: 11, showMeta: true },
  lg: { min: 170, glyph: 64, lines: 4, font: 12, showMeta: true },
}

const VIEWS: { id: ViewMode; label: string; hint: string }[] = [
  { id: 'list', label: '列表', hint: '一行一个，显示大小和日期' },
  { id: 'compact', label: '紧凑', hint: '单行小字，一屏放更多' },
  { id: 'icon', label: '图标', hint: '像资源管理器那样按图标排布' },
]

export default function Browse({ query, onOpen, onToast }: Props): JSX.Element {
  const [paths, setPaths] = useState<{ desktop: string; inbox: string } | null>(null)
  const [stack, setStack] = useState<string[]>([])
  const [selected, setSelected] = useState<number>(-1)
  const [view, setView] = useState<ViewMode>('list')
  const [iconSize, setIconSize] = useState<IconSize>('md')
  const [collapsed, setCollapsed] = useState(false)
  // 用 ref 记住当前值：更新函数里不能放副作用，否则持久化会写错/重复写
  const collapsedRef = useRef(false)

  useEffect(() => {
    void window.api.paths().then((p) => {
      setPaths(p)
      setStack([p.desktop])
    })
    void window.api.settings.get().then((s) => {
      setView(s.viewMode ?? 'list')
      setIconSize(s.iconSize ?? 'md')
      const c = !!s.sidebarCollapsed
      collapsedRef.current = c
      setCollapsed(c)
    })
  }, [])

  const toggleSidebar = useCallback((): void => {
    const next = !collapsedRef.current
    collapsedRef.current = next
    setCollapsed(next)
    void window.api.settings.set('sidebarCollapsed', next)
  }, [])

  // Ctrl+B 收放位置栏，和编辑器里的习惯一致
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault()
        void toggleSidebar()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [toggleSidebar])

  const parent = stack.length > 0 ? stack[stack.length - 1] : null
  const { items, loading, error, refresh } = useList(query.trim() ? null : (parent ?? null), query)

  // 监测到目录变化时自动刷新当前视图（事件已由主进程合并，不会刷屏）
  useEffect(() => {
    const off = window.api.fs.onChange(() => refresh())
    return off
  }, [refresh])

  const locations = useMemo(() => {
    if (!paths) return []
    return [
      { label: '桌面', path: paths.desktop },
      { label: '收纳箱', path: paths.inbox },
      { label: '文献库 C:\\File', path: 'C:\\File' },
      { label: '下载', path: 'C:\\Users\\<用户名>\\Downloads' },
      { label: 'C 盘根目录', path: 'C:\\' },
    ]
  }, [paths])

  useEffect(() => setSelected(-1), [items.length, query, parent, view])

  const changeView = async (v: ViewMode): Promise<void> => {
    setView(v)
    await window.api.settings.set('viewMode', v)
  }
  const changeSize = async (s: IconSize): Promise<void> => {
    setIconSize(s)
    await window.api.settings.set('iconSize', s)
  }

  const handleClick = async (it: FileRow | SearchHit): Promise<void> => {
    if (it.isDir) {
      setStack((s) => [...s, it.path])
      return
    }
    const r = await window.api.open(it.path)
    if (!r.ok) onToast(r.error ?? '打不开这个文件')
  }

  const back = (): void => setStack((s) => (s.length > 1 ? s.slice(0, -1) : s))

  const shown = items.slice(0, ROW_CAP)
  const g = GRID[iconSize]

  return (
    <div style={{ display: 'flex', height: '100%', minHeight: 0 }}>
      {/* 位置树：可收起，宽度做过渡动画 */}
      <aside
        aria-hidden={collapsed}
        style={{
          width: collapsed ? 0 : 210,
          flexShrink: 0,
          borderRightStyle: 'solid',
          borderRightWidth: collapsed ? 0 : 1,
          borderRightColor: collapsed ? 'transparent' : 'var(--stroke)',
          overflow: 'hidden',
          transition:
            'width var(--dur-slow) var(--ease), border-color var(--dur-slow) var(--ease)',
          pointerEvents: collapsed ? 'none' : 'auto',
        }}
      >
        {/* 内层固定宽度，避免动画过程中文字重排导致抖动 */}
        <div
          style={{
            width: 210,
            padding: '10px 8px',
            height: '100%',
            overflowY: 'auto',
            opacity: collapsed ? 0 : 1,
            transform: collapsed ? 'translateX(-8px)' : 'none',
            transition: 'opacity var(--dur-base) var(--ease), transform var(--dur-base) var(--ease)',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '4px 8px 8px',
            }}
          >
            <span style={{ fontSize: 11, color: 'var(--text-3)', letterSpacing: 0.4 }}>位置</span>
            <span style={{ fontSize: 10, color: 'var(--text-3)' }}>Ctrl+B</span>
          </div>
          {locations.map((l) => {
            const active = parent === l.path
            return (
              <button
                key={l.path}
                onClick={() => setStack([l.path])}
                title={l.path}
                tabIndex={collapsed ? -1 : 0}
                style={{
                  display: 'block',
                  width: '100%',
                  textAlign: 'left',
                  padding: '7px 8px',
                  borderRadius: 6,
                  fontSize: 12.5,
                  color: active ? 'var(--text)' : 'var(--text-2)',
                  background: active ? 'var(--bg-active)' : 'transparent',
                  marginBottom: 1,
                }}
              >
                {l.label}
              </button>
            )
          })}
        </div>
      </aside>

      {/* 主区 */}
      <section style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '8px 14px',
            borderBottom: '1px solid var(--stroke)',
            flexShrink: 0,
          }}
        >
          <button
            className="btn"
            onClick={() => void toggleSidebar()}
            title={collapsed ? '展开位置栏（Ctrl+B）' : '收起位置栏（Ctrl+B）'}
            aria-label={collapsed ? '展开位置栏' : '收起位置栏'}
            aria-expanded={!collapsed}
            style={{ width: 30, padding: 0, justifyContent: 'center', flexShrink: 0 }}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 16 16"
              aria-hidden
              style={{
                transform: collapsed ? 'rotate(0deg)' : 'rotate(180deg)',
                transition: 'transform var(--dur-slow) var(--ease)',
              }}
            >
              <path
                d="M6 3.5L10.5 8L6 12.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>

          <button className="btn" onClick={back} disabled={stack.length <= 1} title="返回上级">
            ←
          </button>
          <div
            className="mono"
            style={{
              fontSize: 11.5,
              color: 'var(--text-2)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              flex: 1,
            }}
          >
            {query.trim() ? `搜索：${query.trim()}` : parent ?? '—'}
          </div>

          {/* 视图切换 */}
          <div
            style={{
              display: 'inline-flex',
              padding: 2,
              gap: 1,
              borderRadius: 7,
              background: 'var(--bg-sub)',
              border: '1px solid var(--stroke)',
            }}
          >
            {VIEWS.map((v) => {
              const active = view === v.id
              return (
                <button
                  key={v.id}
                  onClick={() => void changeView(v.id)}
                  title={v.hint}
                  aria-pressed={active}
                  style={{
                    padding: '3px 9px',
                    borderRadius: 5,
                    fontSize: 11.5,
                    color: active ? 'var(--text)' : 'var(--text-2)',
                    background: active ? 'var(--bg-card)' : 'transparent',
                    boxShadow: active ? 'var(--shadow-sm)' : 'none',
                    transition: 'background-color var(--dur-fast) var(--ease)',
                  }}
                >
                  {v.label}
                </button>
              )
            })}
          </div>

          {/* 图标尺寸（只在图标视图出现） */}
          {view === 'icon' && (
            <div style={{ display: 'inline-flex', gap: 1, padding: 2, borderRadius: 7, background: 'var(--bg-sub)', border: '1px solid var(--stroke)' }}>
              {(['sm', 'md', 'lg'] as IconSize[]).map((s) => {
                const active = iconSize === s
                const label = s === 'sm' ? '小' : s === 'md' ? '中' : '大'
                return (
                  <button
                    key={s}
                    onClick={() => void changeSize(s)}
                    aria-pressed={active}
                    title={`${label}图标`}
                    style={{
                      padding: '3px 8px',
                      borderRadius: 5,
                      fontSize: 11.5,
                      color: active ? 'var(--text)' : 'var(--text-2)',
                      background: active ? 'var(--bg-card)' : 'transparent',
                      boxShadow: active ? 'var(--shadow-sm)' : 'none',
                    }}
                  >
                    {label}
                  </button>
                )
              })}
            </div>
          )}

          <button className="btn" onClick={refresh}>
            刷新
          </button>
          <span style={{ fontSize: 11.5, color: 'var(--text-3)', whiteSpace: 'nowrap' }}>
            {items.length} 项
          </span>
        </div>

        <div className="scroll-area" style={{ flex: 1, padding: view === 'icon' ? 12 : 8 }}>
          {loading && <Skeleton grid={view === 'icon'} />}

          {!loading && error && (
            <Empty title="读取失败" desc={error} action={{ label: '重试', onClick: refresh }} />
          )}

          {!loading && !error && items.length === 0 && (
            <Empty
              title={query.trim() ? '没有匹配的文件' : '这个文件夹是空的'}
              desc={
                query.trim()
                  ? '换个关键词试试。1–2 个字走模糊匹配，3 个字以上走全文索引，都可以搜。'
                  : '索引里还没有这个目录的内容。可能尚未扫描到，或该目录不可访问。'
              }
            />
          )}

          {/* 图标视图 */}
          {!loading && !error && view === 'icon' && items.length > 0 && (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: `repeat(auto-fill, minmax(${g.min}px, 1fr))`,
                gap: 6,
              }}
            >
              {shown.map((it, i) => (
                <button
                  key={it.path}
                  onClick={() => void handleClick(it)}
                  onMouseEnter={() => setSelected(i)}
                  onMouseLeave={() => setSelected(-1)}
                  title={it.path}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: 6,
                    padding: '10px 6px 8px',
                    borderRadius: 8,
                    border: '1px solid transparent',
                    background: selected === i ? 'var(--bg-card-hover)' : 'transparent',
                    textAlign: 'center',
                    minWidth: 0,
                  }}
                >
                  <Glyph ext={it.ext} isDir={it.isDir} size={g.glyph} />
                  <div
                    style={{
                      fontSize: g.font,
                      lineHeight: 1.35,
                      width: '100%',
                      height: Math.round(g.font * 1.35 * g.lines),
                      overflow: 'hidden',
                      display: '-webkit-box',
                      WebkitLineClamp: g.lines,
                      WebkitBoxOrient: 'vertical',
                      overflowWrap: 'anywhere',
                      color: 'var(--text)',
                    }}
                  >
                    {it.name}
                  </div>
                  {g.showMeta && (
                    <div style={{ fontSize: 10, color: 'var(--text-3)' }}>
                      {it.isDir ? '文件夹' : fmtSize(it.size)}
                    </div>
                  )}
                </button>
              ))}
            </div>
          )}

          {/* 列表 / 紧凑视图 */}
          {!loading && !error && view !== 'icon' && (
            <div>
              {view === 'list' && (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '26px 1fr 92px 104px',
                    gap: 12,
                    padding: '0 12px 6px',
                    fontSize: 10.5,
                    color: 'var(--text-3)',
                  }}
                >
                  <span />
                  <span>名称</span>
                  <span style={{ textAlign: 'right' }}>大小</span>
                  <span style={{ textAlign: 'right' }}>修改日期</span>
                </div>
              )}
              {shown.map((it, i) => {
                const compact = view === 'compact'
                return (
                  <div
                    key={it.path}
                    className="list-row"
                    onClick={() => void handleClick(it)}
                    onMouseEnter={() => setSelected(i)}
                    onMouseLeave={() => setSelected(-1)}
                    title={it.path}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: compact ? '22px 1fr 84px 90px' : '26px 1fr 92px 104px',
                      alignItems: 'center',
                      gap: compact ? 8 : 12,
                      padding: compact ? '4px 12px' : '9px 12px',
                      borderRadius: 8,
                      cursor: 'pointer',
                      border: '1px solid transparent',
                      borderColor: selected === i ? 'var(--stroke)' : 'transparent',
                      background: selected === i ? 'var(--bg-card-hover)' : 'transparent',
                    }}
                  >
                    <ExtBadge ext={it.ext} isDir={it.isDir} size={compact ? 18 : 26} />
                    <div style={{ minWidth: 0 }}>
                      <div
                        style={{
                          fontSize: compact ? 12 : 13,
                          lineHeight: 1.35,
                          overflow: 'hidden',
                          display: '-webkit-box',
                          WebkitLineClamp: compact ? 1 : 2,
                          WebkitBoxOrient: 'vertical',
                          wordBreak: 'break-all',
                        }}
                      >
                        {it.name}
                      </div>
                      {!compact && (
                        <div
                          className="mono"
                          style={{
                            fontSize: 10.5,
                            color: 'var(--text-3)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            marginTop: 2,
                          }}
                        >
                          {it.parent}
                        </div>
                      )}
                    </div>
                    <span style={{ fontSize: 11, color: 'var(--text-3)', textAlign: 'right' }}>
                      {it.isDir ? '文件夹' : fmtSize(it.size)}
                    </span>
                    <span style={{ fontSize: 11, color: 'var(--text-3)', textAlign: 'right' }}>
                      {fmtDate(it.mtime)}
                    </span>
                  </div>
                )
              })}
            </div>
          )}

          {!loading && !error && items.length > ROW_CAP && (
            <div style={{ padding: '12px 14px', fontSize: 11.5, color: 'var(--text-3)' }}>
              只显示前 {ROW_CAP} 项（共 {items.length} 项）。用顶部搜索框缩小范围会更快。
            </div>
          )}
        </div>
      </section>
    </div>
  )
}

function Skeleton({ grid }: { grid: boolean }): JSX.Element {
  if (grid) {
    return (
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(116px, 1fr))', gap: 6 }}>
        {Array.from({ length: 18 }).map((_, i) => (
          <div
            key={i}
            style={{ height: 108, borderRadius: 8, background: 'var(--bg-sub)', opacity: 0.85 - i * 0.03 }}
          />
        ))}
      </div>
    )
  }
  return (
    <div style={{ padding: 8 }}>
      {Array.from({ length: 8 }).map((_, i) => (
        <div
          key={i}
          style={{
            height: 44,
            marginBottom: 6,
            borderRadius: 8,
            background: 'var(--bg-sub)',
            opacity: 0.8 - i * 0.06,
          }}
        />
      ))}
    </div>
  )
}

export function Empty({
  title,
  desc,
  action,
}: {
  title: string
  desc: string
  action?: { label: string; onClick: () => void }
}): JSX.Element {
  return (
    <div
      style={{
        height: '100%',
        minHeight: 240,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        padding: 24,
        textAlign: 'center',
      }}
    >
      <div style={{ fontSize: 15, fontWeight: 500 }}>{title}</div>
      <div style={{ fontSize: 12.5, color: 'var(--text-2)', maxWidth: 420, lineHeight: 1.65 }}>{desc}</div>
      {action && (
        <button className="btn" style={{ marginTop: 6 }} onClick={action.onClick}>
          {action.label}
        </button>
      )}
    </div>
  )
}
