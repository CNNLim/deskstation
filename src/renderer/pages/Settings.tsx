import { useEffect, useState } from 'react'
import type { AppSettings } from '../../shared/types'
import type { IndexState } from '../../shared/types'
import { fmtSize, useIndexState } from '../hooks'

type Props = { onToast: (m: string) => void }

const THEMES: { id: 'light' | 'dark' | 'system'; label: string }[] = [
  { id: 'light', label: '浅色' },
  { id: 'dark', label: '深色' },
  { id: 'system', label: '跟随系统' },
]

export default function Settings({ onToast }: Props): JSX.Element {
  const [s, setS] = useState<AppSettings | null>(null)
  const [paths, setPaths] = useState<{ desktop: string; dataDir: string; inbox: string } | null>(null)
  const [count, setCount] = useState<number>(0)
  const st: IndexState = useIndexState()

  const load = async (): Promise<void> => {
    const [settings, p, c] = await Promise.all([
      window.api.settings.get(),
      window.api.paths(),
      window.api.index.count(),
    ])
    setS(settings)
    setPaths(p)
    setCount(c)
  }

  useEffect(() => {
    void load()
  }, [])

  useEffect(() => {
    void window.api.index.count().then(setCount)
  }, [st.phase, st.seen])

  const setTheme = async (v: 'light' | 'dark' | 'system'): Promise<void> => {
    await window.api.theme.set(v)
    setS((old) => (old ? { ...old, theme: v } : old))
    onToast(`主题：${THEMES.find((t) => t.id === v)?.label}`)
  }

  if (!s) return <div style={{ padding: 24, color: 'var(--text-2)' }}>读取设置…</div>

  return (
    <div style={{ height: '100%', overflowY: 'auto', padding: '8px 20px 28px' }}>
      <Row label="外观" desc="纯白 / 纯黑，切换立即生效，不需要重启">
        <Segmented
          value={s.theme}
          options={THEMES}
          onChange={(v) => void setTheme(v as 'light' | 'dark' | 'system')}
        />
      </Row>

      <Row label="减少动效" desc="关掉所有过渡动画，适合对闪烁敏感的眼睛">
        <Toggle
          on={s.reduceMotion}
          onChange={async (v) => {
            await window.api.settings.set('reduceMotion', v)
            document.documentElement.dataset['reduce'] = v ? '1' : '0'
            setS({ ...s, reduceMotion: v })
          }}
        />
      </Row>

      <Row label="索引范围" desc="默认整盘 C:，系统目录只记录不深入">
        <div className="mono" style={{ fontSize: 12, color: 'var(--text-2)' }}>
          {s.indexScope}
        </div>
      </Row>

      <Row
        label="索引状态"
        desc={
          st.phase === 'scanning'
            ? `正在扫描，已看过 ${st.seen.toLocaleString()} 项，可以边扫边搜`
            : st.phase === 'ready'
              ? `已完成，共 ${st.total.toLocaleString()} 项`
              : st.phase === 'error'
                ? `出错：${st.error ?? ''}`
                : '尚未开始'
        }
      >
        <div style={{ textAlign: 'right' }}>
          <div style={{ fontSize: 13, marginBottom: 6 }}>{count.toLocaleString()} 条已入库</div>
          <button className="btn" onClick={() => void window.api.index.start().then(() => onToast('已开始重新索引'))}>
            重新索引
          </button>
        </div>
      </Row>

      <Row label="收纳模式" desc="影子模式只出清单不动手；自动模式才会真的搬">
        <Segmented
          value={s.organizeMode}
          options={[
            { id: 'shadow', label: '影子（只列清单）' },
            { id: 'auto', label: '自动' },
          ]}
          onChange={async (v) => {
            await window.api.settings.set('organizeMode', v)
            setS({ ...s, organizeMode: v as 'shadow' | 'auto' })
          }}
        />
      </Row>

      <div style={{ marginTop: 18, padding: 14, border: '1px solid var(--stroke)', borderRadius: 10 }}>
        <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 8 }}>三层分离 · 卸载不会带走你的东西</div>
        {[
          ['你的文件（永不随卸载删除）', paths?.dataDir ?? '—'],
          ['收纳箱', paths?.inbox ?? '—'],
          ['桌面（唯一允许写入的用户目录）', paths?.desktop ?? '—'],
          ['程序本体（卸载只删这层）', '%LOCALAPPDATA%\\Programs\\DeskStation'],
        ].map(([k, v]) => (
          <div
            key={k}
            style={{ display: 'flex', gap: 10, fontSize: 11.5, padding: '4px 0', color: 'var(--text-2)' }}
          >
            <span style={{ width: 260, flexShrink: 0 }}>{k}</span>
            <span className="mono" style={{ wordBreak: 'break-all' }}>{v}</span>
          </div>
        ))}
      </div>

      <div style={{ marginTop: 14, fontSize: 11.5, color: 'var(--text-3)', lineHeight: 1.8 }}>
        桌面管理工作站 0.1.0 · 零联网 · 不收集任何数据 · 索引库 {fmtSize(0)} 之外的元数据全部留在本机
      </div>
    </div>
  )
}

function Row({
  label,
  desc,
  children,
}: {
  label: string
  desc: string
  children: React.ReactNode
}): JSX.Element {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 20,
        padding: '14px 0',
        borderBottom: '1px solid var(--stroke)',
      }}
    >
      <div style={{ width: 240, flexShrink: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 500 }}>{label}</div>
        <div style={{ fontSize: 11.5, color: 'var(--text-2)', marginTop: 3, lineHeight: 1.6 }}>{desc}</div>
      </div>
      <div style={{ flex: 1, display: 'flex', justifyContent: 'flex-end' }}>{children}</div>
    </div>
  )
}

function Segmented({
  value,
  options,
  onChange,
}: {
  value: string
  options: { id: string; label: string }[]
  onChange: (v: string) => void
}): JSX.Element {
  return (
    <div
      style={{
        display: 'inline-flex',
        padding: 3,
        gap: 2,
        borderRadius: 8,
        background: 'var(--bg-sub)',
        border: '1px solid var(--stroke)',
      }}
    >
      {options.map((o) => {
        const active = o.id === value
        return (
          <button
            key={o.id}
            onClick={() => onChange(o.id)}
            aria-pressed={active}
            style={{
              padding: '5px 12px',
              borderRadius: 6,
              fontSize: 12.5,
              color: active ? 'var(--text)' : 'var(--text-2)',
              background: active ? 'var(--bg-card)' : 'transparent',
              boxShadow: active ? 'var(--shadow-sm)' : 'none',
              transition: 'background-color var(--dur-fast) var(--ease)',
            }}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}

function Toggle({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }): JSX.Element {
  return (
    <button
      role="switch"
      aria-checked={on}
      onClick={() => onChange(!on)}
      style={{
        width: 42,
        height: 24,
        borderRadius: 999,
        background: on ? 'var(--accent)' : 'var(--bg-active)',
        border: '1px solid var(--stroke)',
        position: 'relative',
        transition: 'background-color var(--dur-fast) var(--ease)',
      }}
    >
      <span
        style={{
          position: 'absolute',
          top: 2,
          left: on ? 20 : 2,
          width: 18,
          height: 18,
          borderRadius: 999,
          background: '#fff',
          boxShadow: '0 1px 2px rgba(0,0,0,0.25)',
          transition: 'left var(--dur-base) var(--ease)',
        }}
      />
    </button>
  )
}
