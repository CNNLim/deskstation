import { useEffect, useState } from 'react'

/**
 * 应用内输入对话框。
 *
 * 为什么必须自己写：Electron 的渲染进程**不支持 window.prompt** ——
 * 调用它什么都不发生（也不报错），用户看到的就是「点了没反应」。
 * 之前「重命名收纳位置」「重命名收纳箱」都用了 window.prompt，所以点不动。
 */
export function PromptDialog({
  open,
  title,
  desc,
  defaultValue = '',
  placeholder,
  confirmText = '确定',
  onCancel,
  onConfirm,
}: {
  open: boolean
  title: string
  desc?: string
  defaultValue?: string
  placeholder?: string
  confirmText?: string
  onCancel: () => void
  onConfirm: (value: string) => void
}): JSX.Element | null {
  const [value, setValue] = useState(defaultValue)

  useEffect(() => {
    if (open) setValue(defaultValue)
  }, [open, defaultValue])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onCancel()
      }
      if (e.key === 'Enter') {
        e.stopPropagation()
        if (value.trim()) onConfirm(value.trim())
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, value, onCancel, onConfirm])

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
        zIndex: 330,
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel()
      }}
    >
      <div
        style={{
          width: 420,
          maxWidth: '92vw',
          background: 'var(--bg-card)',
          border: '1px solid var(--stroke)',
          borderRadius: 12,
          padding: 18,
          boxShadow: '0 18px 48px rgba(0,0,0,0.28)',
        }}
      >
        <div style={{ fontSize: 14, fontWeight: 600, marginBottom: desc ? 4 : 12 }}>{title}</div>
        {desc && (
          <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginBottom: 12, lineHeight: 1.7 }}>
            {desc}
          </div>
        )}
        <input
          className="field"
          autoFocus
          value={value}
          placeholder={placeholder}
          onChange={(e) => setValue(e.target.value)}
          style={{ width: '100%', marginBottom: 14 }}
        />
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button className="btn" onClick={onCancel}>
            取消
          </button>
          <button
            className="btn btn--primary"
            disabled={!value.trim()}
            onClick={() => onConfirm(value.trim())}
          >
            {confirmText}
          </button>
        </div>
      </div>
    </div>
  )
}
