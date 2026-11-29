import { useEffect, useMemo, useState } from 'react'
import type { OrganizeCandidate } from '../../shared/types'
import { CATEGORY_ORDER, CATEGORY_LABEL, docCategory } from '../../shared/types'

/**
 * 收纳页的「二级界面」：自定义哪些能整理、哪些不能。
 *
 * 为什么要这个：
 * 收纳页原来只能靠「逐行勾选」表达意愿，关掉页面就忘了，
 * 而且没法整类排除（比如「我的图片一律不动」）。
 * 这里把意愿变成持久化的偏好：
 *   1. 整类开关：12 类里关掉的那类，以后一律不整理
 *   2. 逐项名单：任何文件/文件夹都能标成「永不整理」
 * 保存后立刻重算候选，标签会如实显示「你设为永不整理」「「图片」已被你排除」。
 */
export function OrganizeCustomizeDialog({
  open,
  cands,
  initialDisabled,
  initialExcluded,
  onCancel,
  onSave,
}: {
  open: boolean
  cands: OrganizeCandidate[]
  initialDisabled: string[]
  initialExcluded: string[]
  onCancel: () => void
  onSave: (p: { disabledCategories: string[]; excluded: string[] }) => void
}): JSX.Element | null {
  const [off, setOff] = useState<Set<string>>(new Set(initialDisabled))
  const [ex, setEx] = useState<Set<string>>(new Set(initialExcluded))
  const [tab, setTab] = useState<'cat' | 'item'>('cat')

  useEffect(() => {
    if (!open) return
    setOff(new Set(initialDisabled))
    setEx(new Set(initialExcluded.map((x) => x.toLowerCase())))
    setTab('cat')
  }, [open, initialDisabled, initialExcluded])

  // 每个类别下现在有几项（按候选里的实际内容统计，只显示真的有内容的类别）
  const byCat = useMemo(() => {
    const m = new Map<string, OrganizeCandidate[]>()
    for (const c of cands) {
      const cat = docCategory(c.ext, c.name, c.reason)
      const arr = m.get(cat) ?? []
      arr.push(c)
      m.set(cat, arr)
    }
    return m
  }, [cands])

  const cats = CATEGORY_ORDER.filter((c) => (byCat.get(c)?.length ?? 0) > 0)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onCancel()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, onCancel])

  if (!open) return null

  const save = (): void => {
    onSave({ disabledCategories: [...off], excluded: [...ex] })
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="自定义整理范围"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.4)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 340,
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel()
      }}
    >
      <div
        style={{
          width: 620,
          maxWidth: '94vw',
          maxHeight: '86vh',
          display: 'flex',
          flexDirection: 'column',
          background: 'var(--bg-card)',
          border: '1px solid var(--stroke)',
          borderRadius: 12,
          boxShadow: '0 18px 48px rgba(0,0,0,0.3)',
        }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div style={{ padding: '16px 18px 10px' }}>
          <div style={{ fontSize: 14, fontWeight: 600 }}>自定义整理范围</div>
          <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginTop: 4, lineHeight: 1.7 }}>
            关掉的类别、标记为「永不整理」的文件，以后都不会被搬进收纳箱。
            <br />
            这些设置只对这个收纳位置有效，随时可以改回来。
          </div>
        </div>

        <div style={{ display: 'flex', gap: 6, padding: '0 18px 10px' }}>
          <button className="btn btn--sm" data-on={tab === 'cat' ? '1' : '0'} onClick={() => setTab('cat')}>
            按类别（{cats.length}）
          </button>
          <button className="btn btn--sm" data-on={tab === 'item' ? '1' : '0'} onClick={() => setTab('item')}>
            按项目（{cands.length}）
          </button>
          <div style={{ flex: 1 }} />
          <button
            className="btn btn--sm btn--ghost"
            onClick={() => {
              setOff(new Set())
              setEx(new Set())
            }}
          >
            全部允许
          </button>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: '0 10px 10px' }}>
          {tab === 'cat' ? (
            cats.length === 0 ? (
              <div style={{ padding: 24, color: 'var(--text-2)', fontSize: 12.5 }}>
                这个位置现在没有可整理的内容。
              </div>
            ) : (
              cats.map((cat) => {
                const items = byCat.get(cat) ?? []
                const isOff = off.has(cat)
                return (
                  <div key={cat} className="org-row" data-on={isOff ? '0' : '1'} style={{ gridTemplateColumns: '22px minmax(0,1fr) auto', cursor: 'pointer' }}
                    onClick={() =>
                      setOff((prev) => {
                        const n = new Set(prev)
                        if (n.has(cat)) n.delete(cat)
                        else n.add(cat)
                        return n
                      })
                    }
                    aria-label={'类别 ' + (CATEGORY_LABEL[cat] ?? cat)}
                  >
                    <input type="checkbox" className="check" checked={!isOff} readOnly aria-label={'允许整理 ' + (CATEGORY_LABEL[cat] ?? cat)} />
                    <div style={{ minWidth: 0 }}>
                      <div className="org-name">{CATEGORY_LABEL[cat] ?? cat}</div>
                      <div className="org-meta">
                        {items.length} 项：{items.slice(0, 3).map((x) => x.name).join('、')}
                        {items.length > 3 ? ' 等' : ''}
                      </div>
                    </div>
                    <span className={'pill' + (isOff ? ' pill--muted' : ' pill--on')}>{isOff ? '不整理' : '整理'}</span>
                  </div>
                )
              })
            )
          ) : (
            cands.map((c) => {
              const key = c.path.toLowerCase()
              const isEx = ex.has(key)
              return (
                <div
                  key={c.path}
                  className="org-row"
                  data-on={isEx ? '0' : '1'}
                  style={{ gridTemplateColumns: '22px minmax(0,1fr) auto', cursor: 'pointer' }}
                  onClick={() =>
                    setEx((prev) => {
                      const n = new Set(prev)
                      if (n.has(key)) n.delete(key)
                      else n.add(key)
                      return n
                    })
                  }
                  title={c.path}
                  aria-label={'项目 ' + c.name}
                >
                  <input type="checkbox" className="check" checked={!isEx} readOnly aria-label={'允许整理 ' + c.name} />
                  <div style={{ minWidth: 0 }}>
                    <div className="org-name">{c.name}</div>
                    <div className="org-meta">{c.reason}</div>
                  </div>
                  <span className={'pill' + (isEx ? ' pill--muted' : ' pill--on')}>{isEx ? '永不整理' : '可整理'}</span>
                </div>
              )
            })
          )}
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '12px 18px 16px', borderTop: '1px solid var(--stroke)' }}>
          <button className="btn" onClick={onCancel}>
            取消
          </button>
          <button className="btn btn--primary" onClick={save}>
            保存
          </button>
        </div>
      </div>
    </div>
  )
}
