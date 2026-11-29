/**
 * 统一图标集。
 *
 * 为什么要抽出来：之前各页面各写一段内联 <svg>，描边粗细、尺寸、颜色都不一致，
 * 菜单里的图标也是随手画的，整体看起来很粗糙。这里统一成 16px / 1.6 描边，
 * 颜色跟随 currentColor，由 CSS 的 .icon 控制尺寸。
 */
import type { JSX } from 'react'

type Props = { size?: number; className?: string }

const base = (size: number): { width: number; height: number } => ({ width: size, height: size })

export function IconUndo({ size = 16, className }: Props): JSX.Element {
  return (
    <svg viewBox="0 0 16 16" className={className ?? 'icon'} aria-hidden {...base(size)}>
      <path d="M3 8h6.2a3.4 3.4 0 1 1 0 6.8H6" transform="translate(0,-3)" />
      <path d="M5.6 2.2L2.8 5l2.8 2.8" />
    </svg>
  )
}

export function IconFolder({ size = 16, className }: Props): JSX.Element {
  return (
    <svg viewBox="0 0 16 16" className={className ?? 'icon'} aria-hidden {...base(size)}>
      <path d="M1.8 4.4a1 1 0 0 1 1-1h3l1.4 1.6h5a1 1 0 0 1 1 1v5.6a1 1 0 0 1-1 1h-9.4a1 1 0 0 1-1-1z" />
    </svg>
  )
}

export function IconPencil({ size = 16, className }: Props): JSX.Element {
  return (
    <svg viewBox="0 0 16 16" className={className ?? 'icon'} aria-hidden {...base(size)}>
      <path d="M11.1 2.3l2.6 2.6-8.2 8.2-3.3.7.7-3.3z" />
      <path d="M9.4 4l2.6 2.6" />
    </svg>
  )
}

export function IconTrash({ size = 16, className }: Props): JSX.Element {
  return (
    <svg viewBox="0 0 16 16" className={className ?? 'icon'} aria-hidden {...base(size)}>
      <path d="M2.8 4.4h10.4M6.4 4.4V3a.8.8 0 0 1 .8-.8h1.6a.8.8 0 0 1 .8.8v1.4" />
      <path d="M4.2 4.4l.6 8a1 1 0 0 0 1 .9h4.4a1 1 0 0 0 1-.9l.6-8" />
    </svg>
  )
}

export function IconPlus({ size = 16, className }: Props): JSX.Element {
  return (
    <svg viewBox="0 0 16 16" className={className ?? 'icon'} aria-hidden {...base(size)}>
      <path d="M8 3.2v9.6M3.2 8h9.6" />
    </svg>
  )
}

export function IconRefresh({ size = 16, className }: Props): JSX.Element {
  return (
    <svg viewBox="0 0 16 16" className={className ?? 'icon'} aria-hidden {...base(size)}>
      <path d="M13.2 8a5.2 5.2 0 1 1-1.6-3.7" />
      <path d="M13.4 2.6v3.6h-3.6" />
    </svg>
  )
}

export function IconSliders({ size = 16, className }: Props): JSX.Element {
  return (
    <svg viewBox="0 0 16 16" className={className ?? 'icon'} aria-hidden {...base(size)}>
      <path d="M2.6 5h6M11.4 5h2M2.6 11h2M7.4 11h6" />
      <circle cx="10" cy="5" r="1.5" />
      <circle cx="6" cy="11" r="1.5" />
    </svg>
  )
}

export function IconCheckAll({ size = 16, className }: Props): JSX.Element {
  return (
    <svg viewBox="0 0 16 16" className={className ?? 'icon'} aria-hidden {...base(size)}>
      <path d="M2.4 8.6l2.6 2.6 5-5.6" />
      <path d="M9 12.2h4.6" />
    </svg>
  )
}

export function IconSquare({ size = 16, className }: Props): JSX.Element {
  return (
    <svg viewBox="0 0 16 16" className={className ?? 'icon'} aria-hidden {...base(size)}>
      <rect x="2.6" y="2.6" width="10.8" height="10.8" rx="2" />
    </svg>
  )
}

export function IconSwap({ size = 16, className }: Props): JSX.Element {
  return (
    <svg viewBox="0 0 16 16" className={className ?? 'icon'} aria-hidden {...base(size)}>
      <path d="M3 5.6h8.2M9.4 3.2l2.4 2.4-2.4 2.4" />
      <path d="M13 10.4H4.8M6.6 8l-2.4 2.4L6.6 12.8" />
    </svg>
  )
}

export function IconInbox({ size = 16, className }: Props): JSX.Element {
  return (
    <svg viewBox="0 0 16 16" className={className ?? 'icon'} aria-hidden {...base(size)}>
      <path d="M2.4 9.2h3l.9 1.6h3.4l.9-1.6h3" />
      <path d="M2.4 9.2l1.5-5a1 1 0 0 1 1-.7h6.2a1 1 0 0 1 1 .7l1.5 5v2.3a1 1 0 0 1-1 1H3.4a1 1 0 0 1-1-1z" />
    </svg>
  )
}

export function IconSearch({ size = 16, className }: Props): JSX.Element {
  return (
    <svg viewBox="0 0 16 16" className={className ?? 'icon'} aria-hidden {...base(size)}>
      <circle cx="7" cy="7" r="4.4" />
      <path d="M10.3 10.3L14 14" />
    </svg>
  )
}
