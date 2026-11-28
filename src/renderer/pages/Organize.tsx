import { useCallback, useEffect, useState } from 'react'
import type { MoveRecord, OrganizeCandidate } from '../../shared/types'
import ExtBadge from '../components/ExtBadge'
import FileIcon from '../components/FileIcon'
import { fmtDate, fmtSize, useFileIcons, seedIcons } from '../hooks'
import { docCategory } from '../../shared/types'
import type { FileRow } from '../../shared/types'
import { Empty } from './Browse'

type Props = { onToast: (m: string) => void }

export default function Organize({ onToast }: Props): JSX.Element {
  const [cands, setCands] = useState<OrganizeCandidate[]>([])
  const [moves, setMoves] = useState<MoveRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [inbox, setInbox] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [c, m, p] = await Promise.all([
        window.api.organize.candidates(),
        window.api.organize.list(),
        window.api.paths(),
      ])
      setCands(c)
      setMoves(m)
      setInbox(p.inbox)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const movable = cands.filter((c) => c.decision === 'move')
  const candIcons = useFileIcons(cands.slice(0, 120).map((c) => c.path), 'normal')

  const [apps, setApps] = useState<FileRow[]>([])
  const [appIcons, setAppIcons] = useState<Record<string, string>>({})

  useEffect(() => {
    let alive = true
    void window.api.apps.list().then((res) => {
      if (!alive) return
      seedIcons(res.icons)
      setApps(res.apps)
      setAppIcons(res.icons)
    })
    return () => {
      alive = false
    }
  }, [])

  const doApply = async (): Promise<void> => {
    if (movable.length === 0) {
      onToast('没有可搬的文件')
      return
    }
    setBusy(true)
    try {
      const r = await window.api.organize.apply(movable.map((c) => c.path))
      onToast(
        r.moved > 0
          ? `收纳了 ${r.moved} 个${r.failed ? `，${r.failed} 个失败` : ''}`
          : `一个都没搬动${r.failed ? `（${r.failed} 个失败）` : ''}`,
      )
      await load()
    } finally {
      setBusy(false)
    }
  }

  const doUndo = async (id: number): Promise<void> => {
    const r = await window.api.organize.undo(id)
    onToast(r.ok ? '已还原到桌面' : (r.error ?? '还原失败'))
    await load()
  }

  return (
    <div style={{ display: 'flex', height: '100%', minHeight: 0 }}>
      {/* 左：桌面清单 */}
      <section
        style={{
          flex: 1,
          minWidth: 0,
          display: 'flex',
          flexDirection: 'column',
          borderRight: '1px solid var(--stroke)',
        }}
      >
        <header
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '10px 14px',
            borderBottom: '1px solid var(--stroke)',
          }}
        >
          <strong style={{ fontSize: 13 }}>桌面上现在有什么</strong>
          <span style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
            共 {cands.length} 项 · 可收纳 {movable.length} 项
          </span>
          <div style={{ flex: 1 }} />
          <button className="btn" onClick={() => void load()} disabled={busy || loading}>
            重新检查
          </button>
          <button className="btn btn--primary" onClick={() => void doApply()} disabled={busy || movable.length === 0}>
            {busy ? '正在搬…' : `收纳这 ${movable.length} 个`}
          </button>
        </header>

        <div style={{ flex: 1, overflowY: 'auto', padding: 8 }}>
          {/* 软件与游戏：桌面 + 收纳箱里的快捷方式，一键启动 */}
          <div
            style={{
              border: '1px solid var(--stroke)',
              borderRadius: 10,
              padding: '10px 12px',
              marginBottom: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: apps.length ? 8 : 0 }}>
              <strong style={{ fontSize: 12.5 }}>软件与游戏</strong>
              <span style={{ fontSize: 11, color: 'var(--text-3)' }}>
                {apps.length > 0 ? `${apps.length} 个 · 点一下直接启动` : '桌面或收纳箱里还没有快捷方式'}
              </span>
            </div>
            {apps.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {apps.map((a) => (
                  <button
                    key={a.path}
                    onClick={async () => {
                      const r = await window.api.open(a.path)
                      if (!r.ok) onToast(r.error ?? '打不开这个程序')
                    }}
                    title={`${a.name}\n${a.target ?? a.path}`}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '5px 9px',
                      borderRadius: 8,
                      border: '1px solid var(--stroke)',
                      background: 'var(--bg-card)',
                      fontSize: 11.5,
                      maxWidth: 190,
                      minWidth: 0,
                    }}
                  >
                    <FileIcon url={appIcons[a.path]} ext={a.ext} isDir={false} size={18} />
                    <span
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {a.name.replace(/\.(lnk|url)$/i, '')}
                    </span>
                    {docCategory(a.ext, a.name, a.target) === 'game' && (
                      <span style={{ fontSize: 9.5, color: 'var(--text-3)', flexShrink: 0 }}>游戏</span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>

          {loading && <div style={{ padding: 24, color: 'var(--text-2)', fontSize: 12.5 }}>正在读取桌面…</div>}

          {!loading && cands.length === 0 && (
            <Empty title="桌面上没有东西" desc="这个文件夹是空的，没什么可整理的。" />
          )}

          {!loading &&
            cands.map((c) => (
              <div
                key={c.path}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '24px 1fr auto',
                  gap: 10,
                  alignItems: 'center',
                  padding: '8px 10px',
                  borderRadius: 8,
                }}
                title={c.path}
              >
                <FileIcon url={candIcons[c.path]} ext={c.ext} isDir={false} size={24} />
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 12.5, wordBreak: 'break-all' }}>{c.name}</div>
                  <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 2 }}>
                    {fmtSize(c.size)} · {c.reason}
                  </div>
                </div>
                <span
                  style={{
                    fontSize: 11,
                    padding: '2px 8px',
                    borderRadius: 999,
                    border: '1px solid var(--stroke)',
                    color: c.decision === 'move' ? 'var(--success)' : 'var(--text-3)',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {c.decision === 'move' ? '将收纳' : '保留'}
                </span>
              </div>
            ))}
        </div>

        <footer
          style={{
            padding: '8px 14px',
            borderTop: '1px solid var(--stroke)',
            fontSize: 11,
            color: 'var(--text-3)',
          }}
        >
          收纳箱：<span className="mono">{inbox || '—'}</span>
        </footer>
      </section>

      {/* 右：账本 */}
      <section style={{ width: 380, flexShrink: 0, display: 'flex', flexDirection: 'column' }}>
        <header style={{ padding: '10px 14px', borderBottom: '1px solid var(--stroke)' }}>
          <strong style={{ fontSize: 13 }}>搬运账本</strong>
          <span style={{ fontSize: 11.5, color: 'var(--text-3)', marginLeft: 8 }}>{moves.length} 条</span>
        </header>
        <div style={{ flex: 1, overflowY: 'auto', padding: 8 }}>
          {moves.length === 0 && (
            <div style={{ padding: 20, fontSize: 12.5, color: 'var(--text-2)', lineHeight: 1.7 }}>
              还没有搬过任何文件。左边的清单里，凡是标「将收纳」的都能搬，标「保留」的不会被碰。
            </div>
          )}
          {moves.map((m) => (
            <div
              key={m.id}
              style={{
                padding: '8px 10px',
                borderRadius: 8,
                marginBottom: 4,
                background: m.undoneAt ? 'transparent' : 'var(--bg-sub)',
                opacity: m.undoneAt ? 0.55 : 1,
              }}
            >
              <div style={{ fontSize: 12.5, wordBreak: 'break-all' }}>{m.name}</div>
              <div style={{ fontSize: 10.5, color: 'var(--text-3)', marginTop: 3 }}>
                {fmtDate(m.createdAt)} · {fmtSize(m.size)}
                {m.undoneAt ? ' · 已还原' : ''}
              </div>
              <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                <button
                  className="btn"
                  style={{ height: 24, fontSize: 11.5, padding: '0 9px' }}
                  disabled={!!m.undoneAt}
                  onClick={() => void doUndo(m.id)}
                >
                  还原
                </button>
                <button
                  className="btn"
                  style={{ height: 24, fontSize: 11.5, padding: '0 9px' }}
                  onClick={() => void window.api.reveal(m.dstPath)}
                >
                  在收纳箱中显示
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  )
}
