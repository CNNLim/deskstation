import { app, BrowserWindow, shell, nativeTheme, globalShortcut } from 'electron'
import { dirname, join } from 'node:path'
import { readdir, stat } from 'node:fs/promises'
import { appendFileSync, mkdirSync, existsSync } from 'node:fs'
import os from 'node:os'
import { appPaths } from './paths'
import { applyPendingFresh, applyVersionReset, captureLaunchState, consumeReinstallMarker, markFreshStarted } from './first-run'
import {
  openDb,
  addBaseline,
  getSetting,
  setSetting,
  upsertFiles,
  countFiles,
  rebuildFts,
  catchUpFts,
  drainFts,
  ftsCount,
  getDirMtime,
  listChildDirs,
  upsertDir,
  pruneChildDirs,
  removeMissingIn,
  readRules,
} from './db'
import { registerIpc, watchNativeTheme, broadcastTheme } from './ipc'
import { lockWindowZoom } from './zoom-lock'
import { scanAll, readDirLive } from './scanner'
import { applyOrganize, undoAllMoves, writeRestorePlan } from './organize'
import {
  createMiniWindow,
  destroyMini,
  showPanel,
  togglePanel,
  saveBoundsNow as saveMiniBoundsNow,
  openPanel,
  pinnedFolders as readPinnedFolders,
  reassertOnTop,
  listPanels as readPanelsForTop,
  pinnedFiles as readPinnedFiles,
  pinFile,
  openTodoPanel,
  hidePanel,
} from './mini'
import { createTray, refreshTray, destroyTray, hasTray, type TrayCtx } from './tray'
import { ensureShortcutIcon } from './shortcut-icon'
import { registerPreviewScheme, handlePreviewProtocol } from './preview'
import { initOfficeCache, pruneOfficeCache } from './office-preview'
import { todoEnabled } from './todo'

// 预览协议必须在 app ready 之前注册为特权协议
registerPreviewScheme()
// 启动后清一下过期的 Office 转换缓存（不阻塞启动）
setTimeout(() => {
  void pruneOfficeCache(200)
}, 8000)
import { watchMany, type WatchHandle } from './watcher'
import { getIcons, forgetIconsIn, initIconCache, clearIconMemoryCache, iconCacheStats } from './icons'
import type { IndexState, IndexScope, ThemeSource } from '../shared/types'
import { profileForCores, normalizeScope, parseInboxes, DEFAULT_INBOX_ID } from '../shared/types'

let mainWindow: BrowserWindow | null = null

/**
 * 开发版与安装版必须分得清（用户要求：「我电脑环境为什么还有开发版，你要做好区分」）。
 *
 * 区分方式：
 *   · 数据分开：开发版用 %USERPROFILE%\DeskStation-dev，安装版用 %USERPROFILE%\DeskStation
 *     —— 开发调试永远不会污染用户真实的账本、待办和设置
 *   · 桌面不隔离：开发版看的是真实桌面（isolateDesktop=false），否则没法试用整理功能
 *   · 标题带后缀：窗口标题写「桌面工作站（开发版）」，一眼知道开的是哪个
 */
const IS_DEV_BUILD = !app.isPackaged
const DEV_DATA_ROOT = join(app.getPath('home'), 'DeskStation-dev')
const paths = appPaths(
  app.getPath('home'),
  process.env['DESKSTATION_DATA'] || (IS_DEV_BUILD ? DEV_DATA_ROOT : undefined),
  app.getPath('desktop'),
  !IS_DEV_BUILD,
)

/**
 * 隔离运行时（测试）把 Chromium 的 userData 也指到隔离目录。
 *
 * 不这么做的后果：所有实例共用 %APPDATA%\DeskStation 里的缓存与单实例锁，
 * 多套测试连着跑时互相抢锁 —— 表现为「窗口起不来」「Unable to move the cache」，
 * 每次失败的还是不同用例（随机）。这是测试抖动的真正原因。
 */
if (process.env['DESKSTATION_DATA']) {
  try {
    const ud = join(paths.dataRoot, 'userdata')
    mkdirSync(ud, { recursive: true })
    app.setPath('userData', ud)
  } catch {
    /* 拿不到就退回默认 */
  }
}

// Office 转 PDF 的缓存目录（预览 Word/Excel/PPT 用）
initOfficeCache(join(paths.dataDir, 'office-cache'))

/**
 * 「以全新状态开始」的真正执行点。
 *
 * 必须放在 openDb **之前**：用户上次点了「全新开始」会留一个标记文件，
 * 这里趁还没有任何句柄指向索引库，把 data / inbox / logs 整体改名到
 * backup-时间戳，再建空目录 —— 旧数据一条不删，随时能找回。
 *
 * 放在开库之后做的后果：句柄还指着被改名的文件，后续写入会跑进备份里。
 */
const freshResult = applyPendingFresh(paths)
if (freshResult.applied) {
  console.log(`[首次启动] 已按用户选择以全新状态开始，旧数据备份在 ${freshResult.backup}`)
} else if (freshResult.error) {
  console.error(`[首次启动] 全新开始失败：${freshResult.error}`)
}

/**
 * 安装器刚跑过？读到标记就当一次新装（读一次就删）。
 *
 * 必须放在 captureLaunchState **之前**：标记文件本身不该被算成「旧数据」，
 * 否则一台从没用过的电脑装完第一次启动就会误弹「要不要沿用上次的数据」。
 */
const installedJustNow = consumeReinstallMarker(paths)

// 抓一次「启动瞬间是否已有数据」——必须早于 openDb，也必须早于索引器
captureLaunchState(paths)

const db = openDb(paths.dbPath)

/**
 * 如果刚才执行了「以全新状态开始」，要在**新库**里记一笔：
 *  · freshStartedAt —— 让界面知道这次是全新开始的（不再问「要不要全新开始」）
 *  · lastFreshBackup —— 旧数据备份在哪，界面上能告诉用户
 */
if (freshResult.applied) {
  markFreshStarted(db, freshResult.backup)
}

/**
 * 这次启动是不是「装了新版本」（首次安装或重装都算）。
 * 必须在读主题、建小窗之前算出来：它决定外观恢复出厂、小窗不弹也不还原。
 */
const freshInstall = applyVersionReset(db, app.getVersion(), {
  skipOnboarding: process.env['DS_SKIP_FIRST_RUN'] === '1',
  // 安装器跑过一次（哪怕版本号没变）也按新装处理
  force: installedJustNow,
  paths,
})
if (freshInstall) {
  console.log(
    installedJustNow
      ? '[首次启动] 检测到刚安装过（安装器标记），已恢复默认外观与小窗状态'
      : '[首次启动] 版本变化，已恢复默认外观与小窗状态',
  )
}

const state: IndexState = {
  phase: 'idle',
  seen: 0,
  total: 0,
  startedAt: null,
  finishedAt: null,
  error: null,
}

let scanning = false
let lastEmit = 0
let abortFlag = { aborted: false }
let watcher: WatchHandle | null = null
let normalPriority = 0
/** 真正退出时才允许窗口关闭；平时关主界面只是收起来 */
let isQuitting = false
/** 监测启动那一刻桌面上已有的东西：自动模式下永不搬它们 */
let autoSnapshot: Set<string> | null = null
let organizeTimer: NodeJS.Timeout | null = null
let organizing = false

/**
 * 不建索引的「噪音目录」——开发/运行时产物，不是用户内容。
 *
 * 不加这些，桌面项目文件夹里的 node_modules / out / dist 会被整棵扫进索引，
 * 数量能到几万条，既拖慢索引，又把「最近动过」挤满构建产物
 * （用户看到的就是一屏 mini-*.js、index-*.js）。
 */
const NOISE_DIRS = [
  'node_modules',
  '.vite',
  '.git',
  '.cache',
  'dist',
  'release',
  '__pycache__',
  '.next',
  '.nuxt',
  'target',
  'build',
]

const SKIP_DIRS = [
  'C:\\Windows',
  'C:\\ProgramData',
  'C:\\$Recycle.Bin',
  'C:\\System Volume Information',
  'C:\\Recovery',
  'C:\\PerfLogs',
]

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p)
    return true
  } catch {
    return false
  }
}

/**
 * 索引范围。
 * 默认 common：只扫你自己的目录，几十秒内完成，弱机器也扛得住。
 * full：整盘，用户显式选择才做。
 */
function rootsForScope(): string[] {
  const scope = (getSetting(db, 'indexScope') as IndexScope) ?? 'common'
  const home = paths.home

  if (scope === 'full') return ['C:\\']

  if (scope === 'custom') {
    return (getSetting(db, 'customPaths') ?? '')
      .split(/[\n;]/)
      .map((s) => s.trim())
      .filter(Boolean)
  }

  // 注意：这里不能出现硬编码盘符/目录。换到别人的电脑（装在别的盘、没有 C:\File）
  // 那条路径不存在还白白拖慢扫描。
  return [
    paths.desktop,
    paths.publicDesktop, // 装好的软件快捷方式大多在公共桌面，不扫就会出现「桌面一堆图标、软件里看不到」
    join(home, 'Downloads'),
    join(home, 'Documents'),
    join(home, 'Pictures'),
    join(home, 'Videos'),
    join(home, 'Music'),
  ].filter((d) => {
    try {
      return existsSync(d)
    } catch {
      return false
    }
  })
}

/**
 * 降载档位：按核数取档（纯函数在 shared 里，有单测覆盖）。
 * 弱机器（≤4 核）：并发 2、批量 600、每批停 20ms —— 磁盘让给别的程序。
 */
function throttleProfile(): { concurrency: number; batchSize: number; yieldMs: number } {
  const auto = getSetting(db, 'scanThrottle') !== 'off'
  return profileForCores(os.cpus().length || 4, auto)
}

function lowerProcessPriority(): void {
  try {
    normalPriority = os.getPriority(process.pid)
    os.setPriority(process.pid, os.constants.priority.PRIORITY_BELOW_NORMAL)
  } catch {
    /* 某些环境不允许改优先级，忽略即可 */
  }
}

function restoreProcessPriority(): void {
  try {
    os.setPriority(process.pid, normalPriority || os.constants.priority.PRIORITY_NORMAL)
  } catch {
    /* ignore */
  }
}

/**
 * 设置迁移：把旧版本存的 indexScope（路径字符串）规整成新枚举，
 * 否则设置页会因为值不匹配而显示成空。
 */
function migrateSettingsOnce(): void {
  const raw = getSetting(db, 'indexScope')
  const fixed = normalizeScope(raw)
  if (raw !== fixed.scope) setSetting(db, 'indexScope', fixed.scope)
  if (fixed.customPaths && !getSetting(db, 'customPaths')) {
    setSetting(db, 'customPaths', fixed.customPaths)
  }
}

/**
 * 首次运行时给左栏播种两个常用位置（下载、文献库）。
 * 之后用户可以自己增删——所以只是播种，不是写死。
 */
async function seedSidebarLocationsOnce(): Promise<void> {
  if (getSetting(db, 'sidebarLocations') !== null) return
  const home = paths.home
  const candidates = [join(home, 'Downloads'), 'C:\\File']
  const list: { label: string; path: string }[] = []
  for (const p of candidates) {
    if (await exists(p)) list.push({ label: p, path: p })
  }
  setSetting(db, 'sidebarLocations', JSON.stringify(list))
}

async function seedBaselineOnce(): Promise<void> {
  if (getSetting(db, 'baselineDone') === '1') return
  try {
    const entries = await readdir(paths.desktop, { withFileTypes: true })
    addBaseline(
      db,
      entries.map((e) => join(paths.desktop, e.name)),
    )
    setSetting(db, 'baselineDone', '1')
  } catch {
    /* 桌面读不到就先不建基线，不影响启动 */
  }
}

function emit(force = false): void {
  const now = Date.now()
  if (!force && now - lastEmit < 350) return
  lastEmit = now
  for (const w of BrowserWindow.getAllWindows()) {
    w.webContents.send('index:progress', { ...state })
  }
}

async function scanRoots(roots: string[], force: boolean): Promise<{ files: number; dirs: number }> {
  let files = 0
  let dirs = 0
  let batches = 0
  const prof = throttleProfile()

  const onBatch = (rows: Parameters<typeof upsertFiles>[1]): void => {
    try {
      upsertFiles(db, rows)
      batches++
      if (batches % 10 === 0) catchUpFts(db)
    } catch (e) {
      state.error = String(e)
    }
  }

  for (const root of roots) {
    if (abortFlag.aborted) break
    if (!(await exists(root))) continue

    const r = await scanAll({
      root,
      // 目录名命中噪音名单的一律不递归（比整条路径更稳：项目放哪都能识别）
      noRecurseNames: NOISE_DIRS,
      noRecurse: SKIP_DIRS,
      force,
      signal: abortFlag,
      concurrency: prof.concurrency,
      batchSize: prof.batchSize,
      yieldMs: prof.yieldMs,
      getDirMtime: (p) => getDirMtime(db, p),
      childDirs: (p) => listChildDirs(db, p),
      onDir: (p, parent, mtime, aliveDirs, aliveFiles) => {
        try {
          upsertDir(db, p, parent, mtime)
          pruneChildDirs(db, p, aliveDirs)
          removeMissingIn(db, p, aliveFiles)
        } catch (e) {
          state.error = String(e)
        }
      },
      onBatch,
      onProgress: (seen) => {
        state.seen = files + dirs + seen
        emit()
      },
    })

    files += r.files
    dirs += r.dirs
    state.seen = files + dirs
    emit(true)
  }

  return { files, dirs }
}

/**
 * 索引。
 *  - auto        启动时用。上次扫过且未过期就跳过；否则增量。
 *  - incremental 增量刷新（靠目录 mtime 台账，没变过的层不读盘）。
 *  - full        忽略台账，逐层重读。
 */
function startIndex(mode: 'auto' | 'incremental' | 'full' = 'auto'): void {
  if (scanning) return

  const have = countFiles(db)

  // auto = 每次都做增量。
  // 曾经有过「12 小时内跳过」的规则，那是全盘重扫时代的权宜之计：
  // 它会让「应用关闭期间新建的文件」在启动后查不到，是正确性 bug。
  // 现在增量只要一秒左右（只 stat 目录、只重读变化的层），没有必要再跳过。
  if (mode === 'auto' && have === 0) {
    // 全新机器：直接走首次扫描
  }

  const force = mode === 'full'

  scanning = true
  abortFlag = { aborted: false }
  state.phase = 'scanning'
  state.seen = 0
  state.startedAt = Date.now()
  state.finishedAt = null
  state.error = null
  lowerProcessPriority()
  emit(true)

  const run = async (): Promise<void> => {
    const t0 = Date.now()
    const roots = rootsForScope()

    const r1 = await scanRoots(roots, force)
    state.seen = r1.files + r1.dirs
    emit(true)

    try {
      if (countFiles(db) > 0 && ftsCount(db) === 0) rebuildFts(db)
      else drainFts(db)
    } catch (e) {
      state.error = String(e)
    }

    setSetting(db, 'lastScanAt', String(Date.now()))
    setSetting(db, 'lastScanMs', String(Date.now() - t0))
    setSetting(db, 'lastScanMode', mode)
    state.phase = 'ready'
    // 注意：增量只扫到变化的层，所以不能用本次扫到的条数当总数，要读库
    state.total = countFiles(db)
    state.seen = state.total
    state.finishedAt = Date.now()
    emit(true)
  }

  run()
    .catch((e) => {
      state.phase = 'error'
      state.error = String(e)
      emit(true)
    })
    .finally(() => {
      scanning = false
      abortFlag = { aborted: false }
      restoreProcessPriority()
    })
}

/** 暂停当前扫描（中断；「继续」= 再来一次增量） */
function pauseIndex(): void {
  abortFlag.aborted = true
  state.phase = 'idle'
  state.error = '已暂停'
  emit(true)
}

/**
 * FTS 追平去抖。
 *
 * 为什么需要它：refreshDir 每收到一次目录变化就 catchUpFts(db, 5000)。
 * 桌面上文件频繁增删（下载、解压、编辑器保存）时，这会**反复写数据库**，
 * 对一个只读浏览的场景来说是很不值得的磁盘写放大 —— 用户明确要求
 * 「检索要降低对我们硬盘的损伤」。
 *
 * 改成：变化先记一个脏标记，最多每 3 秒真正追一次，空闲后不需要再追。
 * 检索结果的实时性几乎不受影响（3 秒内仍然可查），但写入次数大幅下降。
 */
let ftsDirty = false
let ftsTimer: NodeJS.Timeout | null = null
function scheduleCatchUpFts(): void {
  ftsDirty = true
  if (ftsTimer) return
  ftsTimer = setTimeout(() => {
    ftsTimer = null
    if (!ftsDirty) return
    ftsDirty = false
    try {
      catchUpFts(db, 5000)
    } catch {
      /* 追平失败不影响下一次 */
    }
  }, 3000)
}

async function refreshDir(dir: string): Promise<void> {
  const rows = await readDirLive(dir)
  try {
    upsertFiles(db, rows)
    removeMissingIn(db, dir, rows.map((r) => r.path))
  } catch (e) {
    state.error = String(e)
  }
  forgetIconsIn(dir)
  // 去抖后再追 FTS（原因见 scheduleCatchUpFts）
  scheduleCatchUpFts()

  // 桌面变了 → 安排一次自动收纳（延迟 5 秒，等文件写完）
  if (dir.toLowerCase() === paths.desktop.toLowerCase()) scheduleAutoOrganize()

  for (const w of BrowserWindow.getAllWindows()) {
    w.webContents.send('fs:changed', { dir })
  }
}

/** 记录「此刻桌面上有什么」，自动模式据此判断哪些是启动之后新来的 */
async function takeDesktopSnapshot(): Promise<void> {
  try {
    const rows = await readDirLive(paths.desktop)
    autoSnapshot = new Set(rows.map((r) => r.path.toLowerCase()))
  } catch {
    autoSnapshot = new Set()
  }
}

/**
 * 安排一次自动收纳。
 * 为什么要延迟：文件刚落进桌面时可能还在被写入，立刻搬会搬走半个文件。
 * 5 秒后再跑，配合 minAgeMs 双保险。
 */
function scheduleAutoOrganize(): void {
  if (getSetting(db, 'organizeMode') !== 'auto') return
  if (organizeTimer) clearTimeout(organizeTimer)
  organizeTimer = setTimeout(() => {
    organizeTimer = null
    void runAutoOrganize()
  }, 5000)
}

/** 串行执行：并发跑会出现同一文件被记账多次 */
async function runAutoOrganize(): Promise<void> {
  if (organizing) return
  const modeNow = getSetting(db, 'organizeMode')
  if (modeNow !== 'auto') return
  // fail-safe：快照没准备好（null 或空）就一律不搬。
  // 空集合等于「没有排除项」，一旦快照读取失败就会把所有存量文件都搬走——
  // 这种事已经发生过（1.bmp 和安装说明被搬进收纳箱），所以这里必须宁可不动。
  if (!autoSnapshot || autoSnapshot.size === 0) {
    await takeDesktopSnapshot()
    if (!autoSnapshot || autoSnapshot.size === 0) {
      logOrganize(`跳过：快照为空（无法区分“桌面为空”与“读取失败”）`)
      return
    }
  }
  organizing = true
  try {
    const r = await applyOrganize(db, paths.desktop, paths.inbox, readRules(db), undefined, {
      minAgeMs: 4000,
      exclude: autoSnapshot,
      // 自动模式是用户在设置里主动开的，算用户授权；但 organizeMode 必须是 auto
      userInitiated: true,
    })
    logOrganize(`执行完毕 mode=${modeNow} 快照=${autoSnapshot.size} 搬走=${r.moved} 跳过=${r.skipped} 失败=${r.failed}`)
    writeRestorePlan(db, paths.dataDir, paths.inbox)
    if (r.moved > 0) {
      for (const w of BrowserWindow.getAllWindows()) {
        w.webContents.send('organize:auto', { moved: r.moved })
      }
    }
  } catch (e) {
    state.error = String(e)
  } finally {
    organizing = false
  }
}

function startWatcher(): void {
  watcher?.close()
  watcher = null
  // 每次（重新）开始监测都重新拍快照：
  // 切到自动模式的那一刻桌面上有什么，就永远不会被自动搬走
  void takeDesktopSnapshot()

  if (getSetting(db, 'watchDesktop') === '0') return

  const home = paths.home
  const dirs = [paths.desktop, join(home, 'Downloads'), 'C:\\File']
  watcher = watchMany(dirs, (dir) => void refreshDir(dir), 1500)
}

/**
 * 内存守护。
 *
 * 用户反馈「长时间打开会导致电脑重启」。查到的真实原因是图标缓存没有上限
 * （已改成 LRU）。为了以后不再出现同类问题，这里再加一层兜底：
 *
 *  · 每 5 分钟看一次主进程 RSS
 *  · 超过软阈值（700MB）就主动清图标内存缓存 + 清过期预览缓存
 *  · 超过硬阈值（1200MB）再记一条告警，方便事后排查
 *
 * 只释放缓存，不动任何用户数据：图标清掉会重新生成（磁盘缓存还在），
 * 预览清掉会重新转一次，文件和索引都不受影响。
 */
function startMemoryGuard(): NodeJS.Timeout {
  const SOFT_MB = 700
  const HARD_MB = 1200
  const EVERY = 5 * 60 * 1000
  return setInterval(() => {
    try {
      const rssMb = Math.round(process.memoryUsage().rss / 1024 / 1024)
      if (rssMb < SOFT_MB) return
      const stats = iconCacheStats()
      clearIconMemoryCache()
      void pruneOfficeCache(200)
      console.log(
        `[内存守护] RSS ${rssMb}MB 超过软阈值 ${SOFT_MB}MB，已清图标缓存（原有 ${stats.memory} 条）`,
      )
      if (rssMb >= HARD_MB) {
        console.warn(`[内存守护] RSS ${rssMb}MB 超过硬阈值 ${HARD_MB}MB，建议排查`)
      }
    } catch {
      /* 守护自己绝不能把应用搞崩 */
    }
  }, EVERY)
}

export function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 620,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#000000' : '#ffffff',
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#00000000',
      symbolColor: nativeTheme.shouldUseDarkColors ? '#c8c8cc' : '#5a5a60',
      height: 44,
    },
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Chromium 内置 PDF 阅读器需要 plugins 才可用，否则 <embed> 里是空白
      plugins: true,
    },
  })

  /**
   * 关掉 Chromium 自己的缩放通道（触摸板捏合 / Ctrl+滚轮 / Ctrl+加减）。
   *
   * 用户反馈「笔记本上长按拖动小窗，小窗会自动缩放变大」——
   * 小窗只是位置在变，尺寸由主进程 setBounds 控制，不可能自己变大；
   * 看着变大是整页被捏合放大了。台式机用鼠标永远碰不到这条路径。
   */
  lockWindowZoom(win)

  /**
   * 兜底显示：正常路径是 ready-to-show 一响就 show()。
   * 但实测出现过「进程在、主窗口 hidden」——双击图标像没反应（用户报「打不开软件」）。
   * 所以再加两道保险：页面加载完就显示；4 秒后不管怎样都显示出来。
   */
  let shown = false
  const showOnce = (): void => {
    if (shown || win.isDestroyed()) return
    shown = true
    win.show()
  }
  win.once('ready-to-show', showOnce)
  win.webContents.once('did-finish-load', () => setTimeout(showOnce, 200))
  setTimeout(showOnce, 4_000)

  /*
   * 标题上留个记号，用户一眼能分清开的是哪一个（用户要求「开发版与安装包
   * 里的测试版要有区分」）：
   *   · 开发版（npm start / 未打包）→ 桌面工作站（开发版）
   *   · 安装包装出来的 → 桌面工作站（测试版）——发给用户的必然是测试版
   */
  win.on('page-title-updated', (e) => e.preventDefault())
  win.setTitle(IS_DEV_BUILD ? '桌面工作站（开发版）' : '桌面工作站（测试版）')

  // 有托盘时，关掉主界面只是收起（常驻工具的正常行为），退出走托盘菜单
  win.on('close', (e) => {
    if (!isQuitting && hasTray()) {
      e.preventDefault()
      win.hide()
    }
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }

  return win
}

/**
 * 把「总在最上方」的小窗重新抬起来。
 * 主窗口被激活后，floating 层级的小窗会退到它下面 —— 用户看到的就是「小窗被挡住」。
 */
function keepMiniOnTop(): void {
  try {
    for (const p of readPanelsForTop()) {
      if (p.key) reassertOnTop(p.key)
    }
  } catch {
    /* 没有小窗就算了 */
  }
}

/** 主界面：关掉只是收起来，不退出——托盘里还能叫回来 */
function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    mainWindow = createMainWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
  // 主窗口刚被抬到前面，把「总在最上方」的小窗再抬一次
  keepMiniOnTop()
}

/** 收纳相关事件写日志：出问题时能回溯「谁在什么时候搬了什么」 */
function logOrganize(msg: string): void {
  try {
    appendFileSync(join(paths.dataDir, 'organize.log'), `${new Date().toISOString()}  ${msg}\n`)
  } catch {
    /* 日志失败不影响功能 */
  }
}

/** 预热某个目录的图标缓存（取图标要起进程，先用掉这段时间，列表就不会等它） */async function warmDirIcons(dir: string): Promise<void> {
  try {
    const rows = await readDirLive(dir)
    const targets = rows.filter((r) => !r.isDir).slice(0, 80).map((r) => r.path)
    if (targets.length > 0) await getIcons(targets, 'normal')
  } catch {
    /* 预热失败不影响功能 */
  }
}

function miniCtx(): { db: typeof db; preloadPath: string; rendererUrl?: string } {
  return {
    db,
    preloadPath: join(__dirname, '../preload/index.js'),
    rendererUrl: process.env['ELECTRON_RENDERER_URL'],
  }
}

function createMini(): void {
  const w = createMiniWindow(miniCtx())
  /**
   * 新装：只把窗建好（热键 / 托盘能唤出），但不显示、不还原任何面板。
   * 第一次打开软件，桌面上不该凭空多出一个小窗 —— 用户按快捷键再看。
   */
  if (freshInstall) return
  if (getSetting(db, 'miniEnabled') !== '0') {
    w.once('ready-to-show', () => showPanel(''))
  }
  // 上次钉住的文件夹面板，重启后还原
  for (const folder of readPinnedFolders(db)) {
    try {
      const p = openPanel(miniCtx(), folder)
      p.once('ready-to-show', () => showPanel(folder))
    } catch {
      /* 文件夹可能已经不存在，跳过 */
    }
  }
  // 上次开着待办面板的话，启动后恢复
  try {
    if (todoEnabled(db)) openTodoPanel(miniCtx())
  } catch {
    /* 打不开就算了，不影响其他功能 */
  }
  // 上次钉住的**文件**小窗也要还原（软件快捷方式 / 文档）
  for (const file of readPinnedFiles(db)) {
    try {
      const p = pinFile(miniCtx(), file)
      p.once('ready-to-show', () => showPanel('file:' + file.toLowerCase()))
    } catch {
      /* 文件可能已经不存在，跳过 */
    }
  }
}

function trayCtx(): TrayCtx {
  return {
    db,
    showMain: showMainWindow,
    showTodo: () => {
      openTodoPanel(miniCtx())
    },
    hideTodo: () => {
      hidePanel('todo')
    },
    onOrganizeModeChange: () => {
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send('settings:changed', {})
    },
    onQuit: () => {
      isQuitting = true
      app.quit()
    },
  }
}

function createTrayWithApi(): void {
  createTray(trayCtx())
}

function refreshTrayWithApi(): void {
  refreshTray(trayCtx())
}

function registerHotkeys(): void {
  // Ctrl+Shift+D 显隐小窗；Ctrl+Shift+Space 唤起主界面（设计 U5）
  for (const [accel, fn] of [
    ['Control+Shift+D', () => {
      togglePanel('')
      refreshTrayWithApi()
    }],
    ['Control+Shift+Space', showMainWindow],
  ] as [string, () => void][]) {
    try {
      const ok = globalShortcut.register(accel, fn)
      if (!ok) console.warn('[hotkey] 注册失败，可能被其他软件占用:', accel)
    } catch (e) {
      console.warn('[hotkey] 注册异常:', accel, e)
    }
  }
}

/**
 * 卸载前复原：把账本里所有未还原的搬运全部搬回原处。
 *
 * 为什么要单独做一个入口：
 *  - 用户要求「卸载之后原本桌面的东西应该复原，归纳改动全部还原回去」
 *  - 这个动作必须在安装程序删除文件之前完成，所以由 NSIS 卸载钩子调用：
 *    DeskStation.exe --restore-all
 *
 * 必须放在单实例锁之前：卸载时应用很可能正开着，走普通启动会被锁挡住直接退出。
 * 也绝不删除收纳箱里的东西——那里是用户数据。
 */
const RESTORE_ALL_FLAG = '--restore-all'

async function runRestoreAllAndExit(): Promise<void> {
  // undoAllMoves / openDb 都是静态导入（动态导入同一模块会被打包器判为无效并告警）
  const p = appPaths(app.getPath('home'), process.env['DESKSTATION_DATA'] || undefined, app.getPath('desktop'))
  const log = (s: string): void => {
    try {
      mkdirSync(p.logsDir, { recursive: true })
      appendFileSync(join(p.logsDir, 'uninstall-restore.log'), `${new Date().toISOString()} ${s}\n`)
    } catch {
      /* 写不了日志也不能影响复原 */
    }
  }
  try {
    const db = openDb(p.dbPath)
    const r = await undoAllMoves(db)
    log(`复原完成 还原=${r.restored} 失败=${r.failed}`)
    for (const s of r.skipped) log(`  跳过 ${s.name}: ${s.reason}`)
    console.log(`[restore-all] 已还原 ${r.restored} 个，失败 ${r.failed} 个`)
  } catch (e) {
    log('复原异常: ' + String(e))
    console.error('[restore-all] 失败:', e)
  }
  app.exit(0)
}

if (process.argv.includes(RESTORE_ALL_FLAG)) {
  void app.whenReady().then(() => runRestoreAllAndExit())
} else {
  void startApp()
}

async function startApp(): Promise<void> {
  const gotLock = app.requestSingleInstanceLock()
  if (!gotLock) {
    app.quit()
    return
  }
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
    }
  })

  void app.whenReady().then(async () => {
    const savedTheme = (getSetting(db, 'theme') as ThemeSource) ?? 'light'
    nativeTheme.themeSource = savedTheme
    watchNativeTheme()

    await seedBaselineOnce()
    await seedSidebarLocationsOnce()
    migrateSettingsOnce()

    // 注意顺序：这里不能调 showMainWindow()，它会在 mainWindow 为空时先建一个，
    // 紧接着下面又建一个 → 出现两个一模一样的窗口。主窗口只在这里建一次。
    registerIpc({
      db,
      state,
      paths,
      startIndex: (mode?: 'auto' | 'incremental' | 'full') => startIndex(mode ?? 'incremental'),
      pauseIndex,
      restartWatcher: startWatcher,
      showMainWindow,
      refreshTray: () => refreshTrayWithApi(),
      // 品牌菜单里的「退出」走这里：和托盘菜单一样先置退出标志，再 app.quit()
      quit: () => {
        isQuitting = true
        app.quit()
      },
    })

    mainWindow = createMainWindow()

    // 应用上次选择的收纳箱（多收纳箱：path 一旦切换，所有整理目标自动跟着走）
    {
      const list = parseInboxes(getSetting(db, 'inboxes'), paths.inbox)
      const activeId = getSetting(db, 'activeInbox') ?? DEFAULT_INBOX_ID
      const cur = list.find((x) => x.id === activeId) ?? list[0]
      if (cur) paths.inbox = cur.path
    }

    // 预览协议：把 dspreview:// 映射到真实文件（只读、只允许真实存在的文件）
    handlePreviewProtocol()

    // 图标磁盘缓存：第二次之后启动不用再起 PowerShell，列表能立刻带图标
    initIconCache(paths.dataDir)

    // 长期运行的内存兜底（图标缓存满了会自己回收，不会一直涨）
    startMemoryGuard()

    // 主窗口一建好就预热桌面/收纳箱的图标：
    // 取图标要起一个 PowerShell 进程（约 400ms），预热之后首次列表就能秒回，不会「先空一下」。
    void warmDirIcons(paths.desktop)
    void warmDirIcons(paths.inbox)

    // 主窗口就绪后再建小窗 / 托盘 / 热键（这三样都只建一次）
    createMini()
    createTrayWithApi()
    // 让桌面/开始菜单快捷方式指向「内容哈希命名」的图标文件，绕开 Windows 图标缓存
    {
      const r = ensureShortcutIcon(dirname(process.execPath), join(process.resourcesPath, 'icon.ico'))
      if (r.note) console.log(`[图标] ${r.note}`)
    }    registerHotkeys()

    setTimeout(() => {
      startIndex('auto')
      startWatcher()
      broadcastTheme()
    }, 800)

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        mainWindow = createMainWindow()
      }
    })
  })

  app.on('window-all-closed', () => {
    watcher?.close()
    // 有托盘就是常驻应用：窗口全关也不退出，靠托盘菜单退出
    if (hasTray()) return
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('before-quit', () => {
    isQuitting = true
    // 退出前把小窗位置强制落盘（不能只靠 moved 事件）
    saveMiniBoundsNow()
    globalShortcut.unregisterAll()
    destroyTray()
    destroyMini()
  })
}
