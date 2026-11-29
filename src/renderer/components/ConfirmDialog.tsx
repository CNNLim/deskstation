import { useEffect } from 'react'

/**
 * 确认对话框。
 *
 * 为什么不用「再点一次确认」那种 4 秒内点两次的做法：
 * 菜单点一下就会关闭，第二次点击得重新右键、还得在 4 秒内，
 * 用户根本反应不过来，表现就是「点了没反应」。
 *
 * 这里做成真正的对话框：说清会发生什么，两个按钮，ESC 取消。
 */
export function ConfirmDialog({
  open,
  title,
  lines,
  confirmText = '确定',
  cancelText = '取消',
  danger = false,
  onCancel,
  onConfirm,
}: {
  open: boolean
  title: string
  /** 逐条说明会做什么，让用户点之前就知道后果 */
  lines: string[]
  confirmText?: string
  cancelText?: string
  danger?: boolean
  onCancel: () => void
  onConfirm: () => void
}): JSX.Element | null {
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

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.35)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 320,
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel()
      }}
    >
      <div
        style={{
          width: 460,
          maxWidth: '92vw',
          background: 'var(--bg-card)',
          border: '1px solid var(--stroke)',
          borderRadius: 12,
          padding: 18,
          boxShadow: '0 18px 48px rgba(0,0,0,0.28)',
        }}
      >
        <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 10 }}>{title}</div>
        <ul
          style={{
            margin: '0 0 16px',
            paddingLeft: 18,
            fontSize: 12,
            color: 'var(--text-2)',
            lineHeight: 1.85,
          }}
        >
          {lines.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button className="btn" onClick={onCancel}>
            {cancelText}
          </button>
          <button
            className={'btn ' + (danger ? 'btn--danger' : 'btn--primary')}
            autoFocus
            onClick={onConfirm}
          >
            {confirmText}
          </button>
        </div>
      </div>
    </div>
  )
}
