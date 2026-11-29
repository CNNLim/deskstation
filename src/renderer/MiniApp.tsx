import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { FileRow } from '../shared/types'
import FileIcon from './components/FileIcon'
import { FolderGlyph } from './components/Glyph'
import { useDismissMenu } from './components/useDismissMenu'
import { fmtSize, seedIcons } from './hooks'

type Params = { key: string; folder: string }

function readParams(): Params {
  const q = new URLSearchParams(window.location.search)
  return { key: q.get('key') ?? '', folder: q.get('folder') ?? '' }
}

export default function Mini(): JSX.Element {
  const { key, folder } = useMemo(readParams, [])
  const isFolderPanel = !!folder

  const [recent, setRecent] = useState<FileRow[]>([])
  const [apps, setApps] = useState<FileRow[]>([])
  const [files, setFiles] = useState<FileRow[]>([])
  const [todayMoved, setTodayMoved] = useState(0)
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<FileRow[]>([])
  const [searchOpen, setSearchOpen] = useState(false)
  const [icons, setIcons] = useState<Record<string, string>>({})
  const [active, setActive] = useState(0)
  const [ready, setReady] = useState(false)
  const [err, setErr] = useState('')
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  // 「总在最上方」当前状态（右键菜单里切换）
  const [onTop, setOnTop] = useState(true)

  const inputRef = useRef<HTMLInputElement>(null)
  const headerRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const appsRef = useRef<HTMLDivElement>(null)
  const footRef = useRef<HTMLDivElement>(null)

  const load = useCallback(async (): Promise<void> => {
    const d = await window.api.mini.data(key)
    if (d.mode === 'folder') {
      seedIcons(d.icons)
      setFiles(d.files ?? [])
    } else {
      setRecent(d.recent ?? [])
      setApps(d.apps ?? [])
    }
    setTodayMoved(d.todayMoved ?? 0)
    setUserSized(!!d.userSized)
    setReady(true)
  }, [key])

  useEffect(() => {
    // 主题用启动快照立即就位，避免首帧浅色再跳深色
    document.documentElement.dataset['theme'] = window.api.boot.theme
    document.documentElement.dataset['reduce'] = window.api.boot.reduceMotion ? '1' : '0'
    const offTheme = window.api.theme.onChange(({ resolved }) => {
      document.documentElement.dataset['theme'] = resolved
    })
    void load()
    const offFs = window.api.fs.onChange(() => void load())
    const onFocus = (): void => void load()
    window.addEventListener('focus', onFocus)
    return () => {
      offTheme()
      offFs()
      window.removeEventListener('focus', onFocus)
    }
  }, [load])

  // 搜索（仅默认面板、且展开时）
  useEffect(() => {
    const q = query.trim()
    if (!q) {
      setHits([])
      setActive(0)
      return
    }
    let alive = true
    const t = setTimeout(() => {
      void window.api.search(q).then((r) => {
        if (!alive) return
        setHits(r.slice(0, 8))
        setActive(0)
      })
    }, 60)
    return () => {
      alive = false
      clearTimeout(t)
    }
  }, [query])

  useEffect(() => {
    if (searchOpen) inputRef.current?.focus()
  }, [searchOpen])

  const list = isFolderPanel
    ? files
    : query.trim()
      ? hits
      : recent

  // 图标：列表 + 常用软件，两处都请求（否则软件图标会退化成字母徽章）
  useEffect(() => {
    const paths = [
      ...list.filter((f) => !f.isDir).map((f) => f.path),
      ...apps.map((a) => a.path),
    ]
    const uniq = [...new Set(paths)].filter((p) => !icons[p])
    if (uniq.length === 0) return
    let alive = true
    void window.api.icons(uniq, 'normal').then((m) => {
      if (alive && Object.keys(m).length > 0) setIcons((old) => ({ ...old, ...m }))
    })
    return () => {
      alive = false
    }
  }, [list, apps, icons])

  // 高度自适应：只在「用户没手动调过大小」且仅首次加载时贴合一次。
  // 之后再变内容也不改窗口大小（内容超出就在列表里滚动），
  // 否则用户自己拖好的尺寸会被每次刷新强行改回去。
  const fittedRef = useRef(false)
  const [userSized, setUserSized] = useState(false)
  const [fitNonce, setFitNonce] = useState(0)
  useEffect(() => {
    if (fittedRef.current || userSized || !ready) return
    const t = setTimeout(() => {
      const header = headerRef.current?.offsetHeight ?? 0
      const foot = footRef.current?.offsetHeight ?? 0
      const appsH = appsRef.current?.offsetHeight ?? 0
      const listContent = listRef.current ? Math.min(listRef.current.scrollHeight, 480) : 0
      void window.api.mini.fit(key, header + foot + appsH + listContent + 4)
      fittedRef.current = true
    }, 60)
    return () => clearTimeout(t)
  }, [ready, userSized, key, fitNonce])

  const openItem = async (f: FileRow): Promise<void> => {
    setErr('')
    if (f.isDir) {
      await window.api.mini.openInMain(f.path)
      return
    }
    const r = await window.api.open(f.path)
    if (!r.ok) setErr(r.error ?? '打不开这个文件')
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Escape') {
      if (query) {
        setQuery('')
        return
      }
      setSearchOpen(false)
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((i) => Math.min(i + 1, list.length - 1))
      return
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((i) => Math.max(i - 1, 0))
      return
    }
    if (e.key === 'Enter') {
      const pick = list[active]
      if (pick) void openItem(pick)
    }
  }

  const folderName = folder.split('\\').filter(Boolean).slice(-1)[0] || folder

  // 顶部右键菜单：不放底栏，调整项都收在这里（统一走 useDismissMenu）
  useDismissMenu(menu, useCallback(() => setMenu(null), []))

  // 每次打开菜单都重新读一次，保证显示的是真实状态
  useEffect(() => {
    if (!menu) return
    void window.api.mini.onTop(key).then((v) => setOnTop(!!v))
  }, [menu, key])

  const menuItem = (label: string, onClick: () => void): JSX.Element => (
    <button
      role="menuitem"
      onClick={(e) => {
        e.stopPropagation()
        setMenu(null)
        onClick()
      }}
      style={{
        display: 'block',
        width: '100%',
        textAlign: 'left',
        padding: '6px 10px',
        borderRadius: 6,
        fontSize: 12,
        color: 'var(--text)',
      }}
      onMouseEnter={(e) => {
        e.currentTarget.style.background = 'var(--mini-hover)'
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.background = 'transparent'
      }}
    >
      {label}
    </button>
  )

  return (
    <div className="mini-shell">
      <div
        className="mini-drag"
        ref={headerRef}
        onContextMenu={(e) => {
          e.preventDefault()
          setMenu({ x: Math.min(e.clientX, 120), y: e.clientY })
        }}
      >
        {/* 拖拽把手：只有这里能拖窗口，其余区域正常接收鼠标事件 */}
        <div
          className="mini-grip"
          title="按住这里可拖动小窗"
          onContextMenu={(e) => {
            e.preventDefault()
            setMenu({ x: Math.min(e.clientX, 120), y: e.clientY })
          }}
        >
          <svg width="8" height="12" viewBox="0 0 8 12" aria-hidden>
            {[0, 4, 8].map((y) =>
              [1.5, 6].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y + 1.5} r="1.1" fill="currentColor" />),
            )}
          </svg>
        </div>
        {isFolderPanel ? (
          <div className="mini-title" title={folder}>
            <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden style={{ flexShrink: 0 }}>
              <path
                d="M1.5 4.2c0-.6.5-1.1 1.1-1.1h3l1.3 1.5h6.5c.6 0 1.1.5 1.1 1.1v5.6c0 .6-.5 1.1-1.1 1.1H2.6c-.6 0-1.1-.5-1.1-1.1V4.2z"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinejoin="round"
              />
            </svg>
            <span className="mini-title-text">{folderName}</span>
            <span className="mini-title-count">{files.length}</span>
          </div>
        ) : searchOpen ? (
          <div className="mini-search">
            <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden style={{ flexShrink: 0 }}>
              <circle cx="7" cy="7" r="4.6" fill="none" stroke="currentColor" strokeWidth="1.6" />
              <path d="M10.4 10.4L14 14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onKeyDown}
              onBlur={() => {
                // 不搜的时候自动缩回搜索图标（之前只在按 Esc 时才收，失焦就一直挂着）
                // 用 setTimeout 让「点结果行」的 click 先执行完再收，否则会点不动
                window.setTimeout(() => {
                  if (!query.trim()) setSearchOpen(false)
                }, 120)
              }}
              placeholder="搜文件、找软件…"
              spellCheck={false}
              autoComplete="off"
            />
            {query && (
              <button
                className="mini-nodrag mini-iconbtn"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setQuery('')
                  inputRef.current?.focus()
                }}
                title="清空"
                aria-label="清空搜索"
              >
                ✕
              </button>
            )}
          </div>
        ) : (
          <div className="mini-title">
            <span className="mini-title-text">最近动过</span>
          </div>
        )}

        {!isFolderPanel && !searchOpen && (
          <button
            className="mini-nodrag mini-iconbtn"
            onClick={() => setSearchOpen(true)}
            title="搜索（默认收起）"
            aria-label="搜索"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden>
              <circle cx="7" cy="7" r="4.6" fill="none" stroke="currentColor" strokeWidth="1.6" />
              <path d="M10.4 10.4L14 14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        )}

        <button
          className="mini-nodrag mini-iconbtn"
          onClick={async () => {
            if (isFolderPanel && folder) {
              // 关掉文件夹小窗 = 取消钉住，下次启动不再自动弹出
              await window.api.mini.unpin(folder)
            }
            await window.api.mini.hide(key)
          }}
          title={isFolderPanel ? '关闭这个文件夹小窗' : '收起小窗（Ctrl+Shift+D）'}
          aria-label="收起小窗"
        >
          ✕
        </button>
      </div>

      <div
        className="mini-list"
        ref={listRef}
        role="listbox"
        aria-label={isFolderPanel ? folderName : '最近动过'}
        onContextMenu={(e) => {
          e.preventDefault()
          setMenu({ x: Math.min(e.clientX, 120), y: e.clientY })
        }}
      >
        {!isFolderPanel && !query.trim() && list.length > 0 && <div className="mini-sub">最近动过</div>}

        {ready && list.length === 0 && (
          <div style={{ padding: '14px 12px', fontSize: 11.5, color: 'var(--text-3)', lineHeight: 1.7 }}>
            {isFolderPanel
              ? '这个文件夹是空的。'
              : query.trim()
                ? '没有匹配的文件'
                : '桌面还是空的。往桌面扔个文件试试。'}
          </div>
        )}

        {err && <div style={{ padding: '6px 12px 8px', fontSize: 10.5, color: 'var(--danger)' }}>{err}</div>}

        {list.map((f, i) => (
          <button
            key={f.path}
            className="mini-row"
            role="option"
            aria-selected={i === active}
            onMouseEnter={() => setActive(i)}
            onClick={() => void openItem(f)}
            title={`${f.name}\n${f.parent}`}
            style={i === active ? { background: 'var(--mini-hover)' } : undefined}
          >
            {f.isDir ? (
              <FolderGlyph size={16} />
            ) : (
              <FileIcon url={icons[f.path]} ext={f.ext} isDir={false} size={16} />
            )}
            <span className="mini-row-name">{f.name}</span>
            <span style={{ fontSize: 9.5, color: 'var(--text-3)', flexShrink: 0 }}>
              {f.isDir ? '' : fmtSize(f.size)}
            </span>
          </button>
        ))}
      </div>

      {!isFolderPanel && !query.trim() && apps.length > 0 && (
        <div className="mini-apps" ref={appsRef}>
          {apps.slice(0, 6).map((a) => (
            <button key={a.path} className="mini-app" onClick={() => void openItem(a)} title={a.name}>
              <FileIcon url={icons[a.path]} ext={a.ext} isDir={false} size={22} />
              <span>{a.name.replace(/\.lnk$/i, '')}</span>
            </button>
          ))}
        </div>
      )}

      {/* 底栏只给默认面板：文件夹小窗不需要「打开主界面」，调整项都在顶部右键菜单里 */}
      {!isFolderPanel && (
        <div className="mini-foot" ref={footRef}>
          <span>{todayMoved > 0 ? `今天收了 ${todayMoved} 件` : '今天还没收东西'}</span>
          <span style={{ flex: 1 }} />
          <button
            onClick={() => void window.api.mini.openInMain()}
            style={{ fontSize: 11, color: 'var(--accent)', flexShrink: 0 }}
            title="打开主界面"
          >
            打开主界面
          </button>
        </div>
      )}

      {/* 顶部右键菜单：挂到 body 上渲染，避免被 .mini-shell 的 overflow:hidden 裁掉 */}
      {menu &&
        createPortal(
          (() => {
            /**
             * 菜单必须完整落在窗口内：小窗可能只有 300 多高，
             * 按项数估算高度并把 top 夹住，否则下面的项会被挤出窗口点不到。
             *
             * 这里的项数必须和下面真正渲染的项**一一对应**：
             * 之前是硬编码的数字，加了一项之后估算少一行，
             * 最后一项就被挤出视口点不到了（真被这样坑过）。
             * 现在显式列出，加项时一眼能看到要同步改。
             */
            const itemList = [
              true, // 打开主界面
              isFolderPanel, // 在资源管理器中打开
              isFolderPanel, // 复制文件夹路径
              isFolderPanel, // 取消钉住
              true, // 大小适应内容
              true, // 总在最上方
              true, // 位置复位
              true, // 关闭/收起
            ]
            const itemCount = itemList.filter(Boolean).length
            const estH = itemCount * 29 + 8
            const vh = window.innerHeight
            const vw = window.innerWidth
            return (
              <div
                role="menu"
                onClick={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
                onContextMenu={(e) => e.preventDefault()}
                style={{
                  position: 'fixed',
                  left: Math.max(4, Math.min(menu.x, vw - 176)),
                  top: Math.max(4, Math.min(menu.y, Math.max(4, vh - estH - 4))),
                  zIndex: 9999,
                  minWidth: 168,
                  maxHeight: vh - 8,
                  overflowY: 'auto',
                  padding: 4,
                  borderRadius: 8,
                  border: '1px solid var(--mini-stroke)',
                  background: 'var(--mini-bg)',
                  backdropFilter: 'blur(24px)',
                  boxShadow: '0 6px 24px rgba(0,0,0,0.35)',
                }}
              >
            {menuItem('打开主界面', () => void window.api.mini.openInMain(isFolderPanel ? folder : undefined))}
            {isFolderPanel && menuItem('在资源管理器中打开', () => void window.api.mini.reveal(folder))}
            {isFolderPanel && menuItem('复制文件夹路径', () => void window.api.copyText(folder))}
            {isFolderPanel && menuItem('取消钉住', () => void window.api.mini.unpin(folder))}
            {menuItem('大小适应内容', () => {
              void window.api.mini.fitContent(key).then(() => {
                // 清掉「手动调过」标记并立即重新贴合一次
                fittedRef.current = false
                setUserSized(false)
                setFitNonce((n) => n + 1)
              })
            })}
            {menuItem(
              (onTop ? '✓ ' : '') + '总在最上方（不被其他窗口盖住）',
              () => {
                const next = !onTop
                setOnTop(next)
                void window.api.mini.setOnTop(key, next)
              },
            )}
            {menuItem('位置复位', () => void window.api.mini.resetPos(key))}
            {isFolderPanel
              ? menuItem('关闭这个小窗', () => void window.api.mini.close(folder))
              : menuItem('收起小窗', () => void window.api.mini.hide(key))}
              </div>
            )
          })(),
          document.body,
        )}
    </div>
  )
}
