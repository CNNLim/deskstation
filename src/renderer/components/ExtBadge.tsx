/**
 * 文件类型徽章。
 * 不用 emoji —— 不同机器字体覆盖不一致，会渲染成方框。这里用短标签 + 颜色，永远显示得出来。
 */
const MAP: Record<string, { label: string; fg: string; bg: string }> = {
  '.pdf': { label: 'PDF', fg: '#e5484d', bg: 'rgba(229,72,77,0.14)' },
  '.doc': { label: 'DOC', fg: '#2f6feb', bg: 'rgba(47,111,235,0.14)' },
  '.docx': { label: 'DOC', fg: '#2f6feb', bg: 'rgba(47,111,235,0.14)' },
  '.xls': { label: 'XLS', fg: '#2f9e63', bg: 'rgba(47,158,99,0.14)' },
  '.xlsx': { label: 'XLS', fg: '#2f9e63', bg: 'rgba(47,158,99,0.14)' },
  '.csv': { label: 'CSV', fg: '#2f9e63', bg: 'rgba(47,158,99,0.14)' },
  '.ppt': { label: 'PPT', fg: '#e07b39', bg: 'rgba(224,123,57,0.14)' },
  '.pptx': { label: 'PPT', fg: '#e07b39', bg: 'rgba(224,123,57,0.14)' },
  '.png': { label: 'IMG', fg: '#8b5cf6', bg: 'rgba(139,92,246,0.14)' },
  '.jpg': { label: 'IMG', fg: '#8b5cf6', bg: 'rgba(139,92,246,0.14)' },
  '.jpeg': { label: 'IMG', fg: '#8b5cf6', bg: 'rgba(139,92,246,0.14)' },
  '.gif': { label: 'IMG', fg: '#8b5cf6', bg: 'rgba(139,92,246,0.14)' },
  '.webp': { label: 'IMG', fg: '#8b5cf6', bg: 'rgba(139,92,246,0.14)' },
  '.bmp': { label: 'IMG', fg: '#8b5cf6', bg: 'rgba(139,92,246,0.14)' },
  '.svg': { label: 'IMG', fg: '#8b5cf6', bg: 'rgba(139,92,246,0.14)' },
  '.zip': { label: 'ZIP', fg: '#b8860b', bg: 'rgba(184,134,11,0.14)' },
  '.rar': { label: 'ZIP', fg: '#b8860b', bg: 'rgba(184,134,11,0.14)' },
  '.7z': { label: 'ZIP', fg: '#b8860b', bg: 'rgba(184,134,11,0.14)' },
  '.mp4': { label: 'VID', fg: '#0e9aa7', bg: 'rgba(14,154,167,0.14)' },
  '.mkv': { label: 'VID', fg: '#0e9aa7', bg: 'rgba(14,154,167,0.14)' },
  '.mp3': { label: 'AUD', fg: '#0e9aa7', bg: 'rgba(14,154,167,0.14)' },
  '.wav': { label: 'AUD', fg: '#0e9aa7', bg: 'rgba(14,154,167,0.14)' },
  '.exe': { label: 'APP', fg: '#6b6b73', bg: 'rgba(107,107,115,0.16)' },
  '.msi': { label: 'APP', fg: '#6b6b73', bg: 'rgba(107,107,115,0.16)' },
  '.lnk': { label: 'LNK', fg: '#6b6b73', bg: 'rgba(107,107,115,0.16)' },
  '.txt': { label: 'TXT', fg: '#6b6b73', bg: 'rgba(107,107,115,0.16)' },
  '.md': { label: 'MD', fg: '#6b6b73', bg: 'rgba(107,107,115,0.16)' },
  '.json': { label: 'JSON', fg: '#6b6b73', bg: 'rgba(107,107,115,0.16)' },
}

export function extBadgeMeta(ext: string, isDir: boolean): { label: string; fg: string; bg: string } {
  if (isDir) return { label: 'DIR', fg: '#0a84ff', bg: 'rgba(10,132,255,0.14)' }
  const hit = MAP[ext.toLowerCase()]
  if (hit) return hit
  const raw = ext.replace('.', '').slice(0, 4).toUpperCase()
  return { label: raw || 'FILE', fg: '#6b6b73', bg: 'rgba(107,107,115,0.16)' }
}

export default function ExtBadge({
  ext,
  isDir,
  size = 26,
}: {
  ext: string
  isDir: boolean
  size?: number
}): JSX.Element {
  const m = extBadgeMeta(ext, isDir)
  return (
    <span
      aria-hidden
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: size,
        height: size,
        flexShrink: 0,
        borderRadius: 6,
        background: m.bg,
        color: m.fg,
        fontFamily: 'var(--font-mono)',
        fontSize: m.label.length > 3 ? 8 : 9,
        fontWeight: 700,
        letterSpacing: 0.2,
      }}
    >
      {m.label}
    </span>
  )
}
