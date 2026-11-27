import { useEffect, useState } from 'react'

type Sky = 'dawn' | 'day' | 'dusk' | 'night'
type Tab = 'browse' | 'organize' | 'settings'

function skyOf(hour: number): Sky {
  if (hour >= 5 && hour < 8) return 'dawn'
  if (hour >= 8 && hour < 17) return 'day'
  if (hour >= 17 && hour < 20) return 'dusk'
  return 'night'
}

const TABS: { id: Tab; label: string }[] = [
  { id: 'browse', label: '浏览' },
  { id: 'organize', label: '收纳' },
  { id: 'settings', label: '设置' },
]

export default function App(): JSX.Element {
  const [tab, setTab] = useState<Tab>('browse')
  const [sky, setSky] = useState<Sky>('day')

  useEffect(() => {
    const apply = (): void => setSky(skyOf(new Date().getHours()))
    apply()
    const t = window.setInterval(apply, 60_000)
    return () => window.clearInterval(t)
  }, [])

  useEffect(() => {
    document.body.dataset['sky'] = sky
  }, [sky])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* 标题栏：可拖拽，给 Win11 的系统按钮留出 138px */}
      <header
        className="drag-region"
        style={{
          height: 44,
          display: 'flex',
          alignItems: 'center',
          paddingLeft: 16,
          paddingRight: 150,
          flexShrink: 0,
        }}
      >
        <span style={{ fontSize: 13, fontWeight: 600, letterSpacing: 0.2 }}>桌面工作站</span>
        <nav className="no-drag" style={{ display: 'flex', gap: 4, marginLeft: 24 }}>
          {TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              aria-current={tab === t.id ? 'page' : undefined}
              style={{
                fontSize: 13,
                padding: '5px 12px',
                borderRadius: 6,
                color: tab === t.id ? 'var(--text)' : 'var(--text-2)',
                background: tab === t.id ? 'var(--bg-card)' : 'transparent',
                transition: 'background-color var(--dur-hover) var(--ease-standard)',
              }}
            >
              {t.label}
            </button>
          ))}
        </nav>
      </header>

      <main style={{ flex: 1, padding: '8px 16px 16px', minHeight: 0 }}>
        <section
          className="glass glass--panel"
          style={{
            height: '100%',
            padding: 28,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            alignItems: 'flex-start',
            gap: 10,
          }}
        >
          <div style={{ fontSize: 11, letterSpacing: 0.6, color: 'var(--text-2)', textTransform: 'uppercase' }}>
            桌面工作站 · V1.0
          </div>
          <div style={{ fontSize: 44, fontWeight: 200, lineHeight: 1.05 }}>还没开始索引</div>
          <div style={{ fontSize: 13, color: 'var(--text-2)', maxWidth: 520, lineHeight: 1.6 }}>
            骨架已通。下一步接索引器与搜索：把 C 盘 650,300 个条目读进本地库，
            之后你打两个字母就能直达盘里任何文件或程序。
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 6 }}>
            当前页签：{TABS.find((t) => t.id === tab)?.label}
          </div>
        </section>
      </main>
    </div>
  )
}
