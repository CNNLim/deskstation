/**
 * 品牌标识。
 *
 * 必须和 exe 图标是同一套图形：深靛蓝→天蓝的渐变圆角方块，
 * 上面三条**由短到长、由浅到白**的横条（对应图标生成器 make-icon.mjs）。
 *
 * 之前这里先是「四格一点」的抽象标记，后来又改成三条等宽白条 ——
 * 两次都和应用图标对不上，用户一眼就看出「不是同一个东西」。
 * 现在参数直接对齐图标：条高 8.5%、间距 6%、宽度 32%/44%/56%、透明度 48%/72%/98%。
 */
export function BrandMark({ size = 20 }: { size?: number }): JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      aria-hidden="true"
      style={{ display: 'block', flexShrink: 0 }}
    >
      <defs>
        <linearGradient id="ds-brand-grad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#1c2a4d" />
          <stop offset="100%" stopColor="#4a9fe0" />
        </linearGradient>
      </defs>
      <rect x="0" y="0" width="20" height="20" rx="4.6" fill="url(#ds-brand-grad)" />
      <rect x="6.8" y="6.25" width="6.4" height="1.7" rx="0.85" fill="#ffffff" fillOpacity="0.48" />
      <rect x="5.6" y="9.15" width="8.8" height="1.7" rx="0.85" fill="#ffffff" fillOpacity="0.72" />
      <rect x="4.4" y="12.05" width="11.2" height="1.7" rx="0.85" fill="#ffffff" fillOpacity="0.98" />
    </svg>
  )
}

export function Brand({ compact = false }: { compact?: boolean }): JSX.Element {
  return (
    <span
      data-brand="1"
      title="DeskStation · 桌面工作站"
      style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0, userSelect: 'none' }}
    >
      <BrandMark size={compact ? 18 : 20} />
      <span
        style={{
          fontSize: compact ? 12.5 : 13,
          fontWeight: 600,
          letterSpacing: '-0.012em',
          color: 'var(--text)',
          whiteSpace: 'nowrap',
        }}
      >
        DeskStation
      </span>
    </span>
  )
}
