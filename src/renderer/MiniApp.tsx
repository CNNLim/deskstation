import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FileRow } from '../shared/types'
import FileIcon from './components/FileIcon'
import { FolderGlyph } from './components/Glyph'
import { fmtSize } from './hooks'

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

  const inputRef = useRef<HTMLInputElement>(null)
  const headerRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const appsRef = useRef<HTMLDivElement>(null)
  const footRef = useRef<HTMLDivElement>(null)

  const load = useCallback(async (): Promise<void> => {
    const d = await window.api.mini.data(key)
    if (d.mode === 'folder') {
      setFiles(d.files ?? [])
    } else {
      setRecent(d.recent ?? [])
      setApps(d.apps ?? [])
    }
    setTodayMoved(d.todayMoved ?? 0)
    setReady(true)
  }, [key])

  useEffect(() => {
    void window.api.theme.resolved().then((r) => {
      document.documentElement.dataset['theme'] = r
    })
    const offTheme = window.api.theme.onChange(({ resolved }) => {
      document.documentElement.dataset['theme'] = resolved
    })
    void window.api.settings.get().then((s) => {
      document.documentElement.dataset['reduce'] = s.reduceMotion ? '1' : '0'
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

  // 高度自适应（主进程钳在 180–480）
  useEffect(() => {
    const t = setTimeout(() => {
      const header = headerRef.current?.offsetHeight ?? 0
      const foot = footRef.current?.offsetHeight ?? 0
      const appsH = appsRef.current?.offsetHeight ?? 0
      const listContent = listRef.current ? Math.min(listRef.current.scrollHeight, 480) : 0
      void window.api.mini.fit(key, header + foot + appsH + listContent + 4)
    }, 40)
    return () => clearTimeout(t)
  }, [list, apps, query, icons, err, key])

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

  return (
    <div className="mini-shell">
      <div className="mini-drag" ref={headerRef}>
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
              placeholder="搜文件、找软件…"
              spellCheck={false}
              autoComplete="off"
            />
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
          onClick={() => void window.api.mini.hide(key)}
          title={isFolderPanel ? '关闭这个文件夹小窗' : '收起小窗（Ctrl+Shift+D）'}
          aria-label="收起小窗"
        >
          ✕
        </button>
      </div>

      <div className="mini-list" ref={listRef} role="listbox" aria-label={isFolderPanel ? folderName : '最近动过'}>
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

      <div className="mini-foot" ref={footRef}>
        <span>
          {isFolderPanel
            ? `${files.length} 项`
            : todayMoved > 0
              ? `今天收了 ${todayMoved} 件`
              : '今天还没收东西'}
        </span>
        <span style={{ flex: 1 }} />
        <button
          onClick={() => void window.api.mini.openInMain(isFolderPanel ? folder : undefined)}
          style={{ fontSize: 11, color: 'var(--accent)', flexShrink: 0 }}
          title="打开主界面"
        >
          打开主界面
        </button>
      </div>
    </div>
  )
}
