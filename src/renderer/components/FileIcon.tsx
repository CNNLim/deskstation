import ExtBadge from './ExtBadge'
import { FolderGlyph } from './Glyph'
import ShellGlyph, { shellKindOf } from './ShellGlyph'

/**
 * 文件图标：优先用系统真实图标（快捷方式会显示它指向的程序图标），
 * 取不到时退回扩展名徽章，保证任何时候都不出现空白。
 */
export default function FileIcon({
  url,
  ext,
  isDir,
  size = 26,
  path,
}: {
  url?: string
  ext: string
  isDir: boolean
  size?: number
  /** 传入路径后，shell:{CLSID} 这类系统图标会用专属图形而不是文件夹图形 */
  path?: string
}): JSX.Element {
  /*
   * 系统图标（此电脑/回收站/网络/控制面板/用户文件夹）**不是文件**，
   * 没有真实路径也取不到系统图标。之前按 isDir 一律画成蓝色文件夹，
   * 用户看到的就是「怎么变成文件夹了」。这里优先走专属图形。
   */
  if (path && shellKindOf(path)) return <ShellGlyph path={path} size={size} />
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
