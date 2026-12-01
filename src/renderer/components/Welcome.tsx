import { useState } from 'react'
import { createPortal } from 'react-dom'

/**
 * 首次启动 / 重装后的欢迎窗口。
 *
 * 用户反馈：「卸载之后为什么重装回去会有上次修订的记录，会有历史遗留！
 *            注意用户数据不能删除」「我们新装一台电脑都应当以全新的形式去弄」
 *
 * 事实：卸载只删程序本体，用户数据（%USERPROFILE%\DeskStation）按原则永不删除，
 * 所以重装后再启动会读到旧索引库/账本 —— 这是「数据不丢」的必然结果，不是 bug。
 *
 * 正确解法不是偷偷删数据，而是**把选择权交给用户**：
 *   ① 继续使用原有数据（默认、安全）
 *   ② 以全新状态开始 —— 旧数据整体改名到 backup-时间戳，一条不删
 */
export type FirstRunInfo = {
  hasLegacy: boolean
  stats: { moves: number; pending: number; files: number; inboxFiles: number; dataBytes: number }
  lastBackup: string
}

function fmtSize(b: number): string {
  if (b < 1024) return `${b} B`
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`
  if (b < 1024 * 1024 * 1024) return `${(b / 1024 / 1024).toFixed(1)} MB`
  return `${(b / 1024 / 1024 / 1024).toFixed(2)} GB`
}

export default function Welcome({
  info,
  onClose,
  onStartTour,
}: {
  info: FirstRunInfo
  onClose: () => void
  onStartTour: () => void
}): JSX.Element {
  const [busy, setBusy] = useState<'' | 'keep' | 'fresh'>('')
  const [err, setErr] = useState('')

  const keep = async (): Promise<void> => {
    setBusy('keep')
    setErr('')
    try {
      await window.api.app.keepLegacy()
      onClose()
      onStartTour()
    } catch (e) {
      setErr(String(e))
      setBusy('')
    }
  }

  const fresh = async (): Promise<void> => {
    setBusy('fresh')
    setErr('')
    try {
      const r = await window.api.app.startFresh()
      if (!r.ok) {
        setErr(r.error ?? '操作失败')
        setBusy('')
        return
      }
      // 主进程会自己重启；这里只把界面切成「正在重启」
    } catch (e) {
      setErr(String(e))
      setBusy('')
    }
  }

  return createPortal(
    <div
      role="dialog"
      aria-label="欢迎"
      aria-modal="true"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9500,
        display: 'grid',
        placeItems: 'center',
        background: 'rgba(8,10,14,.5)',
        backdropFilter: 'blur(3px)',
        animation: 'fadeIn 180ms ease',
      }}
    >
      <div
        className="card"
        style={{
          width: 560,
          maxWidth: 'calc(100vw - 40px)',
          padding: '22px 24px 18px',
          borderRadius: 14,
          background: 'var(--bg-card)',
          border: '1px solid var(--stroke)',
          boxShadow: '0 24px 70px rgba(0,0,0,.4)',
          animation: 'popIn 220ms cubic-bezier(.32,.72,.28,1)',
        }}
      >
        <h2 style={{ fontSize: 17, margin: '0 0 6px' }}>欢迎回来</h2>
        <p style={{ fontSize: 12.5, color: 'var(--text-2)', lineHeight: 1.7, margin: '0 0 14px' }}>
          这台电脑上还留着上次使用的数据。卸载程序时我们<strong>不会删除你的文件和数据</strong>，
          所以重新装好之后它们还在。
        </p>

        {/* 数据概览 */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(2, 1fr)',
            gap: 8,
            marginBottom: 16,
            padding: 12,
            borderRadius: 10,
            background: 'color-mix(in srgb, var(--accent) 6%, transparent)',
            border: '1px solid color-mix(in srgb, var(--accent) 16%, transparent)',
          }}
        >
          {[
            ['收纳记录', `${info.stats.moves} 条`],
            ['还在收纳箱', `${info.stats.pending} 条 / ${info.stats.inboxFiles} 个文件`],
            ['已索引文件', `${info.stats.files.toLocaleString()} 项`],
            ['数据体积', fmtSize(info.stats.dataBytes)],
          ].map(([k, v]) => (
            <div key={k} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
              <span style={{ color: 'var(--text-3)' }}>{k}</span>
              <strong style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</strong>
            </div>
          ))}
        </div>

        {err && (
          <div
            style={{
              fontSize: 12,
              color: '#e5484d',
              marginBottom: 12,
              padding: '7px 10px',
              borderRadius: 8,
              background: 'color-mix(in srgb, #e5484d 10%, transparent)',
            }}
          >
            {err}
          </div>
        )}

        {/* 两个选择 */}
        <div style={{ display: 'grid', gap: 10 }}>
          <button
            className="btn btn--primary"
            disabled={!!busy}
            onClick={() => void keep()}
            style={{
              display: 'block',
              width: '100%',
              height: 'auto',
              padding: '11px 14px',
              textAlign: 'left',
              whiteSpace: 'normal',
              lineHeight: 1.45,
            }}
          >
            <div style={{ fontSize: 13, fontWeight: 600 }}>
              {busy === 'keep' ? '正在进入…' : '继续使用原有数据（推荐）'}
            </div>
            <div style={{ fontSize: 11.5, opacity: 0.85, marginTop: 3, whiteSpace: 'normal', lineHeight: 1.5 }}>
              保留收纳记录、索引和设置，桌面上的文件不受任何影响
            </div>
          </button>

          <button
            className="btn"
            disabled={!!busy}
            onClick={() => void fresh()}
            style={{
              display: 'block',
              width: '100%',
              height: 'auto',
              padding: '11px 14px',
              textAlign: 'left',
              whiteSpace: 'normal',
              lineHeight: 1.45,
            }}
          >
            <div style={{ fontSize: 13, fontWeight: 600 }}>
              {busy === 'fresh' ? '正在准备…' : '以全新状态开始'}
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginTop: 3, whiteSpace: 'normal', lineHeight: 1.5 }}>
              就像在新电脑上第一次安装。旧数据会完整备份到{' '}
              <code style={{ fontSize: 11, wordBreak: 'break-all' }}>DeskStation\backup-时间戳</code>
              ，一条都不会删
            </div>
          </button>
        </div>

        <p style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 14, marginBottom: 0, lineHeight: 1.6 }}>
          无论选哪个，你的桌面文件、文件夹、软件都不会被动到。
          {info.lastBackup ? `（上次备份位置：${info.lastBackup}）` : ''}
        </p>
      </div>
    </div>,
    document.body,
  )
}
