import { useCallback, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Brand } from './Brand'
import { useDismissMenu } from './useDismissMenu'
import { useMenuPosition } from './useMenuPosition'

/**
 * 左上角品牌 + 点击弹出的二级菜单。
 *
 * 用户要的三项：检查更新 / 关于 DeskStation / 退出（红字）。
 * 位置用 useMenuPosition 量真实尺寸夹进窗口，窗口再小也不会被切掉。
 */
export function BrandMenu({
  version,
  onCheck,
  onAbout,
  onQuit,
}: {
  version: string
  onCheck: () => void
  onAbout: () => void
  onQuit: () => void
}): JSX.Element {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  const btnRef = useRef<HTMLButtonElement | null>(null)
  const pos = useMenuPosition(at?.x ?? null, at?.y ?? null, { margin: 10, maxHeightRatio: 0.8 })
  const close = useCallback(() => setAt(null), [])
  useDismissMenu(at, close)

  const open = (): void => {
    const r = btnRef.current?.getBoundingClientRect()
    setAt(r ? { x: Math.round(r.left), y: Math.round(r.bottom + 6) } : { x: 12, y: 50 })
  }

  const item = (label: string, onClick: () => void, opts: { danger?: boolean } = {}): JSX.Element => (
    <button
      role="menuitem"
      className={'menu-item' + (opts.danger ? ' menu-item--danger' : '')}
      onClick={() => {
        close()
        onClick()
      }}
    >
      {label}
    </button>
  )

  return (
    <>
      <button
        ref={btnRef}
        className="no-drag"
        onClick={() => (at ? close() : open())}
        aria-haspopup="menu"
        aria-expanded={at !== null}
        title="DeskStation"
        style={{
          display: 'flex',
          alignItems: 'center',
          background: at ? 'var(--bg-card-hover)' : 'transparent',
          border: 'none',
          borderRadius: 8,
          padding: '4px 6px',
          marginLeft: -6,
          cursor: 'pointer',
          transition: 'background-color var(--dur-fast) var(--ease)',
        }}
      >
        <Brand />
      </button>

      {at &&
        createPortal(

        <div
          ref={pos.ref}
          role="menu"
          /*
           * 用 portal 挂到 body，而不是留在顶栏里。
           *
           * 原因：顶栏是 -webkit-app-region: drag 的拖动区，鼠标在里面按下会被 Chromium
           * 当成「拖窗口」，按下事件根本不会交给 React —— 菜单项点了毫无反应。
           * 实测连 Page.captureScreenshot 都会被这个原生拖动循环卡住。
           * 挪到 body 之后彻底脱离拖动区；no-drag 只是第二层保险。
           */
          className="menu no-drag"
          style={{ ...pos.style, minWidth: 208 }}
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="menu-head">
            <div className="menu-title">DeskStation</div>
            <div className="menu-sub">当前版本 {version}</div>
          </div>

          {item('检查更新…', onCheck)}
          {item('关于 DeskStation', onAbout)}
          <div className="menu-sep" />
          {item('退出', onQuit, { danger: true })}
        </div>,
          document.body,
        )}

    </>
  )
}
