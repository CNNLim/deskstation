import { useCallback, useEffect, useState } from 'react'
import type { MoveRecord, OrganizeCandidate, OrganizeRules } from '../../shared/types'
import { DEFAULT_RULES } from '../../shared/types'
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
  const [undoAllArmed, setUndoAllArmed] = useState(false)
  const [undoAllBusy, setUndoAllBusy] = useState(false)
  const pendingCount = moves.filter((m) => !m.undoneAt).length

  // 二次确认：5 秒内不再点就自动撤销，避免误触
  useEffect(() => {
    if (!undoAllArmed) return
    const t = setTimeout(() => setUndoAllArmed(false), 5000)
    return () => clearTimeout(t)
  }, [undoAllArmed])

  const doUndoAll = async (): Promise<void> => {
    if (!undoAllArmed) {
      setUndoAllArmed(true)
      return
    }
    setUndoAllArmed(false)
    setUndoAllBusy(true)
    try {
      const r = await window.api.organize.undoAll()
      if (r.restored > 0) {
        onToast(`已还原 ${r.restored} 个文件`)
      }
      if (r.failed > 0) {
        const first = r.skipped[0]
        onToast(`${r.restored} 个已还原，${r.failed} 个跳过：${first?.name ?? ''} ${first?.reason ?? ''}`)
      }
      if (r.restored === 0 && r.failed === 0) {
        onToast('没有需要还原的记录')
      }
      await load()
    } catch (e) {
      onToast('还原失败：' + String(e).slice(0, 60))
    } finally {
      setUndoAllBusy(false)
    }
  }
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [inbox, setInbox] = useState('')
  // 收纳区域：桌面 + 用户自己加的文件夹
  const [areas, setAreas] = useState<{ path: string; name: string; isDesktop: boolean }[]>([])
  const [activeArea, setActiveArea] = useState('')
  const [rules, setRules] = useState<OrganizeRules>(DEFAULT_RULES)
  const [rulesOpen, setRulesOpen] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [areaState, m, p, r] = await Promise.all([
        window.api.areas.list(),
        window.api.organize.list(),
        window.api.paths(),
        window.api.organize.getRules(),
      ])
      setAreas(areaState.areas)
      setInbox(p.inbox)
      setRules({ ...DEFAULT_RULES, ...r })
      // 当前区域：没选过就用桌面
      const cur = activeArea || p.desktop
      const target = areaState.areas.some((a) => a.path === cur) ? cur : p.desktop
      setActiveArea(target)
      setCands(await window.api.areas.candidates(target))
      setMoves(m)
    } finally {
      setLoading(false)
    }
  }, [activeArea])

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
      const r = await window.api.areas.apply(activeArea, movable.map((c) => c.path))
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
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      {/* 收纳区域：桌面 + 自己加的文件夹，都在这条上切换 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '9px 14px',
          borderBottom: '1px solid var(--stroke)',
          flexWrap: 'wrap',
          flexShrink: 0,
        }}
      >
        <strong style={{ fontSize: 12.5 }}>收纳区域</strong>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {areas.map((a) => {
            const active = a.path === activeArea
            return (
              <div key={a.path} style={{ display: 'inline-flex', alignItems: 'center' }}>
                <button
                  className="btn"
                  onClick={() => setActiveArea(a.path)}
                  title={a.path}
                  style={
                    active
                      ? { borderColor: 'var(--accent)', color: 'var(--accent)', fontWeight: 600 }
                      : undefined
                  }
                >
                  {a.isDesktop ? '桌面' : a.name}
                </button>
                {!a.isDesktop && (
                  <button
                    className="btn"
                    title="从这个列表移除（不会删除文件夹，也不会动里面的文件）"
                    style={{ marginLeft: 2, padding: '0 6px', color: 'var(--text-3)' }}
                    onClick={async () => {
                      await window.api.areas.remove(a.path)
                      if (activeArea === a.path) setActiveArea('')
                      await load()
                    }}
                  >
                    ×
                  </button>
                )}
              </div>
            )
          })}
          <button
            className="btn"
            onClick={async () => {
              const dir = await window.api.pickFolder()
              if (!dir) return
              const r = await window.api.areas.add(dir)
              if (!r.ok) {
                onToast(r.error ?? '添加失败')
                return
              }
              await load()
              setActiveArea(dir)
            }}
          >
            ＋ 添加收纳区域
          </button>
        </div>
        <div style={{ flex: 1 }} />
        <button className="btn" onClick={() => setRulesOpen((v) => !v)} title="整理规则：哪些整理、哪些不整理">
          {rulesOpen ? '收起规则' : '整理规则'}
        </button>
      </div>

      {/* 整理规则面板（从设置搬过来，就近调整，不用来回跑设置页） */}
      {rulesOpen && (
        <div
          style={{
            padding: '10px 14px',
            borderBottom: '1px solid var(--stroke)',
            background: 'var(--bg-sub)',
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))',
            gap: '10px 18px',
            flexShrink: 0,
          }}
        >
          {(
            [
              ['文件夹也整理', 'organizeFolders', '关掉后文件夹留在原处'],
              ['快捷方式也整理', 'organizeShortcuts', '.lnk/.url 收进软件/游戏栏'],
              ['程序文件也整理', 'organizePrograms', '.exe/.msi 等'],
            ] as [string, 'organizeFolders' | 'organizeShortcuts' | 'organizePrograms', string][]
          ).map(([label, key, hint]) => (
            <label
              key={key}
              style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}
              title={hint}
            >
              <input
                type="checkbox"
                checked={!!rules[key]}
                onChange={async (e) => {
                  const next = { ...rules, [key]: e.target.checked } as OrganizeRules
                  setRules(next)
                  await window.api.organize.setRules(next)
                  await load()
                }}
              />
              <span>{label}</span>
            </label>
          ))}

          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
            <span style={{ color: 'var(--text-2)', whiteSpace: 'nowrap' }}>不整理的文件夹</span>
            <button
              className="btn"
              onClick={async () => {
                const dir = await window.api.pickFolder()
                if (!dir) return
                const next = { ...rules, excludeDirs: [...rules.excludeDirs, dir] }
                setRules(next)
                await window.api.organize.setRules(next)
                await load()
              }}
            >
              ＋ 浏览添加
            </button>
            <span style={{ color: 'var(--text-3)', fontSize: 11 }}>{rules.excludeDirs.length} 个</span>
          </label>

          {rules.excludeDirs.map((dir, i) => (
            <div
              key={dir}
              style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--text-2)' }}
              title={dir}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                🚫 {dir}
              </span>
              <button
                className="btn"
                style={{ padding: '0 6px' }}
                onClick={async () => {
                  const next = { ...rules, excludeDirs: rules.excludeDirs.filter((_, k) => k !== i) }
                  setRules(next)
                  await window.api.organize.setRules(next)
                  await load()
                }}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
      {/* 左：当前区域清单 */}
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
          <strong style={{ fontSize: 13 }}>
            {(areas.find((a) => a.path === activeArea)?.name ?? '桌面') + ' 里现在有什么'}
          </strong>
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
        <header
          style={{
            padding: '10px 14px',
            borderBottom: '1px solid var(--stroke)',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <strong style={{ fontSize: 13 }}>搬运账本</strong>
          <span style={{ fontSize: 11.5, color: 'var(--text-3)' }}>{moves.length} 条</span>
          <div style={{ flex: 1 }} />
          {pendingCount > 0 && (
            <button
              className="btn"
              style={undoAllArmed ? { borderColor: 'var(--danger)', color: 'var(--danger)' } : undefined}
              disabled={undoAllBusy}
              title="把账本里所有还没还原的记录一次性搬回原处；不会覆盖原位置已有的同名文件"
              onClick={() => void doUndoAll()}
            >
              {undoAllBusy
                ? '正在还原…'
                : undoAllArmed
                  ? `再点一次确认还原 ${pendingCount} 个`
                  : `一键全部还原（${pendingCount}）`}
            </button>
          )}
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
    </div>
  )
}
