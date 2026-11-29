import { protocol, net, app } from 'electron'
import { officeToPdf, officeKind } from './office-preview'
import { readFile, stat } from 'node:fs/promises'
import { extname, isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * 预览用的本地文件协议。
 *
 * 为什么不用 file://：正式包里页面是 file:// 加载的，跨目录读 file:// 会被安全策略挡；
 * 自定义协议可以精确控制「只允许读真实存在的文件」，并且带正确的 MIME。
 *
 * 安全约束：
 *  - 只接受绝对路径，且文件必须真实存在
 *  - 只读，不做任何写入
 *  - 拒绝目录
 */
export const PREVIEW_SCHEME = 'dspreview'

const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
}

/** 必须在 app ready 之前调用：注册为特权协议，允许被页面当资源加载 */
export function registerPreviewScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: PREVIEW_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: false },
    },
  ])
}

/** app ready 之后调用：把请求映射到真实文件 */
export function handlePreviewProtocol(): void {
  protocol.handle(PREVIEW_SCHEME, async (req) => {
    try {
      const url = new URL(req.url)
      // dspreview://preview/?p=<encoded>
      const p = url.searchParams.get('p')
      if (!p || !isAbsolute(p)) return new Response('bad path', { status: 400 })

      const st = await stat(p)
      if (!st.isFile()) return new Response('not a file', { status: 400 })

      const mime = MIME[extname(p).toLowerCase()] ?? 'application/octet-stream'
      // 交给 Electron 的 net 读文件（自动处理大文件与 range 请求，视频拖动进度条需要）
      return net.fetch(pathToFileURL(p).toString(), {
        headers: { 'content-type': mime },
      })
    } catch {
      return new Response('not found', { status: 404 })
    }
  })
}

export type PreviewInfo = {
  kind: 'image' | 'pdf' | 'text' | 'video' | 'audio' | 'none'
  url?: string
  text?: string
  truncated?: boolean
  size: number
  mtime: number
  ext: string
  note?: string
  /** Office 文档正在转 PDF（前端显示「正在转换…」，转到后会再取一次） */
  converting?: boolean
}

const TEXT_EXT = new Set([
  '.txt', '.md', '.log', '.json', '.js', '.ts', '.tsx', '.jsx', '.css', '.html', '.xml', '.yml', '.yaml',
  '.ini', '.cfg', '.csv', '.py', '.c', '.h', '.cpp', '.java', '.go', '.rs', '.sh', '.bat', '.ps1', '.sql',
])

const MAX_TEXT = 200 * 1024 // 只读前 200KB，避免超大日志把界面拖死

export async function readPreview(p: string): Promise<PreviewInfo> {
  const st = await stat(p)
  const ext = extname(p).toLowerCase()
  const base: PreviewInfo = { kind: 'none', size: st.size, mtime: Math.floor(st.mtimeMs), ext }
  const url = `${PREVIEW_SCHEME}://preview/?p=${encodeURIComponent(p)}`

  if (MIME[ext]?.startsWith('image/')) return { ...base, kind: 'image', url }
  if (ext === '.pdf') return { ...base, kind: 'pdf', url }
  if (MIME[ext]?.startsWith('video/')) return { ...base, kind: 'video', url }
  if (MIME[ext]?.startsWith('audio/')) return { ...base, kind: 'audio', url }

  // Office 文档：转成 PDF 再走 PDF 预览（Word/Excel/PowerPoint 都支持）
  if (officeKind(ext)) {
    const pdf = await officeToPdf(p, ext)
    if (pdf) {
      return {
        ...base,
        kind: 'pdf',
        url: `${PREVIEW_SCHEME}://preview/?p=${encodeURIComponent(pdf)}`,
        note: 'Office 文档已转换为 PDF 预览（原文件没有任何改动）',
      }
    }
    return {
      ...base,
      kind: 'none',
      note:
        '这个 Office 文档没能转换预览（可能是没装 Office、文件损坏或格式特殊），' +
        '可以点「打开」用系统程序查看',
    }
  }

  if (TEXT_EXT.has(ext)) {
    const buf = await readFile(p)
    const truncated = buf.length > MAX_TEXT
    const text = buf.subarray(0, MAX_TEXT).toString('utf8')
    return { ...base, kind: 'text', text, truncated }
  }

  return {
    ...base,
    note: '这类文件暂不支持直接预览，可以点「打开」用系统程序查看',
  }
}

void app
