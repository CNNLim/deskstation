export type FileRow = {
  path: string
  name: string
  ext: string
  size: number
  mtime: number
  isDir: boolean
  parent: string
  depth: number
  /** 快捷方式指向的程序路径（.lnk 才有），用于区分软件与游戏 */
  target?: string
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
  mtime: number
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
/** common = 只扫用户常用目录（默认）；full = 整盘；custom = 自定义路径列表 */
export type IndexScope = 'common' | 'full' | 'custom'

export type ScanProfile = { concurrency: number; batchSize: number; yieldMs: number }

/**
 * 把历史版本存在 settings 里的 indexScope 值规整成新枚举。
 * 旧版本存的是路径字符串（默认 'C:\'），新版本是 common|full|custom。
 * 纯函数，可单测。
 */
export function normalizeScope(raw: string | null): { scope: IndexScope; customPaths?: string } {
  if (!raw) return { scope: 'common' }
  const v = raw.trim()
  if (v === 'common' || v === 'full' || v === 'custom') return { scope: v }
  // 只是一个盘符根（旧默认值）→ 采用新默认「常用目录」，不再默认整盘
  if (/^[a-zA-Z]:\\?$/.test(v)) return { scope: 'common' }
  // 其他历史值当作自定义路径
  return { scope: 'custom', customPaths: v }
}

/**
 * 按 CPU 核数决定扫描档位。纯函数，可单测。
 * 原则：核数越少，同时发起的磁盘请求越少、批量越小、批间停顿越长，
 * 把磁盘让给用户的其他程序。这是「装到弱机器上也不卡」的具体手段。
 */
export function profileForCores(cores: number, auto: boolean): ScanProfile {
  if (!auto) return { concurrency: 4, batchSize: 2000, yieldMs: 0 }
  const n = Number.isFinite(cores) && cores > 0 ? Math.floor(cores) : 4
  if (n <= 2) return { concurrency: 1, batchSize: 300, yieldMs: 40 }
  if (n <= 4) return { concurrency: 2, batchSize: 600, yieldMs: 20 }
  if (n <= 8) return { concurrency: 3, batchSize: 1500, yieldMs: 10 }
  return { concurrency: 4, batchSize: 2000, yieldMs: 8 }
}

export type AppSettings = {
  theme: ThemeSource
  organizeMode: OrganizeMode
  reduceMotion: boolean
  indexScope: IndexScope
  customPaths: string
  viewMode: ViewMode
  iconSize: IconSize
  watchDesktop: boolean
  sidebarCollapsed: boolean
  /** auto = 按 CPU 核数自动降载；off = 全速 */
  scanThrottle: 'auto' | 'off'
  /** 左栏自定义位置，JSON 字符串：[{ label, path }] */
  sidebarLocations: string
  /** 桌面小窗是否显示 */
  miniEnabled: boolean
  /** 浏览页是否显示右侧预览面板 */
  previewEnabled: boolean
  /** 收纳箱分栏的显示顺序（类别 key 数组，用户可长按拖动调整） */
  inboxGroupOrder: string
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'system',
  organizeMode: 'shadow',
  reduceMotion: false,
  indexScope: 'common',
  customPaths: '',
  viewMode: 'list',
  iconSize: 'md',
  watchDesktop: true,
  sidebarCollapsed: false,
  scanThrottle: 'auto',
  sidebarLocations: '',
  miniEnabled: true,
  previewEnabled: false,
  inboxGroupOrder: '',
}

export type SidebarLocation = { label: string; path: string }

export function parseLocations(raw: string | null | undefined): SidebarLocation[] {
  if (!raw) return []
  try {
    const arr = JSON.parse(raw)
    if (!Array.isArray(arr)) return []
    return arr
      .filter((x): x is SidebarLocation => !!x && typeof x.path === 'string' && x.path.length > 0)
      .map((x) => ({ label: typeof x.label === 'string' && x.label ? x.label : x.path, path: x.path }))
  } catch {
    return []
  }
}

export function serializeLocations(list: SidebarLocation[]): string {
  return JSON.stringify(list.map((x) => ({ label: x.label, path: x.path })))
}

// ── 收纳分类 ──
export const CATEGORY_ORDER = ['office', 'app', 'game', 'image', 'archive', 'other'] as const
export type DocCategory = (typeof CATEGORY_ORDER)[number]

export const CATEGORY_LABEL: Record<DocCategory, string> = {
  office: '办公文档',
  app: '软件',
  game: '游戏',
  image: '图片',
  archive: '压缩包',
  other: '其他',
}

const EXT_TO_CATEGORY: Record<string, DocCategory> = {
  // 办公文档：PDF / Word / Excel / PPT 都归这里
  '.pdf': 'office',
  '.doc': 'office',
  '.docx': 'office',
  '.rtf': 'office',
  '.odt': 'office',
  '.wps': 'office',
  '.xls': 'office',
  '.xlsx': 'office',
  '.xlsm': 'office',
  '.csv': 'office',
  '.et': 'office',
  '.ppt': 'office',
  '.pptx': 'office',
  '.pps': 'office',
  '.ppsx': 'office',
  '.dps': 'office',
  // 程序与快捷方式
  '.lnk': 'app',
  '.url': 'app',
  '.exe': 'app',
  '.bat': 'app',
  '.cmd': 'app',
  // 图片 / 压缩包
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.gif': 'image',
  '.bmp': 'image',
  '.webp': 'image',
  '.svg': 'image',
  '.tif': 'image',
  '.tiff': 'image',
  '.heic': 'image',
  '.zip': 'archive',
  '.rar': 'archive',
  '.7z': 'archive',
  '.tar': 'archive',
  '.gz': 'archive',
}

/** 游戏识别的关键词：命中快捷方式名字或它指向的程序路径 */
const GAME_HINT =
  /steam|epicgames|epic games|battle\.net|blizzard|origin|uplay|wegame|riot|gog galaxy|minecraft|valorant|league of legends|genshin|原神|游戏|game|csgo|cs2|dota|pubg|warcraft|hearthstone|diablo|overwatch/i

/**
 * 判断一个条目属于哪一类。
 * 游戏与软件的区分靠「快捷方式名字」和「它指向的程序路径」两个线索，
 * 因为 .lnk 本身看不出是游戏还是普通软件。
 */
export function docCategory(ext: string, name = '', target = ''): DocCategory {
  const byExt = EXT_TO_CATEGORY[ext.toLowerCase()] ?? 'other'
  if (byExt !== 'app') return byExt
  const hay = `${name} ${target}`
  return GAME_HINT.test(hay) ? 'game' : 'app'
}

/** 把文件按类分组，保持 CATEGORY_ORDER 顺序，空组不返回 */
export function groupByCategory<T extends { ext: string; isDir: boolean; name?: string; target?: string }>(
  items: T[],
): { category: DocCategory; label: string; items: T[] }[] {
  const buckets = new Map<DocCategory, T[]>()
  for (const it of items) {
    const c: DocCategory = it.isDir ? 'other' : docCategory(it.ext, it.name ?? '', it.target ?? '')
    const arr = buckets.get(c)
    if (arr) arr.push(it)
    else buckets.set(c, [it])
  }
  return CATEGORY_ORDER.filter((c) => (buckets.get(c)?.length ?? 0) > 0).map((c) => ({
    category: c,
    label: CATEGORY_LABEL[c],
    items: buckets.get(c)!,
  }))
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
