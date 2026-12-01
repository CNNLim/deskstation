import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

/**
 * 小窗统一的右键菜单。
 *
 * 为什么要抽出来：
 *   原来每个面板各写一套菜单（标题栏一套、文件夹面板一套、软件快捷方式一套、
 *   分类图标格一套），于是同一件事在不同地方长得不一样：
 *     · 有的地方有「钉住」，有的没有
 *     · 软件快捷方式的菜单只有 3 项，连「复制路径」都没有
 *     · 空白处右键什么都不出
 *   而且定位是各写各的（其中一处把 X 硬夹到 120px，导致菜单永远贴左上角）。
 *
 * 现在规则统一成一句话：
 *   **同一个组件、同一套样式、同一套边界规则，只是「给哪些项」不同。**
 *     · 空白处 / 标题栏  → 窗口级菜单
 *     · 文件行            → 文件级菜单（窗口级项按需附带）
 *     · 软件 / 分类图标    → 该对象级菜单
 *
 * 菜单项的「多与少」由调用方传 items 决定，渲染和交互不再有第二份实现。
 */

export type MiniMenuItem = {
  /** 显示文字。选中态的勾用「✓ 」前缀（与原有写法保持一致） */
  label: string
  onClick: () => void
  /** true = 点完不关闭菜单（用于打开二级菜单） */
  keepOpen?: boolean
  /** true = 灰色不可点 */
  disabled?: boolean
  /** true = 渲染一条分隔线（菜单分组用） */
  divider?: boolean
}

/** 菜单面板的估算尺寸，用于边界钳制 */
const PANEL_W = 180
const PANEL_H_EST = 220

/**
 * 把「鼠标位置」换算成「菜单左上角」，保证不超出窗口。
 * 注意：先贴鼠标，只有到边界才往里收 —— 不要无条件往左推。
 */
export function anchorAtCursor(
  at: { x: number; y: number },
  vw = window.innerWidth,
  vh = window.innerHeight,
): { left: number; top: number } {
  return {
    left: Math.max(4, Math.min(at.x, Math.max(4, vw - PANEL_W))),
    top: Math.max(4, Math.min(at.y, Math.max(4, vh - PANEL_H_EST))),
  }
}

export default function MiniMenu({
  at,
  items,
  onClose,
}: {
  at: { x: number; y: number } | null
  items: MiniMenuItem[]
  onClose: () => void
}): JSX.Element | null {
  const panelRef = useRef<HTMLDivElement | null>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  const [hover, setHover] = useState(-1)

  // 打开时按真实尺寸再校一次位置（估算值只用于初始落点）
  useEffect(() => {
    if (!at) {
      setPos(null)
      return
    }
    const first = anchorAtCursor(at)
    setPos(first)
    setHover(-1)
    const id = requestAnimationFrame(() => {
      const el = panelRef.current
      if (!el) return
      const r = el.getBoundingClientRect()
      const left = Math.max(4, Math.min(at.x, Math.max(4, window.innerWidth - r.width - 4)))
      const top = Math.max(4, Math.min(at.y, Math.max(4, window.innerHeight - r.height - 4)))
      if (left !== first.left || top !== first.top) setPos({ left, top })
    })
    return () => cancelAnimationFrame(id)
  }, [at])

  // 点外面 / Esc 关闭
  useEffect(() => {
    if (!at) return
    const onDown = (e: PointerEvent): void => {
      const el = panelRef.current
      if (el && e.target instanceof Node && el.contains(e.target)) return
      onClose()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [at, onClose])

  const visible = useMemo(() => items.filter((i) => i !== null), [items])
  if (!at || !pos) return null

  return createPortal(
    <div
      ref={panelRef}
      role="menu"
      aria-label="小窗菜单"
      data-mini-menu="1"
      /*
       * 在面板上就吃掉 pointerdown / mousedown。
       *
       * 踩过的坑：外部还有基于 mousedown 的「点别处关闭菜单」逻辑，
       * 一旦它在 click 之前把菜单卸载，按钮就从 DOM 消失 → 点了没有任何反应
       * （用户反馈「点击没效果」）。这里在冒泡阶段拦住，保证 click 能正常触发。
       */
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
      style={{
        position: 'fixed',
        left: pos.left,
        top: pos.top,
        zIndex: 9999,
        minWidth: PANEL_W,
        maxHeight: Math.max(120, window.innerHeight - 10),
        overflowY: 'auto',
        padding: 4,
        borderRadius: 8,
        border: '1px solid var(--mini-stroke)',
        // 菜单自己不透明：毛玻璃在展开/缩放动画期间是掉帧主因，菜单常开就更要省
        background: 'var(--mini-bg-solid, var(--mini-bg))',
        boxShadow: '0 6px 24px rgba(0, 0, 0, 0.35)',
      }}
    >
      {visible.map((it, i) =>
        it.divider ? (
          <div
            key={`d${i}`}
            style={{ height: 1, margin: '4px 6px', background: 'var(--mini-stroke)', opacity: 0.6 }}
          />
        ) : (
          <button
            key={`${it.label}-${i}`}
            role="menuitem"
            disabled={it.disabled}
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onMouseEnter={() => setHover(i)}
            onMouseLeave={() => setHover(-1)}
            onClick={(e) => {
              e.stopPropagation()
              if (it.disabled) return
              if (!it.keepOpen) onClose()
              it.onClick()
            }}
            style={{
              display: 'block',
              width: '100%',
              textAlign: 'left',
              padding: '6px 10px',
              borderRadius: 6,
              fontSize: 12,
              border: 0,
              cursor: it.disabled ? 'default' : 'pointer',
              opacity: it.disabled ? 0.45 : 1,
              color: 'var(--text)',
              background: hover === i && !it.disabled ? 'var(--bg-active)' : 'transparent',
              whiteSpace: 'nowrap',
            }}
          >
            {it.label}
          </button>
        ),
      )}
    </div>,
    document.body,
  )
}
