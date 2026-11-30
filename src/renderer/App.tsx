import { useEffect, useState } from 'react'
import Browse from './pages/Browse'
import Organize from './pages/Organize'
import Settings from './pages/Settings'
import { useIndexState, useThemeSync, useToast } from './hooks'

type Tab = 'browse' | 'organize' | 'settings'

const TABS: { id: Tab; label: string }[] = [
  { id: 'browse', label: '浏览' },
  { id: 'organize', label: '收纳' },
  { id: 'settings', label: '设置' },
]

export default function App(): JSX.Element {
  const [tab, setTab] = useState<Tab>('browse')
  // 小窗点文件夹 → 主界面跳过去；n 递增保证同一路径也能再次触发
  const [goto, setGoto] = useState<{ path: string; n: number } | undefined>(undefined)
  const [query, setQuery] = useState('')
  const st = useIndexState()
  const { show, node } = useToast()
  useThemeSync()

  useEffect(() => {
    if (query.trim()) setTab('browse')
  }, [query])

  useEffect(() => {
    // 减少动效同样用启动快照，避免首帧先播动画再被关掉
    document.documentElement.dataset['reduce'] = window.api.boot.reduceMotion ? '1' : '0'
  }, [])

  // 自动收纳发生时给一句不打扰的提示
  useEffect(() => {
    const off = window.api.organize.onAuto(({ moved }) => {
      show(`自动收纳了 ${moved} 个文件，可在「收纳」页还原`)
    })
    return off
  }, [show])

  // 从小窗跳过来：切到「浏览」并把路径交给 Browse
  useEffect(() => {
    const off = window.api.nav.onGoto(({ path }) => {
      setTab('browse')
      setGoto((g) => ({ path, n: (g?.n ?? 0) + 1 }))
    })
    return off
  }, [])

  const openFile = async (p: string): Promise<void> => {
    const r = await window.api.open(p)
    if (!r.ok) show(r.error ?? '打不开')
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: 'var(--bg)' }}>
      <header
        className="drag-region"
        style={{
          height: 44,
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          gap: 14,
          paddingLeft: 16,
          paddingRight: 150,
          borderBottom: '1px solid var(--stroke)',
          // 搜索框要绝对居中，所以这里当定位参照
          position: 'relative',
        }}
      >
        <span style={{ fontSize: 12.5, fontWeight: 600, letterSpacing: 0.2, flexShrink: 0 }}>
          桌面工作站
        </span>

        <nav className="no-drag" style={{ display: 'flex', gap: 2, flexShrink: 0 }}>
          {TABS.map((t) => {
            const active = tab === t.id
            return (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                aria-current={active ? 'page' : undefined}
                style={{
                  fontSize: 12.5,
                  padding: '5px 11px',
                  borderRadius: 6,
                  color: active ? 'var(--text)' : 'var(--text-2)',
                  background: active ? 'var(--bg-active)' : 'transparent',
                  transition: 'background-color var(--dur-fast) var(--ease)',
                }}
              >
                {t.label}
              </button>
            )
          })}
        </nav>

        {/*
          搜索框绝对居中。
          原来是排在导航后面的一段 flex 流，左边有「桌面工作站 + 三个页签」，
          于是它整体被推到了偏左的位置（窗口 1280 宽时中心在 433，而窗口中心是 640）。
          改成相对顶栏做绝对定位、再用 translateX(-50%) 拉回自身一半宽度，
          这样无论左右两侧内容多宽，它都在窗口正中间。
        */}
        <input
          className="no-drag field"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜文件、找软件…（3 个字以上更准）"
          style={{
            position: 'absolute',
            left: '50%',
            transform: 'translateX(-50%)',
            width: 340,
            maxWidth: 'calc(100% - 480px)',
            height: 28,
            fontSize: 12.5,
          }}
          spellCheck={false}
        />

        <div style={{ flex: 1 }} />

        <StatusPill phase={st.phase} seen={st.seen} total={st.total} error={st.error} />
      </header>

      <main style={{ flex: 1, minHeight: 0, position: 'relative', overflow: 'hidden' }}>
        <div key={tab} className="page-enter" style={{ height: '100%' }}>
          {tab === 'browse' && (
          <Browse query={query} onOpen={openFile} onToast={show} goto={goto} />
        )}
          {tab === 'organize' && <Organize onToast={show} />}
          {tab === 'settings' && <Settings onToast={show} />}
        </div>
      </main>

      {node}
    </div>
  )
}

function StatusPill({
  phase,
  seen,
  total,
  error,
}: {
  phase: string
  seen: number
  total: number
  error: string | null
}): JSX.Element {
  const map: Record<string, { text: string; color: string }> = {
    idle: { text: '索引未开始', color: 'var(--text-3)' },
    scanning: { text: `扫描中 ${seen.toLocaleString()}`, color: 'var(--warning)' },
    ready: { text: `已索引 ${total.toLocaleString()} 项`, color: 'var(--success)' },
    error: { text: `索引出错`, color: 'var(--danger)' },
  }
  const s = map[phase] ?? map['idle']!
  return (
    <span
      title={error ?? s.text}
      style={{
        fontSize: 11,
        color: s.color,
        border: '1px solid var(--stroke)',
        borderRadius: 999,
        padding: '3px 9px',
        whiteSpace: 'nowrap',
        flexShrink: 0,
      }}
    >
      {s.text}
    </span>
  )
}
