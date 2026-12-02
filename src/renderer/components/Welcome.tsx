import { useState } from 'react'
import { createPortal } from 'react-dom'

/**
 * 首次启动 / 重装后的欢迎窗口。
 *
 * 用户反馈：「卸载之后为什么重装回去会有上次修订的记录，会有历史遗留！
 *            注意用户数据不能删除」「我们新装一台电脑都应当以全新的形式去弄」
 * 后来又补了一句最关键的要求：
 *   「每次重装之后，要给用户选择是否用之前的使用习惯，或者以全新的形式开始」
 *
 * 事实：卸载只删程序本体，用户数据（%USERPROFILE%\\DeskStation）按原则永不删除，
 * 所以重装后再启动会读到旧索引库/账本/待办 —— 这是「数据不丢」的必然结果，不是 bug。
 *
 * 正确解法不是偷偷删数据，而是**每次重装都把选择权交给用户**：
 *   ① 沿用上次的使用习惯（默认、安全）—— 记录、待办、设置都在
 *   ② 像新电脑一样全新开始 —— 旧数据整体改名到 backup-时间戳，一条不删
 * 选项的后果必须写清楚，不能让人点完才发现丢了什么、或者没清干净。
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

/** 选项卡片：一个标题 + 三行「保留什么 / 清掉什么」的小清单 */
function Option(props: {
  badge: string
  title: string
  desc: string
  rows: { sign: 'keep' | 'clear'; text: string }[]
  primary?: boolean
  busy: boolean
  busyText: string
  onClick: () => void
}): JSX.Element {
  const { badge, title, desc, rows, primary, busy, busyText, onClick } = props
  return (
    <button
      className={primary ? 'btn btn--primary' : 'btn'}
      disabled={busy}
      onClick={onClick}
      style={{
        display: 'block',
        width: '100%',
        height: 'auto',
        padding: '12px 14px',
        textAlign: 'left',
        whiteSpace: 'normal',
        lineHeight: 1.45,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span
          style={{
            fontSize: 10.5,
            fontWeight: 600,
            padding: '1px 6px',
            borderRadius: 999,
            background: primary ? 'rgba(255,255,255,.22)' : 'color-mix(in srgb, var(--accent) 14%, transparent)',
            color: primary ? '#fff' : 'var(--accent)',
          }}
        >
          {badge}
        </span>
        <span style={{ fontSize: 13, fontWeight: 600 }}>{busy ? busyText : title}</span>
      </div>
      <div style={{ fontSize: 11.5, opacity: primary ? 0.9 : 0.75, marginTop: 4 }}>{desc}</div>
      <div style={{ marginTop: 7, display: 'grid', gap: 2 }}>
        {rows.map((r) => (
          <div key={r.text} style={{ fontSize: 11.5, display: 'flex', gap: 6, alignItems: 'baseline' }}>
            <span style={{ opacity: primary ? 0.85 : 1, color: r.sign === 'keep' ? '#2f9e44' : '#e8590c' }}>
              {r.sign === 'keep' ? '✓' : '×'}
            </span>
            <span style={{ opacity: primary ? 0.92 : 0.8 }}>{r.text}</span>
          </div>
        ))}
      </div>
    </button>
  )
}

export default function Welcome({ info, onClose }: {
  info: FirstRunInfo
  onClose: () => void
}): JSX.Element {
  const [busy, setBusy] = useState<'' | 'keep' | 'fresh'>('')
  const [err, setErr] = useState('')

  const keep = async (): Promise<void> => {
    setBusy('keep')
    setErr('')
    try {
      await window.api.app.keepLegacy()
      /*
       * 沿用旧数据 = 这台机器他熟，直接进主界面，不要再播一遍新手引导。
       * 用户原话：「我点了保护数据就不用显示新手数据了」。
       * 想重看：设置 → 关于与致谢 → 重看新手引导。
       */
      onClose()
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
      aria-label="重新安装后的第一次启动"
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
          width: 600,
          maxWidth: 'calc(100vw - 40px)',
          maxHeight: 'calc(100vh - 60px)',
          overflow: 'auto',
          padding: '22px 24px 18px',
          borderRadius: 14,
          background: 'var(--bg-card)',
          border: '1px solid var(--stroke)',
          boxShadow: '0 24px 70px rgba(0,0,0,.4)',
          animation: 'popIn 220ms cubic-bezier(.32,.72,.28,1)',
        }}
      >
        <h2 style={{ fontSize: 17, margin: '0 0 6px' }}>重新安装好了，这次怎么开始？</h2>
        <p style={{ fontSize: 12.5, color: 'var(--text-2)', lineHeight: 1.7, margin: '0 0 12px' }}>
          这台电脑上还留着上次使用的数据。卸载程序时我们<strong>不会删除你的文件和数据</strong>，
          所以重新装好之后它们还在。下面两种开始方式，请你选一个。
        </p>

        {/* 旧数据概览：让人知道自己「要保留的」和「要清掉的」具体是什么 */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(2, 1fr)',
            gap: 8,
            marginBottom: 14,
            padding: 12,
            borderRadius: 10,
            background: 'color-mix(in srgb, var(--accent) 6%, transparent)',
            border: '1px solid color-mix(in srgb, var(--accent) 16%, transparent)',
          }}
        >
          {[
            ['整理记录', `${info.stats.moves} 条`],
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

        <div style={{ display: 'grid', gap: 10 }}>
          <Option
            badge="推荐"
            title="沿用上次的使用习惯"
            desc="东西都还在，接着上次继续用"
            rows={[
              { sign: 'keep', text: '保留整理记录、收纳箱、索引和全部设置' },
              { sign: 'keep', text: '保留待办事项与固定文件夹' },
              { sign: 'clear', text: '外观恢复默认并重新看一遍新手引导' },
            ]}
            primary
            busy={!!busy}
            busyText="正在进入…"
            onClick={() => void keep()}
          />

          <Option
            badge="彻底重装"
            title="像新电脑一样全新开始"
            desc="旧数据一条不删，整体搬到备份文件夹"
            rows={[
              { sign: 'clear', text: '整理记录、收纳箱、索引全部清空（已备份）' },
              { sign: 'clear', text: '待办、固定文件夹、设置恢复出厂' },
              { sign: 'keep', text: '桌面上的文件、文件夹、软件一个都不动' },
            ]}
            busy={!!busy}
            busyText="正在准备…"
            onClick={() => void fresh()}
          />
        </div>

        <p style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 14, marginBottom: 0, lineHeight: 1.6 }}>
          「全新开始」的旧数据会完整备份到{' '}
          <code style={{ fontSize: 10.5, wordBreak: 'break-all' }}>DeskStation\\backup-时间戳</code>
          ，想找回随时可以。
          {info.lastBackup ? `（上次备份位置：${info.lastBackup}）` : ''}
        </p>
      </div>
    </div>,
    document.body,
  )
}
