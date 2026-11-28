import { useCallback, useEffect, useRef, useState } from 'react'
import type { FileRow } from '../shared/types'
import FileIcon from './components/FileIcon'
import { fmtSize } from './hooks'

type MiniData = {
  recent: FileRow[]
  apps: FileRow[]
  todayMoved: number
}

export default function Mini(): JSX.Element {
  const [data, setData] = useState<MiniData>({ recent: [], apps: [], todayMoved: 0 })
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<FileRow[]>([])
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
    const d = await window.api.mini.data()
    setData(d)
    setReady(true)
  }, [])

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
    // 桌面 / 收纳箱有变化就刷新
    const offFs = window.api.fs.onChange(() => void load())
    // 窗口被唤起时刷新，并把光标放到搜索框（点击后才聚焦，不主动抢）
    const onFocus = (): void => {
      void load()
    }
    window.addEventListener('focus', onFocus)
    return () => {
      offTheme()
      offFs()
      window.removeEventListener('focus', onFocus)
    }
  }, [load])

  // 搜索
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

  const list = query.trim() ? hits : data.recent

  // 取图标：列表里的文件 + 常用软件，两处都要，否则软件图标会退化成扩展名徽章
  useEffect(() => {
    const paths = [
      ...list.filter((f) => !f.isDir).map((f) => f.path),
      ...data.apps.map((a) => a.path),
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
  }, [list, data.apps, icons])

  const openItem = async (f: FileRow): Promise<void> => {
    setErr('')
    if (f.isDir) {
      await window.api.mini.openInMain(f.path)
      return
    }
    const r = await window.api.open(f.path)
    if (!r.ok) setErr(r.error ?? '打不开这个文件')
  }

  // 高度自适应：按实际内容算，窗口自己长高/缩矮（上限 480 由主进程钳制）
  useEffect(() => {
    const t = setTimeout(() => {
      const header = headerRef.current?.offsetHeight ?? 0
      const foot = footRef.current?.offsetHeight ?? 0
      const apps = appsRef.current?.offsetHeight ?? 0
      const listEl = listRef.current
      // scrollHeight 是内容真实高度；被外层压扁时用它才准
      const listContent = listEl ? Math.min(listEl.scrollHeight, 480) : 0
      const want = header + foot + apps + listContent + 4
      void window.api.mini.fit(want)
    }, 40)
    return () => clearTimeout(t)
  }, [data, hits, query, icons, err])

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Escape') {
      if (query) {
        setQuery('')
        return
      }
      void window.api.mini.hide()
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

  return (
    <div className="mini-shell">
      {/* 顶栏：可拖动 + 搜索 */}
      <div className="mini-drag" ref={headerRef}>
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
        <button
          className="mini-nodrag"
          onClick={() => void window.api.mini.hide()}
          title="收起小窗（Ctrl+Shift+D）"
          aria-label="收起小窗"
          style={{
            width: 22,
            height: 22,
            borderRadius: 6,
            color: 'var(--text-3)',
            fontSize: 13,
            flexShrink: 0,
            lineHeight: 1,
          }}
        >
          ✕
        </button>
      </div>

      {/* 列表 */}
      <div className="mini-list" ref={listRef} role="listbox" aria-label={query.trim() ? '搜索结果' : '最近动过'}>
        {!query.trim() && list.length > 0 && <div className="mini-sub">最近动过</div>}

        {ready && list.length === 0 && (
          <div style={{ padding: '14px 12px', fontSize: 11.5, color: 'var(--text-3)', lineHeight: 1.7 }}>
            {query.trim() ? '没有匹配的文件' : '桌面还是空的。往桌面扔个文件试试。'}
          </div>
        )}

        {err && (
          <div style={{ padding: '6px 12px 8px', fontSize: 10.5, color: 'var(--danger)' }}>{err}</div>
        )}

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
            <FileIcon url={icons[f.path]} ext={f.ext} isDir={f.isDir} size={16} />
            <span className="mini-row-name">{f.name}</span>
            <span style={{ fontSize: 9.5, color: 'var(--text-3)', flexShrink: 0 }}>
              {f.isDir ? '' : fmtSize(f.size)}
            </span>
          </button>
        ))}
      </div>

      {/* 常用软件：桌面上的快捷方式 */}
      {!query.trim() && data.apps.length > 0 && (
        <div className="mini-apps" ref={appsRef}>
          {data.apps.slice(0, 6).map((a) => (
            <button
              key={a.path}
              className="mini-app"
              onClick={() => void openItem(a)}
              title={a.name}
            >
              <FileIcon url={icons[a.path]} ext={a.ext} isDir={false} size={22} />
              <span>{a.name.replace(/\.lnk$/i, '')}</span>
            </button>
          ))}
        </div>
      )}

      {/* 底栏 */}
      <div className="mini-foot" ref={footRef}>
        <span>
          {data.todayMoved > 0 ? `今天收了 ${data.todayMoved} 件` : '今天还没收东西'}
        </span>
        <span style={{ flex: 1 }} />
        <button
          onClick={() => void window.api.mini.openInMain()}
          style={{ fontSize: 11, color: 'var(--accent)', flexShrink: 0 }}
          title="打开主界面"
        >
          打开主界面
        </button>
      </div>
    </div>
  )
}
