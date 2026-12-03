/**
 * 品牌标识。
 *
 * 图形对齐产品图标本身：蓝色圆角方块 + 三条等宽白色横条。
 * 之前这里是「四格一点」的抽象标记，和桌面上的 App 图标不是同一个东西，
 * 用户会认不出来 —— 品牌标识必须和 exe 图标是同一套。
 *
 * 颜色写死成图标那套蓝色（不跟主题反色）：图标在系统里也是这个颜色，
 * 界面上跟着反色会让人以为是两个不同的应用。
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
        <linearGradient id="ds-brand-grad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#568de6" />
          <stop offset="100%" stopColor="#3468c8" />
        </linearGradient>
      </defs>
      <rect x="0" y="0" width="20" height="20" rx="5" fill="url(#ds-brand-grad)" />
      <rect x="4.6" y="6.1" width="10.8" height="2.1" rx="1.05" fill="#ffffff" />
      <rect x="4.6" y="8.95" width="10.8" height="2.1" rx="1.05" fill="#ffffff" />
      <rect x="4.6" y="11.8" width="10.8" height="2.1" rx="1.05" fill="#ffffff" />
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
