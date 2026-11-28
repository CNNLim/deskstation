export type FileRow = {
  path: string
  name: string
  ext: string
  size: number
  mtime: number
  isDir: boolean
  parent: string
  depth: number
}

export type SearchHit = FileRow & { score: number }

export type IndexState = {
  phase: 'idle' | 'scanning' | 'ready' | 'error'
  seen: number
  total: number
  startedAt: number | null
  finishedAt: number | null
  error: string | null
}

export type OrganizeCandidate = {
  path: string
  name: string
  ext: string
  size: number
  decision: 'move' | 'skip'
  reason: string
}

export type MoveRecord = {
  id: number
  srcPath: string
  dstPath: string
  name: string
  size: number
  createdAt: number
  undoneAt: number | null
}

export type ThemeSource = 'light' | 'dark' | 'system'
export type OrganizeMode = 'shadow' | 'auto'
export type ViewMode = 'list' | 'compact' | 'icon'
export type IconSize = 'sm' | 'md' | 'lg'

export type AppSettings = {
  theme: ThemeSource
  organizeMode: OrganizeMode
  reduceMotion: boolean
  indexScope: string
  viewMode: ViewMode
  iconSize: IconSize
  watchDesktop: boolean
  sidebarCollapsed: boolean
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'system',
  organizeMode: 'shadow',
  reduceMotion: false,
  indexScope: 'C:\\',
  viewMode: 'list',
  iconSize: 'md',
  watchDesktop: true,
  sidebarCollapsed: false,
}

/** 收纳白名单决策的纯函数输入 */
export type DecideInput = {
  path: string
  name: string
  ext: string
  size: number
  isDir: boolean
}

export type DecideCtx = {
  baseline: Set<string>
  inboxDir: string
  maxSize: number
}

const SKIP_EXT = new Set([
  '.lnk',
  '.url',
  '.exe',
  '.msi',
  '.dll',
  '.bat',
  '.cmd',
  '.ps1',
  '.sys',
  '.scr',
])

/**
 * 桌面收纳的唯一决策口。纯函数，可单测。
 * 宁可不搬：只有确定安全的才 move。
 */
export function decideOrganize(
  f: DecideInput,
  ctx: DecideCtx,
): { decision: 'move' | 'skip'; reason: string } {
  if (f.isDir) return { decision: 'skip', reason: '文件夹不动' }
  if (f.path.toLowerCase().startsWith(ctx.inboxDir.toLowerCase())) {
    return { decision: 'skip', reason: '已在收纳箱' }
  }
  if (ctx.baseline.has(f.path.toLowerCase())) {
    return { decision: 'skip', reason: '基线文件，永久冻结' }
  }
  if (SKIP_EXT.has(f.ext.toLowerCase())) {
    return { decision: 'skip', reason: '快捷方式或程序，搬走会让你找不到入口' }
  }
  if (f.name.startsWith('~$') || f.name.startsWith('.~')) {
    return { decision: 'move', reason: 'Office 临时文件' }
  }
  if (f.size > ctx.maxSize) {
    return { decision: 'skip', reason: '超过 2 GB，先问你' }
  }
  return { decision: 'move', reason: '桌面新增文件' }
}

/** 1-2 字符查询用 LIKE，3 字符以上用 FTS5 trigram */
export function pickSearchMode(q: string): 'like' | 'fts' {
  return Array.from(q.trim()).length >= 3 ? 'fts' : 'like'
}

/** FTS5 查询串转义：整体包成短语，内部引号翻倍 */
export function toFtsQuery(q: string): string {
  return '"' + q.trim().replace(/"/g, '""') + '"'
}
