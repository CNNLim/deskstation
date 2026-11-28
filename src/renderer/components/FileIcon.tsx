import ExtBadge from './ExtBadge'

/**
 * 文件图标：优先用系统真实图标（快捷方式会显示它指向的程序图标），
 * 取不到时退回扩展名徽章，保证任何时候都不出现空白。
 */
export default function FileIcon({
  url,
  ext,
  isDir,
  size = 26,
}: {
  url?: string
  ext: string
  isDir: boolean
  size?: number
}): JSX.Element {
  if (url) {
    return (
      <img
        src={url}
        width={size}
        height={size}
        alt=""
        draggable={false}
        style={{
          width: size,
          height: size,
          flexShrink: 0,
          objectFit: 'contain',
          display: 'block',
        }}
      />
    )
  }
  return <ExtBadge ext={ext} isDir={isDir} size={size} />
}
