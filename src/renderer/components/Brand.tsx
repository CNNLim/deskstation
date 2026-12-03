/**
 * 品牌标识。
 *
 * 原来左上角就是一行 12.5px 的灰字「桌面工作站」，在顶栏里和搜索框、页签抢注意力，
 * 看着像临时凑上去的。现在换成一个图形标记 + 收紧字距的 DeskStation 字标：
 *
 *  · 圆角方块 = 「格子」，四个点 = 桌面上的东西各归其位
 *  · 右下角那一点用主色，是整套界面唯一的彩色，克制但有记忆点
 *
 * 颜色全部走 CSS 变量（--text / --bg / --accent），深色主题下自动反过来，
 * 不需要再写一套深色图。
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
      <rect x="0" y="0" width="20" height="20" rx="6" fill="var(--text)" />
      <circle cx="6.6" cy="6.6" r="1.7" fill="var(--bg)" />
      <circle cx="13.4" cy="6.6" r="1.7" fill="var(--bg)" />
      <circle cx="6.6" cy="13.4" r="1.7" fill="var(--bg)" />
      <circle cx="13.4" cy="13.4" r="1.7" fill="var(--accent)" />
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
