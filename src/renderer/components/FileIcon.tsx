import ExtBadge from './ExtBadge'
import { FolderGlyph } from './Glyph'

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
  /*
   * 文件夹要有「文件夹的样子」。
   * 之前这里对文件夹也走 ExtBadge，渲染成一个写着 DIR 的蓝色方块 ——
   * 用户截图指出「文件夹要有文件夹的样式，这里为什么就显示 DIR」。
   * 现在直接用 FolderGlyph（和左侧栏、小窗里的文件夹图标同一套图形）。
   */
  if (isDir) return <FolderGlyph size={size} />
  return <ExtBadge ext={ext} isDir={false} size={size} />
}
