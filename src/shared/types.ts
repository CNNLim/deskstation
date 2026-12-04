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
  /** 是否是文件夹（分组/排序要用） */
  isDir: boolean
  /**
   * move = 搬进收纳箱；skip = 保留不动；hide = 系统图标（从桌面隐藏，不搬文件）
   */
  decision: 'move' | 'skip' | 'hide'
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
  /** 属于哪个收纳位置（空 = 历史记录/默认位置） */
  scope?: string
}

/**
 * 收纳位置：一个「名称 + 来源文件夹 + 自己的收纳箱」。
 * 这是本应用唯一的位置概念，替换掉原来分散的「收纳箱」和「收纳区域」两套。
 */
export type ArchiveLocation = {
  id: string
  name: string
  /** 要整理的目录 */
  source: string
  /** 整理后文件进这里 */
  inbox: string
  /**
   * 这个收纳箱是不是「我们替用户建的」。
   * true = 默认建在 <来源>收纳箱 下，删除收纳箱时可以连这个空文件夹一起删；
   * false = 用户自己指定的现成文件夹，只从列表移除，绝不删文件夹。
   */
  owned?: boolean
}

export const DEFAULT_LOCATION_ID = 'desktop'

/** 默认位置：桌面 → 默认收纳箱 */
export function defaultLocation(defaultInbox: string, desktop: string): ArchiveLocation {
  // 名字取「收纳文件夹」而不是「桌面」：侧栏里已有一个「桌面」入口（桌面本身），
  // 两个都叫桌面会让人分不清哪个是收纳箱（用户反馈过「左边两个桌面重复」）。
  return { id: DEFAULT_LOCATION_ID, name: '收纳文件夹', source: desktop, inbox: defaultInbox }
}

/** 这个收纳箱是不是「我们按 <来源>\收纳箱 建的」 */
export function isDefaultBoxFor(source: string, inbox: string): boolean {
  if (!source || !inbox) return false
  const norm = (s: string): string => s.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  return norm(inbox) === norm(source) + '/收纳箱'
}

export function parseLocations2(raw: string | null | undefined, fallback: ArchiveLocation): ArchiveLocation[] {
  if (!raw) return [fallback]
  try {
    const arr = JSON.parse(raw)
    if (!Array.isArray(arr)) return [fallback]
    const list: ArchiveLocation[] = arr
      .filter((x): x is ArchiveLocation => !!x && typeof x.source === 'string' && typeof x.inbox === 'string')
      .map((x, i) => ({
        id: typeof x.id === 'string' && x.id ? x.id : `loc-${i}`,
        name: typeof x.name === 'string' && x.name ? x.name : `收纳 ${i + 1}`,
        source: x.source,
        inbox: x.inbox,
        // 老版本建的位置没有 owned 字段，但它一定是我们按「<来源>\收纳箱」建的；
        // 这里按路径形状回填，否则用户自己建的自定义收纳箱会删不掉。
        owned: x.owned === true || isDefaultBoxFor(x.source, x.inbox),
      }))
    if (!list.some((x) => x.id === DEFAULT_LOCATION_ID)) list.unshift(fallback)
    // 迁移：老版本的默认位置叫「桌面」，与侧栏的桌面入口重名，统一改成「收纳文件夹」
    for (const x of list) {
      if (x.id === DEFAULT_LOCATION_ID && (x.name === '桌面' || !x.name)) {
        x.name = fallback.name
      }
    }
    return list
  } catch {
    return [fallback]
  }
}

export function serializeLocations2(list: ArchiveLocation[]): string {
  return JSON.stringify(
    list.map((x) => ({ id: x.id, name: x.name, source: x.source, inbox: x.inbox, owned: x.owned === true })),
  )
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
  /** 收纳页排序方式：name|mtime|size|type 加 :asc/:desc */
  organizeSort?: string
  /** 所有收纳箱定义，JSON：[{ id, name, path }] */
  inboxes: string
  /** 当前正在使用的收纳箱 id */
  activeInbox: string
  /** 新手引导是否已看完（'1' = 看过，不再自动弹出） */
  tourDone?: string
}

export const DEFAULT_INBOX_ID = 'default'

export const DEFAULT_SETTINGS: AppSettings = {
  // 默认浅色：不跟随系统。Windows 深色主题下跟随系统会让首次打开变成一片黑，
  // 用户预期「新装的软件是亮的」，深色交给自己去设置里选。
  theme: 'light',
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
  // 新装桌面小窗默认关着：第一次打开界面应该是干净的，
  // 想要就按 Ctrl+Shift+D 或从托盘叫出来，之后会记住。
  miniEnabled: false,
  previewEnabled: false,
  inboxGroupOrder: '',
  inboxes: '',
  activeInbox: DEFAULT_INBOX_ID,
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
export const CATEGORY_ORDER = [
  'office',
  'image',
  'video',
  'audio',
  'archive',
  'setup',
  'code',
  'font',
  'app',
  'game',
  'folder',
  'other',
] as const
export type DocCategory = (typeof CATEGORY_ORDER)[number]

export const CATEGORY_LABEL: Record<DocCategory, string> = {
  office: '文档',
  image: '图片',
  video: '视频',
  audio: '音频',
  archive: '压缩包',
  setup: '安装包',
  code: '代码与数据',
  font: '字体',
  app: '软件',
  game: '游戏',
  folder: '文件夹',
  other: '其他',
}

/** 每个类别一句话说明，界面里直接告诉用户「为什么分到这里」 */
export const CATEGORY_HINT: Record<DocCategory, string> = {
  office: 'PDF / Word / Excel / PPT / 文本',
  image: 'png / jpg / tif / bmp / gif / webp',
  video: 'mp4 / mov / avi / mkv',
  audio: 'mp3 / m4a / wav / flac',
  archive: 'zip / rar / 7z / tar',
  setup: 'exe / msi 等安装程序',
  code: 'json / py / js / xml / sql 等',
  font: 'ttf / otf / woff',
  app: '可执行程序本体',
  game: '识别为游戏的程序',
  folder: '整个文件夹（默认整包不动）',
  other: '其余类型',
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

// 纯文本 / 电子书：都归「文档」（实测 .txt 漏了映射会掉进「其他」）
for (const e of ['.txt', '.log', '.tex', '.epub', '.mobi', '.azw3', '.nfo', '.ini', '.cfg', '.conf']) {
  EXT_TO_CATEGORY[e] = 'office'
}
// 视频
for (const e of ['.mp4', '.mov', '.avi', '.mkv', '.wmv', '.flv', '.webm', '.m4v', '.mpg', '.mpeg', '.rmvb', '.3gp']) {
  EXT_TO_CATEGORY[e] = 'video'
}
// 音频
for (const e of ['.mp3', '.m4a', '.wav', '.flac', '.aac', '.ogg', '.wma', '.aiff', '.ape']) {
  EXT_TO_CATEGORY[e] = 'audio'
}
// 安装包：单独成类，一眼能和「软件本体」区分
for (const e of ['.msi', '.msix', '.appx', '.msu', '.pkg']) {
  EXT_TO_CATEGORY[e] = 'setup'
}
// 代码与数据
for (const e of ['.json', '.xml', '.yaml', '.yml', '.py', '.js', '.ts', '.tsx', '.jsx', '.java', '.c', '.cpp', '.h', '.cs', '.go', '.rs', '.sql', '.sh', '.bat', '.ps1', '.ipynb', '.db', '.sqlite']) {
  EXT_TO_CATEGORY[e] = 'code'
}
// 字体
for (const e of ['.ttf', '.otf', '.woff', '.woff2', '.fon', '.ttc']) {
  EXT_TO_CATEGORY[e] = 'font'
}

const GAME_HINT =
  /steam|epicgames|epic games|battle\.net|blizzard|origin|uplay|wegame|riot|gog galaxy|minecraft|valorant|league of legends|genshin|原神|游戏|game|csgo|cs2|dota|pubg|warcraft|hearthstone|diablo|overwatch/i

/**
 * 判断一个条目属于哪一类。
 * 游戏与软件的区分靠「快捷方式名字」和「它指向的程序路径」两个线索，
 * 因为 .lnk 本身看不出是游戏还是普通软件。
 */
/** 安装程序的名字特征：setup / install / 安装 / 绿化 / 补丁 等 */
const SETUP_HINT = /(setup|installer|install|_x64|_x86|win64|win32|安装|安装包|补丁|绿化|单文件版)/i

export function docCategory(ext: string, name = '', target = ''): DocCategory {
  const e = ext.toLowerCase()
  const byExt = EXT_TO_CATEGORY[e] ?? 'other'
  const hay = `${name} ${target}`
  // .exe 再细分：游戏 > 安装包 > 软件
  if (byExt === 'app') {
    if (GAME_HINT.test(hay)) return 'game'
    if (SETUP_HINT.test(hay)) return 'setup'
    return 'app'
  }
  return byExt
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
  /** 收纳箱目录（在箱内的东西不再重复收纳） */
  inboxDir?: string
  /** 用户可配置的整理规则 */
  rules: OrganizeRules
  /** 本程序自己的文件（安装包/主程序/快捷方式），永不收纳 */
  selfNames?: string[]
  /** inbox = 搬进收纳箱；inplace = 就地按类别归类 */
  mode?: 'inbox' | 'inplace'
}

/** 系统/临时垃圾，任何规则下都不收纳（动了会伤系统或没意义） */
const SYSTEM_NAMES = new Set(['desktop.ini', 'thumbs.db', '.ds_store', 'ntuser.dat'])

const PROGRAM_EXT = new Set(['.exe', '.msi', '.msix', '.appx', '.dll', '.bat', '.cmd', '.ps1', '.vbs'])

/**
 * 整理规则：默认「全都整理」。
 * 早先版本把「装机时已在桌面的文件」永久冻结、把文件夹与快捷方式一律跳过，
 * 结果新装的电脑上什么都整理不了，应用等于没用。现在改成默认全收，
 * 用户自己在设置里挑出不整理的类别/名字/扩展名。
 */
/** 一个收纳箱：可以建多个，各自独立命名与位置 */
export type InboxDef = { id: string; name: string; path: string }

/** 解析收纳箱列表；空值时给出默认收纳箱 */
export function parseInboxes(raw: string | null | undefined, defaultPath: string): InboxDef[] {
  const def: InboxDef = { id: DEFAULT_INBOX_ID, name: '默认收纳箱', path: defaultPath }
  if (!raw) return [def]
  try {
    const arr = JSON.parse(raw)
    if (!Array.isArray(arr)) return [def]
    const list = arr
      .filter((x): x is InboxDef => !!x && typeof x.path === 'string' && x.path.length > 0)
      .map((x, i) => ({
        id: typeof x.id === 'string' && x.id ? x.id : `inbox-${i}`,
        name: typeof x.name === 'string' && x.name ? x.name : `收纳箱 ${i + 1}`,
        path: x.path,
      }))
    // 保证默认收纳箱始终存在（用户删不掉它）
    if (!list.some((x) => x.id === DEFAULT_INBOX_ID)) list.unshift(def)
    return list
  } catch {
    return [def]
  }
}

/** 解析「收纳区域」列表：只存用户额外加进来的文件夹（桌面始终存在，不存进来） */
export function parseAreas(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const arr = JSON.parse(raw)
    if (!Array.isArray(arr)) return []
    return arr.filter((x): x is string => typeof x === 'string' && x.length > 0)
  } catch {
    return []
  }
}

export function serializeInboxes(list: InboxDef[]): string {
  return JSON.stringify(list.map((x) => ({ id: x.id, name: x.name, path: x.path })))
}

export type OrganizeRules = {
  /** 文件夹也整理 */
  organizeFolders: boolean
  /** 快捷方式（.lnk/.url）也整理 */
  organizeShortcuts: boolean
  /** 程序（.exe/.msi 等）也整理 */
  organizePrograms: boolean
  /** 文件名包含这些关键词就不整理（例如 Project、正在用） */
  excludeNames: string[]
  /** 这些扩展名不整理 */
  excludeExts: string[]
  /** 这些文件夹里的东西一律不整理（浏览选择，不用手打关键词） */
  excludeDirs: string[]
  /** 超过这个大小（MB）不整理；0 表示不限 */
  maxSizeMB: number
}

export const DEFAULT_RULES: OrganizeRules = {
  organizeFolders: true,
  organizeShortcuts: true,
  organizePrograms: true,
  excludeNames: [],
  excludeExts: ['.tmp', '.part', '.crdownload', '.download'],
  excludeDirs: [],
  maxSizeMB: 0,
}

export function parseRules(raw?: string | null): OrganizeRules {
  if (!raw) return { ...DEFAULT_RULES }
  try {
    const j = JSON.parse(raw) as Partial<OrganizeRules>
    return {
      organizeFolders: j.organizeFolders !== false,
      organizeShortcuts: j.organizeShortcuts !== false,
      organizePrograms: j.organizePrograms !== false,
      excludeNames: Array.isArray(j.excludeNames) ? j.excludeNames.filter((x) => typeof x === 'string') : [],
      excludeExts: Array.isArray(j.excludeExts) ? j.excludeExts.filter((x) => typeof x === 'string') : [],
      excludeDirs: Array.isArray(j.excludeDirs) ? j.excludeDirs.filter((x) => typeof x === 'string') : [],
      maxSizeMB: typeof j.maxSizeMB === 'number' && j.maxSizeMB >= 0 ? j.maxSizeMB : 0,
    }
  } catch {
    return { ...DEFAULT_RULES }
  }
}

export function serializeRules(r: OrganizeRules): string {
  return JSON.stringify({
    organizeFolders: r.organizeFolders,
    organizeShortcuts: r.organizeShortcuts,
    organizePrograms: r.organizePrograms,
    excludeNames: r.excludeNames,
    excludeExts: r.excludeExts,
    excludeDirs: r.excludeDirs,
    maxSizeMB: r.maxSizeMB,
  })
}

/**
 * 收纳决策的唯一入口。纯函数，可单测。
 *
 * 默认「什么都能收」（文件夹、快捷方式、程序都算），只有下面这些才跳过：
 *  - 已经在收纳箱里
 *  - 系统/临时垃圾（desktop.ini、thumbs.db 等）
 *  - 本程序自己的文件（安装包/主程序/自己的快捷方式）
 *  - 用户在规则里点名不要的（名字关键词 / 扩展名 / 超过大小上限）
 *  - 用户的规则关掉了对应类别（文件夹/快捷方式/程序）
 */
export function decideOrganize(
  f: DecideInput,
  ctx: DecideCtx,
): { decision: 'move' | 'skip'; reason: string } {
  const lowerName = f.name.toLowerCase()
  const ext = (f.ext || '').toLowerCase()
  const rules = ctx.rules ?? DEFAULT_RULES

  if (ctx.inboxDir && f.path.toLowerCase().startsWith(ctx.inboxDir.toLowerCase())) {
    return { decision: 'skip', reason: '已在收纳箱' }
  }
  if (SYSTEM_NAMES.has(lowerName)) {
    return { decision: 'skip', reason: '系统文件，不动' }
  }
  // 隐藏文件与以 . 开头的配置不碰（由调用方另行过滤，这里再兜一层）
  if (lowerName.startsWith('.')) return { decision: 'skip', reason: '隐藏/配置文件，不动' }

  const self = ctx.selfNames ?? []
  if (self.some((s) => lowerName.includes(s.toLowerCase()))) {
    return { decision: 'skip', reason: '这是本程序自己的文件' }
  }

  // 用户点名不整理的文件夹：里面的东西不搬；这个文件夹本身也不搬；
  // 包含它的上级文件夹同样不搬（否则会连它一起带走）。
  const norm = (s: string): string => s.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  const selfPath = norm(f.path)
  for (const dir of rules.excludeDirs ?? []) {
    const d = norm(dir)
    if (!d) continue
    if (selfPath === d) return { decision: 'skip', reason: '这个文件夹在你设置的不整理清单里' }
    if (selfPath.startsWith(d + '/')) return { decision: 'skip', reason: '在不整理的文件夹里面' }
    if (d.startsWith(selfPath + '/')) return { decision: 'skip', reason: '包含了你设为不整理的文件夹，整包不动' }
  }

  for (const key of rules.excludeNames) {
    const k = key.trim().toLowerCase()
    if (k && lowerName.includes(k)) return { decision: 'skip', reason: `按你的规则跳过（含「${key}」）` }
  }

  const exts = rules.excludeExts.map((e) => (e.startsWith('.') ? e : `.${e}`)).map((e) => e.toLowerCase())
  if (exts.includes(ext)) return { decision: 'skip', reason: `按你的规则跳过（${ext}）` }

  if (f.isDir && !rules.organizeFolders) return { decision: 'skip', reason: '规则设为不整理文件夹' }
  // 就地整理（整理某个文件夹）时，已有的子文件夹一律保持原样：
  // 把文件夹塞进「其他」只会打乱用户自己的结构，这不是「合理分类」。
  if (f.isDir && ctx.mode === 'inplace') {
    return { decision: 'skip', reason: '已有文件夹，保持原样（只归类散落的文件）' }
  }
  const isShortcut = ext === '.lnk' || ext === '.url'
  if (isShortcut && !rules.organizeShortcuts) return { decision: 'skip', reason: '规则设为不整理快捷方式' }
  const isProgram = PROGRAM_EXT.has(ext)
  if (isProgram && !rules.organizePrograms) return { decision: 'skip', reason: '规则设为不整理程序' }

  if (rules.maxSizeMB > 0 && !f.isDir && f.size > rules.maxSizeMB * 1024 * 1024) {
    return { decision: 'skip', reason: `超过 ${rules.maxSizeMB} MB，按规则跳过` }
  }

  // 分类理由直接写清会进哪个文件子夹，用户一眼能对上
  const cat = docCategory(ext, f.name, (f as { target?: string }).target ?? '')
  const label = CATEGORY_LABEL[cat]
  if (f.isDir) return { decision: 'move', reason: `文件夹，整包收进「${label}」` }
  if (isShortcut) return { decision: 'move', reason: '快捷方式' }
  if (isProgram) return { decision: 'move', reason: `程序，收进「${label}」` }
  if (f.name.startsWith('~$') || f.name.startsWith('.~')) {
    return { decision: 'move', reason: 'Office 临时文件' }
  }
  return { decision: 'move', reason: `收进「${label}」` }
}

/** 1-2 字符查询用 LIKE，3 字符以上用 FTS5 trigram */
export function pickSearchMode(q: string): 'like' | 'fts' {
  return Array.from(q.trim()).length >= 3 ? 'fts' : 'like'
}

/** FTS5 查询串转义：整体包成短语，内部引号翻倍 */
export function toFtsQuery(q: string): string {
  return '"' + q.trim().replace(/"/g, '""') + '"'
}

/**
 * 每个收纳位置的「整理偏好」。
 *
 * 用户不只是要「能整理」，还要能决定「哪些整理、哪些永远不动」：
 *  - disabledCategories：整类排除（比如不想让任何图片进收纳箱）
 *  - excluded：逐个文件/文件夹的「永不整理」名单（按路径，跨次运行有效）
 */
export type OrgPrefs = {
  disabledCategories: string[]
  excluded: string[]
}

export const DEFAULT_ORG_PREFS: OrgPrefs = { disabledCategories: [], excluded: [] }

/** 从 settings 里的原始字符串解析；坏数据一律退回默认，不让它把界面搞崩 */
export function parseOrgPrefs(raw?: string | null): OrgPrefs {
  if (!raw) return { ...DEFAULT_ORG_PREFS }
  try {
    const o = JSON.parse(raw) as Partial<OrgPrefs>
    const dc = Array.isArray(o.disabledCategories)
      ? o.disabledCategories.filter((x): x is string => typeof x === 'string')
      : []
    const ex = Array.isArray(o.excluded) ? o.excluded.filter((x): x is string => typeof x === 'string') : []
    return { disabledCategories: dc, excluded: ex }
  } catch {
    return { ...DEFAULT_ORG_PREFS }
  }
}

export function serializeOrgPrefs(p: OrgPrefs): string {
  return JSON.stringify({ disabledCategories: p.disabledCategories, excluded: p.excluded })
}
