/**
 * 文件/文件夹图形。
 * 用 SVG 画，不依赖 emoji 字体覆盖，缩放到任何尺寸都清晰。
 */
import { useId } from 'react'
import { extBadgeMeta } from './ExtBadge'

export function FolderGlyph({ size = 40 }: { size?: number }): JSX.Element {
  /**
   * 渐变 id 必须每个实例唯一。
   * 之前写死成 "fg"，一页有几个文件夹就有几个同 id 的 <linearGradient>，
   * 浏览器只会取第一个定义 —— 在某些渲染顺序下后面的文件夹会变成纯色块或空白。
   */
  const gid = 'fold-' + useId().replace(/:/g, '')
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden focusable="false">
      <defs>
        <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#6eb4f7" />
          <stop offset="100%" stopColor="#3d8fdd" />
        </linearGradient>
      </defs>
      <path
        d="M6 12.5A3.5 3.5 0 0 1 9.5 9h9.2c.9 0 1.7.3 2.4.9l2.3 2.1h15.1A3.5 3.5 0 0 1 42 15.5v2.5H6z"
        fill={`url(#${gid})`}
        opacity="0.85"
      />
      <path
        d="M6 16.5A3.5 3.5 0 0 1 9.5 13h29A3.5 3.5 0 0 1 42 16.5v19A3.5 3.5 0 0 1 38.5 39h-29A3.5 3.5 0 0 1 6 35.5z"
        fill={`url(#${gid})`}
      />
      <path
        d="M6 16.5A3.5 3.5 0 0 1 9.5 13h29A3.5 3.5 0 0 1 42 16.5v1.2H6z"
        fill="#ffffff"
        opacity="0.28"
      />
    </svg>
  )
}

export function FileGlyph({
  ext,
  size = 40,
}: {
  ext: string
  size?: number
}): JSX.Element {
  const meta = extBadgeMeta(ext, false)
  const short = meta.label.length > 4 ? meta.label.slice(0, 4) : meta.label
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden focusable="false">
      <path
        d="M11 5h17l9 9v29a3 3 0 0 1-3 3H11a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3z"
        fill="currentColor"
        className="glyph-page"
        opacity="0.10"
      />
      <path
        d="M11 5h17l9 9v29a3 3 0 0 1-3 3H11a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3z"
        fill="none"
        stroke="currentColor"
        strokeOpacity="0.28"
        strokeWidth="1.2"
      />
      <path d="M28 5l9 9h-9z" fill="currentColor" opacity="0.22" />
      <rect x="10" y="26" width="28" height="12" rx="3" fill={meta.bg} />
      <text
        x="24"
        y="35"
        textAnchor="middle"
        fontSize={short.length > 3 ? 7.5 : 9}
        fontFamily="var(--font-mono)"
        fontWeight="700"
        fill={meta.fg}
      >
        {short}
      </text>
    </svg>
  )
}

export function Glyph({
  ext,
  isDir,
  size = 40,
}: {
  ext: string
  isDir: boolean
  size?: number
}): JSX.Element {
  return isDir ? <FolderGlyph size={size} /> : <FileGlyph ext={ext} size={size} />
}
