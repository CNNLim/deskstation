import { useEffect } from 'react'

/** 主进程 updater.ts 返回的结构（与那边保持一致） */
export type UpdateCheck =
  | {
      status: 'available'
      current: string
      latest: string
      notes: string
      file: string | null
      url: string | null
      source: string
      checkedAt: number
      dir: string
    }
  | { status: 'latest'; current: string; latest: string; source: string; checkedAt: number; dir: string }
  | { status: 'error'; current: string; source: string; message: string; checkedAt: number; dir: string }

const fmtTime = (t: number): string => {
  const d = new Date(t)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

const SOURCE_TEXT: Record<string, string> = {
  url: '自建更新源',
  local: '本地更新源',
}

/**
 * 检查更新 / 关于 面板。
 *
 * 只有真的能用的结论才说「已是最新」：主进程连不上更新源、目录里没有清单时，
 * 这里显示的是明确的错误原因和「打开更新源文件夹」，而不是骗人的一句话。
 */
export function UpdateDialog({
  mode,
  open,
  busy,
  result,
  info,
  onClose,
  onCheck,
  onInstall,
  onDownload,
  onOpenDir,
}: {
  mode: 'update' | 'about'
  open: boolean
  busy: boolean
  result: UpdateCheck | null
  info: { current: string; dir: string; url: string } | null
  onClose: () => void
  onCheck: () => void
  onInstall: (file: string) => void
  onDownload: (url: string, version: string) => void
  onOpenDir: () => void
}): JSX.Element | null {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, onClose])

  if (!open) return null

  const current = info?.current ?? '—'
  const dir = info?.dir ?? ''

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'var(--overlay)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 400,
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 468,
          maxWidth: 'calc(100vw - 48px)',
          maxHeight: 'calc(100vh - 80px)',
          overflowY: 'auto',
          background: 'var(--bg-card)',
          border: '1px solid var(--stroke)',
          borderRadius: 14,
          boxShadow: 'var(--shadow-md)',
          padding: '20px 22px 18px',
        }}
      >
        {mode === 'about' ? (
          <>
            <h2 style={{ margin: 0, fontSize: 16, fontWeight: 650, letterSpacing: '-0.01em' }}>DeskStation</h2>
            <p style={{ margin: '6px 0 16px', fontSize: 12.5, color: 'var(--text-2)', lineHeight: 1.6 }}>
              桌面管理工作站 · 只归置桌面、只读全盘
            </p>

            <div style={{ display: 'grid', gap: 10, fontSize: 12.5 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16 }}>
                <span style={{ color: 'var(--text-2)' }}>当前版本</span>
                <span className="mono">{current}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16 }}>
                <span style={{ color: 'var(--text-2)' }}>更新源</span>
                <span style={{ color: 'var(--text-2)', textAlign: 'right', wordBreak: 'break-all' }}>
                  {info?.url ? info.url : '本地更新源'}
                </span>
              </div>
              <div style={{ display: 'grid', gap: 4 }}>
                <span style={{ color: 'var(--text-2)' }}>更新源目录</span>
                <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-3)', wordBreak: 'break-all' }}>
                  {dir || '—'}
                </span>
              </div>
            </div>

            <div style={{ display: 'flex', gap: 8, marginTop: 18, justifyContent: 'flex-end' }}>
              <button className="btn" onClick={onOpenDir}>
                打开更新源文件夹
              </button>
              <button
                className="btn btn--primary"
                onClick={() => {
                  onCheck()
                }}
              >
                检查更新
              </button>
            </div>
          </>
        ) : (
          <>
            <h2 style={{ margin: 0, fontSize: 16, fontWeight: 650, letterSpacing: '-0.01em' }}>
              {busy
                ? '正在检查更新…'
                : result?.status === 'available'
                  ? `发现新版本 ${result.latest}`
                  : result?.status === 'latest'
                    ? '已经是最新版本'
                    : result?.status === 'error'
                      ? '没能完成检查'
                      : '检查更新'}
            </h2>

            <p style={{ margin: '6px 0 14px', fontSize: 12.5, color: 'var(--text-2)', lineHeight: 1.6 }}>
              {busy
                ? '正在读取更新源并比对版本号，请稍等。'
                : result?.status === 'available'
                  ? `当前 ${result.current}，可以升级到 ${result.latest}。${
                      result.source ? '（来源：' + (SOURCE_TEXT[result.source] ?? result.source) + '）' : ''
                    }`
                  : result?.status === 'latest'
                    ? `当前 ${result.current}，更新源里没有更新的版本。${
                        result.source ? '（来源：' + (SOURCE_TEXT[result.source] ?? result.source) + '）' : ''
                      }`
                    : result?.status === 'error'
                      ? result.message
                      : '点下面的按钮开始检查。'}
            </p>

            {result?.status === 'available' && result.notes && (
              <div
                style={{
                  background: 'var(--bg-sub)',
                  border: '1px solid var(--stroke)',
                  borderRadius: 10,
                  padding: '10px 12px',
                  fontSize: 12.5,
                  lineHeight: 1.7,
                  color: 'var(--text-2)',
                  whiteSpace: 'pre-wrap',
                  marginBottom: 14,
                }}
              >
                {result.notes}
              </div>
            )}

            {result && (
              <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginBottom: 16 }}>
                检查时间 {fmtTime(result.checkedAt)}
              </div>
            )}

            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
              <button className="btn btn--ghost" onClick={onOpenDir}>
                打开更新源文件夹
              </button>
              {result?.status === 'available' && result.file && (
                <button className="btn btn--primary" onClick={() => onInstall(result.file as string)}>
                  运行安装包
                </button>
              )}
              {result?.status === 'available' && !result.file && result.url && (
                <button className="btn btn--primary" onClick={() => onDownload(result.url as string, result.latest)}>
                  下载安装包
                </button>
              )}
              <button className="btn" onClick={onCheck} disabled={busy}>
                {busy ? '检查中…' : '重新检查'}
              </button>
              <button className="btn btn--ghost" onClick={onClose}>
                关闭
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
