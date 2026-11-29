import { useEffect, useState } from 'react'
import type { ArchiveLocation } from '../api'
import { IconFolder } from './icons'

/**
 * 「新建收纳位置」对话框。
 *
 * 为什么要自己写一个而不是 window.prompt：
 *  - prompt 不能选文件夹、不能预览会建到哪、样式与产品完全不一致
 *  - 用户明确要求「跳出一个二级菜单，自己定义文件夹的名字」，要直观
 *
 * 交互：填名字（默认取文件夹名）→ 可选改收纳箱位置 → 确定后就地创建并开始整理。
 */
export function NewLocationDialog({
  open,
  source,
  onCancel,
  onConfirm,
}: {
  open: boolean
  /** 预填的来源文件夹（从「整理此文件夹」进来时已有值） */
  source: string
  onCancel: () => void
  onConfirm: (name: string, inbox: string, source: string) => void
}): JSX.Element | null {
  const [name, setName] = useState('')
  const [folder, setFolder] = useState(source)
  const [inbox, setInbox] = useState('')

  // 每次打开都按当前来源重置
  useEffect(() => {
    if (!open) return
    setFolder(source)
    const base = source.split(/[\\/]/).filter(Boolean).pop() ?? '新收纳位置'
    setName(source ? base : '')
    setInbox(source ? source + '\\收纳箱' : '')
  }, [open, source])

  if (!open) return null

  const pickSource = async (): Promise<void> => {
    const dir = await window.api.pickFolder()
    if (!dir) return
    setFolder(dir)
    if (!name.trim()) setName(dir.split(/[\\/]/).filter(Boolean).pop() ?? '')
    setInbox(dir + '\\收纳箱')
  }

  const pickInbox = async (): Promise<void> => {
    const dir = await window.api.pickFolder()
    if (dir) setInbox(dir)
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="新建收纳位置"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.35)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 300,
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel()
      }}
    >
      <div
        style={{
          width: 520,
          maxWidth: '92vw',
          background: 'var(--bg-card)',
          border: '1px solid var(--stroke)',
          borderRadius: 12,
          padding: 18,
          boxShadow: '0 18px 48px rgba(0,0,0,0.28)',
        }}
      >
        <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 4 }}>新建收纳位置</div>
        <div style={{ fontSize: 11.5, color: 'var(--text-3)', lineHeight: 1.7, marginBottom: 14 }}>
          一个「收纳位置」= 一个要整理的文件夹 + 它自己的收纳箱。整理后文件进这个收纳箱，随时可一键撤销。
        </div>

        <label style={{ display: 'block', fontSize: 12, color: 'var(--text-2)', marginBottom: 6 }}>
          名称（显示在左栏）
        </label>
        <input
          className="field"
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="例如：项目资料"
          style={{ width: '100%', marginBottom: 12 }}
        />

        <label style={{ display: 'block', fontSize: 12, color: 'var(--text-2)', marginBottom: 6 }}>
          要整理的文件夹
        </label>
        <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
          <input className="field" value={folder} readOnly style={{ flex: 1, minWidth: 0 }} />
          <button className="btn btn--sm" onClick={() => void pickSource()}>
            <IconFolder size={14} className="icon icon--sm" />
            浏览
          </button>
        </div>

        <label style={{ display: 'block', fontSize: 12, color: 'var(--text-2)', marginBottom: 6 }}>
          收纳箱位置
        </label>
        <div style={{ display: 'flex', gap: 8, marginBottom: 6 }}>
          <input className="field" value={inbox} readOnly style={{ flex: 1, minWidth: 0 }} />
          <button className="btn btn--sm" onClick={() => void pickInbox()}>
            <IconFolder size={14} className="icon icon--sm" />
            浏览
          </button>
        </div>
        <div style={{ fontSize: 11, color: 'var(--text-3)', marginBottom: 16, lineHeight: 1.6 }}>
          默认在来源文件夹里建一个「收纳箱」子文件夹——在资源管理器里也看得见，不会藏起来。
        </div>

        {folder && !name.trim() && (
          <div style={{ fontSize: 11, color: 'var(--danger)', marginBottom: 10, textAlign: 'right' }}>
            先给这个收纳位置起个名字
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button className="btn" onClick={onCancel}>
            取消
          </button>
          <button
            className="btn btn--primary"
            onClick={async () => {
              // 还没选文件夹就点了创建：直接把目录选择框弹出来，别让用户先去猜要点「浏览」
              if (!folder) {
                await pickSource()
                return
              }
              if (!name.trim()) return
              onConfirm(name.trim(), inbox || folder + '\\收纳箱', folder)
            }}
            disabled={!folder && !name.trim() ? false : false}
          >
            {!folder ? '选择文件夹并创建' : '创建并开始整理'}
          </button>
        </div>
      </div>
    </div>
  )
}

/** 侧栏用：一个收纳位置条目 */
export function locationSubtitle(loc: ArchiveLocation): string {
  return loc.inbox
}
