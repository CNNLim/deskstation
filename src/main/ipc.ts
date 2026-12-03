import { ipcMain, shell, nativeTheme, BrowserWindow, dialog, clipboard, app } from 'electron'
import { execFileSync } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { join, dirname, extname } from 'node:path'
import os from 'node:os'
import { basename } from 'node:path'
import { stat, cp, mkdir, readdir, rmdir } from 'node:fs/promises'
import type { Db } from './db'
import {
  insertMove,
  getSetting, setSetting, listMoves, countFiles, countDirs, ftsCount, upsertFiles, removeMissingIn, clearIndex, markHidden, isHiddenPath, recentFiles, listDir, countMovesToday, readRules, writeRules, markMoveUndone, } from './db'
import { detectHidden, forgetHidden } from './hidden'
import { listShellIcons, setShellIconVisible, clsidFromPath } from './shell-icons'
import { detectFirstRun, requestFresh, markKeptLegacy, collectStats } from './first-run'
import { getIcons, forgetIconsIn } from './icons'
import { listTodos, addTodo, setTodoDone, setTodoPriority, setTodoText, removeTodo, todoEnabled, setTodoEnabled } from './todo'
import { checkForUpdate, downloadUpdate, effectiveUpdateUrl, lastCheck, openUpdatesDir, runInstaller, updatesDirOf } from './updater'
import { effectiveSiteUrl, openSite } from './site'
import { hidePanel, showPanel, fitMiniHeight, getMiniWindow, resetMiniPos, openPanel, closePanel, pinnedFolders, listPanels, resetMiniSizing, isPinnedTop, setPinnedTop, pinFile, unpinFile, pinnedFiles, isDockTop, isAutoHide, setDockTop, setAutoHide, setExpanded, openTodoPanel, dockEdge, setDockEdge, isPinOpen, setPinOpen, userMoved, resizePanel, pinFiles, unpinFiles, snapEdge, openCategoryPanel, beginDrag, endDrag, enforceDragSize, dockStateOf, noteDragPos } from './mini'
import { trayInfo } from './tray'
import { readPreview } from './preview'
import { readDirLive } from './scanner'
import { searchFiles, recent } from './search'
import {
  applyOrganize, applyOrganizeTo, applyOrganizeInPlace, listCandidates, listDesktopCandidates, undoMove, undoAllMoves, reconcileMoves, writeRestorePlan, } from './organize'
import type { AppSettings, IndexState, OrganizeMode, ThemeSource, ViewMode, IconSize, IndexScope, FileRow } from '../shared/types'
// 这几个是运行时要用到的值（不是类型），不能用 import type
import { docCategory, CATEGORY_LABEL, parseOrgPrefs, serializeOrgPrefs } from '../shared/types'
import {
  DEFAULT_SETTINGS,
  DEFAULT_INBOX_ID,
  DEFAULT_LOCATION_ID,
  parseRules,
  parseInboxes,
  serializeInboxes,
  parseAreas,
  parseLocations2,
  serializeLocations2,
} from '../shared/types'
import type { ArchiveLocation } from '../shared/types'
import type { InboxDef } from '../shared/types'
import { appPaths } from './paths'

export type Ctx = {
  db: Db
  state: IndexState
  paths: ReturnType<typeof appPaths>
  startIndex: (mode?: 'auto' | 'incremental' | 'full') => void
  pauseIndex: () => void
  restartWatcher?: () => void
  showMainWindow?: () => void
  refreshTray?: () => void
  /** 真正退出（和托盘菜单里那条走同一套收尾逻辑） */
  quit?: () => void
}

/** 列出注册表某个键下的子键名（用 reg.exe，避免引入原生模块） */
function listSubKeys(key: string): string[] {
  try {
    const r = execFileSync('reg', ['query', key], { encoding: 'utf8', windowsHide: true })
    const out: string[] = []
    for (const line of r.split(/\r?\n/)) {
      const m = line.match(/App Paths\\([^\\]+)$/)
      if (m && m[1]) out.push(m[1])
    }
    return out
  } catch {
    return []
  }
}

/** 读注册表键的默认值 */
function readRegDefault(key: string): string {
  try {
    const r = execFileSync('reg', ['query', key, '/ve'], { encoding: 'utf8', windowsHide: true })
    const m = r.match(/REG_SZ\s+(.+)$/m)
    return m && m[1] ? m[1].trim() : ''
  } catch {
    return ''
  }
}

/** 给 .lnk 补上它指向的程序路径：分类「软件 / 游戏」和快速启动都要用 */
/** 某个收纳位置的整理偏好（不存在就返回默认） */
function readPrefs(database: Db, id: string): { disabledCategories: string[]; excluded: string[] } {
  return parseOrgPrefs(getSetting(database, 'orgPrefs:' + id))
}

/**
 * 安全闸：隔离运行时（DESKSTATION_DATA 有值），整理目标必须落在隔离目录里。
 * 越界一律拒绝，宁可整理失败，也绝不搬用户真实的桌面文件。
 */
/**
 * 「只许看、不许动」开关。
 *
 * DS_NO_ORGANIZE=1 时，整理动作直接拒绝。
 * 用于「需要用真实数据启动应用做验证」的场合 —— 防止脚本把真实桌面搬空。
 * 还原（undoAll / restoreByPath）不受影响：那是把文件放回去，方向相反。
 */
/**
 * 只读 UI 模式：允许看界面，但不许改用户数据（探针/截图专用）。
 *
 * 事故经过（真实发生，必须留记录）：
 *   我用真实数据目录跑探针看「欢迎框长什么样」，按文字找「继续」按钮，
 *   定位失败后点到了「以全新状态开始」→ 写了 fresh-pending 标记 →
 *   下次启动把真实数据整体改名到 backup-*，索引器重建、随后整理把 36 个文件
 *   搬进了新收纳箱。用户桌面从 40 项变成 4 项（已全部还原）。
 * 教训：只读验证不能靠「我小心点」，要让程序自己拒绝。
 */
function assertWritable(action: string): void {
  if (process.env['DS_READONLY_UI'] === '1') {
    throw new Error(`DS_READONLY_UI=1：只读模式，拒绝执行「${action}」`)
  }
}

function assertOrganizeAllowed(): void {
  if (process.env['DS_READONLY_UI'] === '1') {
    throw new Error('DS_READONLY_UI=1：只读模式，拒绝整理文件')
  }
  if (process.env['DS_NO_ORGANIZE'] === '1') {
    throw new Error('已启用 DS_NO_ORGANIZE：当前为只读验证模式，不允许整理文件')
  }
}

function assertSandboxOnly(dir: string, root: string): void {
  const override = process.env['DESKSTATION_DATA']
  if (!override) return
  if (!dir.toLowerCase().startsWith(root.toLowerCase())) {
    throw new Error('[安全闸] 隔离运行时禁止操作隔离目录之外的路径：' + dir)
  }
}

/**
 * 还原之后自动重建系统图标缓存（防抖：短时间内多次还原只跑一次）。
 * 文件被搬走再搬回来时，Windows 的图标缓存会留在「这个路径没有图」的状态，
 * 桌面就显示成白纸。文件本身是好的，只要让缓存重建即可。
 */
let iconRefreshTimer: NodeJS.Timeout | null = null
function refreshIconCacheSoon(dir: string): void {
  try {
    forgetIconsIn(dir)
  } catch {
    /* 清自己的缓存失败不影响主流程 */
  }
  if (iconRefreshTimer) return
  iconRefreshTimer = setTimeout(() => {
    iconRefreshTimer = null
    try {
      const exe = join(process.env['WINDIR'] ?? 'C:\\Windows', 'System32', 'ie4uinit.exe')
      if (existsSync(exe)) {
        spawn(exe, ['-show'], { detached: true, stdio: 'ignore', windowsHide: true }).unref()
      }
    } catch {
      /* 系统没有这个工具就算了 */
    }
  }, 800)
}

function withShortcutTargets(rows: FileRow[]): FileRow[] {
  return rows.map((r) => {
    if (r.ext !== '.lnk') return r
    try {
      const link = shell.readShortcutLink(r.path)
      return { ...r, target: link.target || '' }
    } catch {
      return r
    }
  })
}

export function registerIpc(ctx: Ctx): void {
  const { db, paths } = ctx

  // 同步快照：preload 在页面脚本前读走，首帧就能用对主题/视图，避免「先按默认画一遍再跳」
  ipcMain.on('boot:snapshot', (e) => {
    e.returnValue = {
      theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
      viewMode: (getSetting(db, 'viewMode') as ViewMode) ?? 'list',
      iconSize: (getSetting(db, 'iconSize') as IconSize) ?? 'md',
      sidebarCollapsed: getSetting(db, 'sidebarCollapsed') === '1',
      reduceMotion: getSetting(db, 'reduceMotion') === '1',
      // 浏览页排序（默认按修改时间倒序）
      ...(() => {
        const raw = getSetting(db, 'browseSort') ?? 'mtime:desc'
        const [k, dir] = raw.split(':')
        const key = ['mtime', 'name', 'size', 'type'].includes(k ?? '') ? k : 'mtime'
        return { fileSort: key, fileSortDesc: dir !== 'asc' }
      })(),
    }
  })

  /**
   * 修复图标显示。
   *
   * 背景：文件被搬走再搬回来之后，Windows 的图标/缩略图缓存里还留着
   * 「那个路径现在没有图」的旧记录，桌面就会显示成白纸图标。
   * 文件本身是好的（魔数、快捷方式目标都正常），只是缓存没跟上。
   *
   * 这里做两件事：
   *  1) 清掉我们自己的图标缓存（按目录失效）
   *  2) 调用微软自带的 ie4uinit.exe 重建系统图标缓存（不需要管理员、不删任何文件）
   * 不用删 IconCache.db，也不用重启资源管理器——那样会让桌面闪一下。
   */
  ipcMain.handle('app:refreshIcons', async (_e, dir: unknown) => {
    try {
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send('fs:changed', {})
      forgetIconsIn(typeof dir === 'string' && dir ? dir : paths.desktop)
      forgetIconsIn(paths.inbox)
      const exe = join(process.env['WINDIR'] ?? 'C:\\Windows', 'System32', 'ie4uinit.exe')
      if (existsSync(exe)) {
        // -show 让系统重新生成图标缓存（官方支持的参数）
        spawn(exe, ['-show'], { detached: true, stdio: 'ignore', windowsHide: true }).unref()
        // 再补一个专门清图标缓存的参数（旧系统上是 -ClearIconCache）
        spawn(exe, ['-ClearIconCache'], { detached: true, stdio: 'ignore', windowsHide: true }).unref()
      }
      return { ok: true }
    } catch (e) {
      return { ok: false, error: String(e) }
    }
  })

  /**
   * 退出应用。
   *
   * 主界面关掉只是收进托盘（常驻工具的正常行为），所以「退出」必须单独一条通道，
   * 而且要和托盘菜单走同一套收尾（先把小窗位置落盘，再 app.quit）。
   */
  /** 打开官网：设置里的 siteUrl → 打包内置 → 安装包自带静态站 */
  ipcMain.handle('site:open', () => openSite(db))
  ipcMain.handle('site:info', () => ({ url: effectiveSiteUrl(db) }))
  ipcMain.handle('site:setUrl', (_e, url: unknown) => {
    const u = typeof url === 'string' ? url.trim() : ''
    if (u && !/^https?:\/\//i.test(u)) return { ok: false, error: '官网地址要以 http(s):// 开头' }
    setSetting(db, 'siteUrl', u)
    return { ok: true }
  })

  ipcMain.handle('app:quit', () => {
    if (ctx.quit) {
      ctx.quit()
      return true
    }
    app.quit()
    return true
  })

  /**
   * 更新：界面先拿 info 渲染（当前版本 / 更新源目录 / 上次检查结果），
   * 用户点「检查更新」再走 update:check 真去比对。
   */
  ipcMain.handle('update:info', () => ({
    current: app.getVersion(),
    dir: updatesDirOf(paths.dataDir),
    url: effectiveUpdateUrl(db),
    last: lastCheck(db),
  }))

  ipcMain.handle('update:check', (_e, force: unknown) =>
    checkForUpdate({ db, dataDir: paths.dataDir, force: force !== false }),
  )

  ipcMain.handle('update:download', (_e, url: unknown, version: unknown) => {
    const u = typeof url === 'string' ? url.trim() : ''
    const v = typeof version === 'string' ? version : app.getVersion()
    if (!/^https?:\/\//i.test(u)) return { ok: false, error: '下载地址必须以 http(s):// 开头' }
    return downloadUpdate(paths.dataDir, u, v)
  })

  ipcMain.handle('update:install', (_e, file: unknown) => runInstaller(typeof file === 'string' ? file : ''))

  ipcMain.handle('update:openDir', () => openUpdatesDir(paths.dataDir))

  ipcMain.handle('update:setUrl', (_e, url: unknown) => {
    const u = typeof url === 'string' ? url.trim() : ''
    if (u && !/^https?:\/\//i.test(u)) {
      return { ok: false, error: '更新源地址要以 http(s):// 开头，留空则用本地更新源' }
    }
    setSetting(db, 'updateUrl', u)
    // 换了源就把上次结果作废，避免界面还显示旧源的结论
    setSetting(db, 'updateLastCheck', '')
    return { ok: true }
  })

  ipcMain.handle('app:paths', () => ({
    desktop: paths.desktop,
    publicDesktop: paths.publicDesktop,
    dataDir: paths.dataDir,
    inbox: paths.inbox,
  }))

  /**
   * 索引库真实体积：index.db + WAL + SHM。
   * 之前设置页里写的是 fmtSize(0)，永远显示 0 B —— 那是个占位符没接上。
   */
  ipcMain.handle('db:size', () => {
    let total = 0
    for (const f of [paths.dbPath, paths.dbPath + '-wal', paths.dbPath + '-shm']) {
      try {
        total += statSync(f).size
      } catch {
        /* 文件可能还没生成 */
      }
    }
    return { bytes: total }
  })

  ipcMain.handle('index:state', () => ctx.state)
  ipcMain.handle('index:start', (_e, mode: unknown) => {
    const m = mode === 'full' ? 'full' : mode === 'auto' ? 'auto' : 'incremental'
    ctx.startIndex(m)
    return ctx.state
  })
  ipcMain.handle('index:count', () => countFiles(db))
  ipcMain.handle('index:pause', () => {
    ctx.pauseIndex()
    return ctx.state
  })

  ipcMain.handle('index:reset', () => {
    // 只清索引元数据，不碰用户文件
    clearIndex(db)
    ctx.startIndex('incremental')
    return { ok: true, state: ctx.state }
  })

  ipcMain.handle('index:stats', () => ({
    rows: countFiles(db),
    fts: ftsCount(db),
    dirs: countDirs(db),
    lastScanMs: Number(getSetting(db, 'lastScanMs') ?? '0'),
    lastScanMode: getSetting(db, 'lastScanMode') ?? '',
    cores: os.cpus().length,
  }))

  ipcMain.handle('search:query', (_e, q: unknown) => {
    if (typeof q !== 'string') return []
    const query = q.slice(0, 200)
    return searchFiles(db, query)
  })

  ipcMain.handle('file:list', async (_e, parent: unknown) => {
    if (typeof parent !== 'string') return { rows: [], icons: {} }
    // 桌面是「用户桌面 + 公共桌面」的合并视图：装好的软件快捷方式大多在公共桌面，
    // 只看用户桌面会出现「桌面上一堆图标，软件里一个都没有」。
    const isDesktop = parent.toLowerCase() === paths.desktop.toLowerCase()
    // 浏览一律以磁盘为准：索引只用于搜索，不能拿它当目录真相，
    // 否则删掉的文件会以「幽灵行」留在界面上。
    const live = await readDirLive(parent)
    if (live.length > 0) {
      try {
        upsertFiles(db, live)
        removeMissingIn(db, parent, live.map((r) => r.path))
      } catch {
        /* 入库失败不影响显示 */
      }
    }
    // 隐藏/系统条目：探测一次，记库，之后一律过滤
    const hidden = await detectHidden(parent)
    if (hidden.length > 0) markHidden(db, hidden)
    let merged = live
    if (isDesktop && existsSync(paths.publicDesktop)) {
      // 公共桌面（所有用户共享）里的快捷方式也要显示出来
      try {
        const pub = await readDirLive(paths.publicDesktop)
        const seen = new Set(live.map((r) => r.name.toLowerCase()))
        for (const r of pub) {
          if (r.name.toLowerCase() === 'desktop.ini') continue
          if (seen.has(r.name.toLowerCase())) continue
          merged = [...merged, r]
        }
      } catch {
        /* 没有公共桌面就跳过 */
      }
    }
    const rows = withShortcutTargets(merged.filter((r) => !isHiddenPath(db, r.path)))

    // 图标随列表一起返回：避免「先出列表、再一块块补图标」的视觉刷新。
    // 只取前 80 个文件（可见区域足够），其余滚动时再补。
    let icons: Record<string, string> = {}
    try {
      const targets = rows
        .filter((r) => !r.isDir)
        .slice(0, 80)
        .map((r) => r.path)
      if (targets.length > 0) icons = await getIcons(targets, 'normal')
    } catch {
      icons = {}
    }

    return { rows, icons }
  })

  ipcMain.handle('file:preview', async (_e, target: unknown) => {
    if (typeof target !== 'string' || !target) return { ok: false, error: '路径无效' }
    try {
      const info = await readPreview(target)
      return { ok: true, info }
    } catch (e) {
      return { ok: false, error: String(e) }
    }
  })

  ipcMain.handle('file:icons', async (_e, paths: unknown, size: unknown) => {
    if (!Array.isArray(paths)) return {}
    const list = paths.filter((p): p is string => typeof p === 'string').slice(0, 200)
    const sz = size === 'large' ? 'large' : 'normal'
    return getIcons(list, sz)
  })

  ipcMain.handle('dialog:pickFolder', async () => {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    const res = win
      ? await dialog.showOpenDialog(win, { properties: ['openDirectory'], title: '选择要在工作站里显示的位置' })
      : await dialog.showOpenDialog({ properties: ['openDirectory'], title: '选择要在工作站里显示的位置' })
    if (res.canceled || res.filePaths.length === 0) return null
    return res.filePaths[0]
  })

  ipcMain.handle('file:recent', () => recent(db, 8))

  ipcMain.handle('file:open', async (_e, target: unknown) => {
    if (typeof target !== 'string') return { ok: false, error: '路径无效' }
    try {
      await stat(target)
    } catch {
      return { ok: false, error: '文件不存在或已被移走' }
    }
    const err = await shell.openPath(target)
    return err ? { ok: false, error: err } : { ok: true }
  })

  ipcMain.handle('file:reveal', async (_e, target: unknown) => {
    if (typeof target !== 'string') return { ok: false }
    shell.showItemInFolder(target)
    return { ok: true }
  })

  ipcMain.handle('organize:candidates', () => listDesktopCandidates(db, paths.desktop, paths.inbox, readRules(db)))

  ipcMain.handle('organize:apply', async (_e, only: unknown) => {
    const onlyPaths = Array.isArray(only) ? only.filter((x): x is string => typeof x === 'string') : undefined
    assertOrganizeAllowed()
    assertSandboxOnly(paths.desktop, paths.dataRoot)
    assertSandboxOnly(paths.inbox, paths.dataRoot)
    const r = await applyOrganize(db, paths.desktop, paths.inbox, readRules(db), onlyPaths, {
      scope: DEFAULT_LOCATION_ID,
      userInitiated: true,
    })
    // 刷新「卸载复原清单」：卸载器照着它把文件搬回原处
    writeRestorePlan(db, paths.dataDir, paths.inbox)
    return r
  })

  // 任意文件夹（盘里的目录）整理：在原目录内按类别建子文件夹
  ipcMain.handle('organize:folderCandidates', async (_e, dir: unknown) => {
    if (typeof dir !== 'string' || !dir) return []
    return listCandidates(db, dir, { inboxDir: paths.inbox, rules: readRules(db) })
  })

  ipcMain.handle('organize:folderApply', async (_e, dir: unknown, only: unknown) => {
    if (typeof dir !== 'string' || !dir) return { ok: false, error: '目录无效' }
    const onlyPaths = Array.isArray(only) ? only.filter((x): x is string => typeof x === 'string') : undefined
    const r = await applyOrganizeInPlace(db, dir, paths.inbox, readRules(db), onlyPaths, undefined, true)
    writeRestorePlan(db, paths.dataDir, paths.inbox)
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('fs:changed', { dir })
    return { ok: true, ...r }
  })

  // 整理规则（哪些整理、哪些不整理）
  ipcMain.handle('organize:getRules', () => readRules(db))
  ipcMain.handle('organize:setRules', (_e, rules: unknown) => {
    if (!rules || typeof rules !== 'object') return { ok: false }
    writeRules(db, parseRules(JSON.stringify(rules)))
    return { ok: true }
  })

  // ── 收纳箱管理（可建多个，各自命名与位置）──────────────────
  /**
   * 切换当前收纳箱：直接改 paths.inbox。
   * 所有使用 paths.inbox 的地方（整理目标、图标预热、文件列表）自动跟着走。
   */
  const applyActiveInbox = (id: string): { ok: boolean; error?: string } => {
    const st = inboxState()
    const found = st.list.find((x) => x.id === id)
    if (!found) return { ok: false, error: '找不到这个收纳箱' }
    setSetting(db, 'activeInbox', id)
    paths.inbox = found.path
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('fs:changed', { dir: paths.inbox })
    return { ok: true }
  }

  /** 读取所有收纳箱 + 当前使用哪个 */
  const inboxState = (): { list: InboxDef[]; activeId: string } => {
    const list = parseInboxes(getSetting(db, 'inboxes'), paths.inbox)
    const activeId = getSetting(db, 'activeInbox') ?? DEFAULT_INBOX_ID
    return { list, activeId: list.some((x) => x.id === activeId) ? activeId : DEFAULT_INBOX_ID }
  }

  ipcMain.handle('inbox:list', () => inboxState())

  ipcMain.handle('inbox:add', async (_e, name: unknown, dir: unknown) => {
    if (typeof dir !== 'string' || !dir) return { ok: false, error: '请先选择位置' }
    const st = inboxState()
    const id = `inbox-${Date.now().toString(36)}`
    const label = typeof name === 'string' && name.trim() ? name.trim() : '新收纳箱'
    const next = [...st.list, { id, name: label, path: dir }]
    setSetting(db, 'inboxes', serializeInboxes(next))
    return { ok: true, id }
  })

  ipcMain.handle('inbox:rename', (_e, id: unknown, name: unknown) => {
    if (typeof id !== 'string' || typeof name !== 'string' || !name.trim()) return { ok: false }
    const st = inboxState()
    const next = st.list.map((x) => (x.id === id ? { ...x, name: name.trim() } : x))
    setSetting(db, 'inboxes', serializeInboxes(next))
    return { ok: true }
  })

  ipcMain.handle('inbox:remove', (_e, id: unknown) => {
    if (typeof id !== 'string') return { ok: false }
    if (id === DEFAULT_INBOX_ID) return { ok: false, error: '默认收纳箱不能删除' }
    const st = inboxState()
    // 只移除「定义」，绝不动磁盘上的文件
    const next = st.list.filter((x) => x.id !== id)
    setSetting(db, 'inboxes', serializeInboxes(next))
    if (st.activeId === id) applyActiveInbox(DEFAULT_INBOX_ID)
    return { ok: true }
  })

  ipcMain.handle('inbox:setActive', (_e, id: unknown) => {
    if (typeof id !== 'string') return { ok: false }
    return applyActiveInbox(id)
  })

  /** 把收纳箱内容整份复制到桌面（用户明确要求的兜底备份） */
  ipcMain.handle('inbox:backupToDesktop', async () => {
    const st = inboxState()
    const cur = st.list.find((x) => x.id === st.activeId) ?? st.list[0]
    if (!cur) return { ok: false, error: '没有可备份的收纳箱' }
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '')
    const target = join(paths.desktop, `桌面工作站-收纳箱备份-${stamp}`)
    try {
      await cp(cur.path, target, { recursive: true, force: true })
      return { ok: true, path: target }
    } catch (e) {
      return { ok: false, error: String(e) }
    }
  })

  // ── 收纳区域：桌面 + 用户自己加进来的文件夹 ────────────────
  /** 读区域列表：桌面永远在第一个，且不可删除 */
  const areaList = (): { areas: { path: string; name: string; isDesktop: boolean }[]; inbox: string } => {
    const extra = parseAreas(getSetting(db, 'organizeAreas'))
    return {
      areas: [
        { path: paths.desktop, name: '收纳文件夹', isDesktop: true },
        ...extra.map((x) => ({ path: x, name: basename(x) || x, isDesktop: false })),
      ],
      inbox: paths.inbox,
    }
  }

  ipcMain.handle('areas:list', () => areaList())

  ipcMain.handle('areas:add', (_e, dir: unknown) => {
    if (typeof dir !== 'string' || !dir) return { ok: false, error: '请先选择文件夹' }
    const list = parseAreas(getSetting(db, 'organizeAreas'))
    if (list.some((x) => x.toLowerCase() === dir.toLowerCase())) return { ok: true }
    if (dir.toLowerCase() === paths.desktop.toLowerCase()) return { ok: true }
    setSetting(db, 'organizeAreas', JSON.stringify([...list, dir]))
    return { ok: true }
  })

  ipcMain.handle('areas:remove', (_e, dir: unknown) => {
    if (typeof dir !== 'string') return { ok: false }
    const list = parseAreas(getSetting(db, 'organizeAreas'))
    setSetting(db, 'organizeAreas', JSON.stringify(list.filter((x) => x.toLowerCase() !== dir.toLowerCase())))
    return { ok: true }
  })

  /** 某个区域的候选清单：桌面走「搬进收纳箱」，其它文件夹走「就地按类别归类」 */
  ipcMain.handle('organize:areaCandidates', async (_e, dir: unknown) => {
    const d = typeof dir === 'string' && dir ? dir : paths.desktop
    const isDesktop = d.toLowerCase() === paths.desktop.toLowerCase()
    return listCandidates(db, d, { inboxDir: isDesktop ? paths.inbox : undefined, rules: readRules(db) })
  })

  /** 整理某个区域 */
  ipcMain.handle('organize:applyArea', async (_e, dir: unknown, only: unknown) => {
    const d = typeof dir === 'string' && dir ? dir : paths.desktop
    const onlyPaths = Array.isArray(only) ? only.filter((x): x is string => typeof x === 'string') : undefined
    const isDesktop = d.toLowerCase() === paths.desktop.toLowerCase()
    const r = isDesktop
      ? await applyOrganize(db, paths.desktop, paths.inbox, readRules(db), onlyPaths, {
          scope: DEFAULT_LOCATION_ID,
          userInitiated: true,
        })
      : await applyOrganizeInPlace(db, d, paths.inbox, readRules(db), onlyPaths, undefined, true)
    writeRestorePlan(db, paths.dataDir, paths.inbox)
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('fs:changed', { dir: d })
    return { ok: true, ...r }
  })

  // ── 收纳位置（唯一的「位置」概念：名称 + 来源 + 自己的收纳箱）──────
  const locFallback = (): ArchiveLocation => ({
    id: DEFAULT_LOCATION_ID,
    name: '收纳文件夹',
    source: paths.desktop,
    inbox: paths.inbox,
  })

  /** 读所有收纳位置（桌面永远在第一个） */
  const locList = (): ArchiveLocation[] => parseLocations2(getSetting(db, 'archiveLocations'), locFallback())

  const locSave = (list: ArchiveLocation[]): void =>
    setSetting(db, 'archiveLocations', serializeLocations2(list))

  ipcMain.handle('loc:list', () => locList())

  /**
   * 新建收纳位置：用户给出名称、来源文件夹、（可选）收纳箱位置。
   * 不传 inbox 时，默认在该文件夹里建一个「收纳箱」子目录——直观、在资源管理器里也看得见。
   */
  ipcMain.handle('loc:add', async (_e, name: unknown, source: unknown, inbox: unknown) => {
    if (typeof source !== 'string' || !source) return { ok: false, error: '请先选择要整理的文件夹' }
    const list = locList()
    if (list.some((x) => x.source.toLowerCase() === source.toLowerCase())) {
      return { ok: false, error: '这个文件夹已经在列表里了' }
    }
    const id = `loc-${Date.now().toString(36)}`
    const label = typeof name === 'string' && name.trim() ? name.trim() : basename(source) || '新收纳位置'
    const box = typeof inbox === 'string' && inbox ? inbox : join(source, '收纳箱')
    try {
      await mkdir(box, { recursive: true })
    } catch (e) {
      return { ok: false, error: '建收纳箱失败：' + String(e) }
    }
    // 默认收纳箱（<来源>\收纳箱）是我们替用户建的，删除收纳箱时可以连空文件夹一起删；
    // 用户自己指定的现成文件夹则 owned=false，只从列表移除，绝不删文件夹。
    const owned = !(typeof inbox === 'string' && inbox)
    locSave([...list, { id, name: label, source, inbox: box, owned }])
    // 通知所有窗口：侧栏/收纳页的标签栏要立刻出现这个新位置
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('loc:changed', {})
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('fs:changed', {})
    return { ok: true, id, inbox: box }
  })

  ipcMain.handle('loc:rename', (_e, id: unknown, name: unknown) => {
    if (typeof id !== 'string' || typeof name !== 'string' || !name.trim()) return { ok: false }
    locSave(locList().map((x) => (x.id === id ? { ...x, name: name.trim() } : x)))
    return { ok: true }
  })

  /** 自底向上删掉空目录；返回是否删到了整个根目录。有内容的目录绝不碰。 */
  const removeEmptyTree = async (root: string): Promise<boolean> => {
    const walk = async (dir: string): Promise<boolean> => {
      let entries
      try {
        entries = await readdir(dir, { withFileTypes: true })
      } catch {
        return false
      }
      let empty = true
      for (const e of entries) {
        if (e.isDirectory()) {
          const gone = await walk(join(dir, e.name))
          if (!gone) empty = false
        } else {
          empty = false
        }
      }
      if (!empty) return false
      try {
        await rmdir(dir)
        return true
      } catch {
        return false
      }
    }
    return walk(root)
  }

  ipcMain.handle('loc:delete', async (_e, id: unknown) => {
    if (typeof id !== 'string') return { ok: false, error: '参数不对' }
    // 默认收纳文件夹允许「清空并还原」，但不允许从列表移除（它承载桌面收纳）
    if (id === DEFAULT_LOCATION_ID) {
      await reconcileMoves(db)
      const r = await undoAllMoves(db, undefined, paths.desktop)
    if (r.restored > 0) refreshIconCacheSoon(paths.desktop)
      let removedFolder = false
      if (r.failed === 0) {
        const cleared = await removeEmptyTree(paths.inbox)
        removedFolder = cleared
      }
      writeRestorePlan(db, paths.dataDir, paths.inbox)
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send('fs:changed', {})
      return {
        ok: r.failed === 0,
        error:
          r.failed > 0
            ? `还有 ${r.failed} 个文件没能还原（原位置可能已有同名文件），先处理它们再清空`
            : undefined,
        restored: r.restored,
        failed: r.failed,
        removedFolder,
        keptFolder: removedFolder ? null : paths.inbox,
        owned: true,
        isDefault: true,
      }
    }
    const list = locList()
    const loc = list.find((x) => x.id === id)
    if (!loc) return { ok: false, error: '这个收纳位置已经不存在了' }

    // 第一步：把还在收纳箱里的文件全部还原回原位置。
    // 只要有一个没还原成功就不删任何东西 —— 用户数据优先。
    await reconcileMoves(db)
    const before = listMoves(db, 5000, id).filter((m) => !m.undoneAt).length
    if (before > 0) {
      const r = await undoAllMoves(db, id, paths.desktop)
      if (r.failed > 0) {
        return {
          ok: false,
          error: `还有 ${r.failed} 个文件没能还原（可能原位置已有同名文件），先处理它们再删除`,
          restored: r.restored,
          failed: r.failed,
        }
      }
    }

    // 第二步：只删「我们建的那种收纳箱」里的空文件夹；有内容一律保留。
    let removedFolder = false
    let keptFolder: string | null = null
    if (loc.owned) {
      // 递归只删空目录：还原后「文档/图片」等分类子夹会留下空壳，一并清掉；
      // 只要里面还有任何文件，这个目录就保留，绝不删除用户数据。
      const cleared = await removeEmptyTree(loc.inbox)
      removedFolder = cleared
      if (!cleared) keptFolder = loc.inbox
    } else {
      keptFolder = loc.inbox
    }

    // 第三步：从列表移除定义
    locSave(list.filter((x) => x.id !== id))
    for (const w of BrowserWindow.getAllWindows()) {
      w.webContents.send('loc:changed', {})
      w.webContents.send('fs:changed', { dir: loc.source })
    }
    return {
      ok: true,
      restored: before,
      removedFolder,
      keptFolder,
      owned: !!loc.owned,
    }
  })

  ipcMain.handle('loc:remove', (_e, id: unknown) => {
    if (typeof id !== 'string') return { ok: false }
    if (id === DEFAULT_LOCATION_ID) return { ok: false, error: '桌面位置不能移除' }
    // 只移除定义，磁盘文件一律不碰
    locSave(locList().filter((x) => x.id !== id))
    return { ok: true }
  })

  /** 某个位置的候选清单 */
  ipcMain.handle('loc:candidates', async (_e, id: unknown) => {
    // 位置不存在（例如刚被删掉）就返回空：
    // 之前会静默回退到默认位置，结果「删掉的工作区里还能看到一堆东西」。
    const found = locList().find((x) => x.id === id)
    if (!found) return []
    const loc = found
    const isDesktop = loc.id === DEFAULT_LOCATION_ID
    const opts = {
      inboxDir: isDesktop ? loc.inbox : undefined,
      rules: readRules(db),
      mode: (isDesktop ? 'inbox' : 'inplace') as 'inbox' | 'inplace',
    }
    const cands = await listCandidates(db, loc.source, opts)
    // 桌面上的系统图标（此电脑 / 回收站 / 网络 / 控制面板）：
    // 它们不是文件，是 Explorer 按注册表 CLSID 渲染的命名空间对象，
    // 文件系统读不到、也没法搬走。列出来标记成「不可整理」，
    // 免得用户以为程序漏读了。
    if (isDesktop) {
      try {
        for (const icon of listShellIcons()) {
          /*
           * 已经隐藏（= 已收纳）的图标**也要列出来**。
           *
           * 之前这里写的是 `if (!icon.visible) continue`，于是用户用收纳把「此电脑」隐藏之后，
           * 它就从这个清单里彻底消失了 —— 界面里再也找不到它，
           * 也就没有任何入口能把它还原回桌面（隐藏变成了不可逆操作，实测踩到）。
           * 现在隐藏的照样列出，只是标成「已隐藏」，用户可以据此去「还原」里恢复。
           */
          if (!icon.visible) {
            cands.push({
              path: icon.path,
              name: icon.name,
              ext: '',
              size: 0,
              mtime: 0,
              isDir: true,
              decision: 'skip',
              reason: '已从桌面隐藏（在「还原」里可以恢复显示）',
            })
            continue
          }
          cands.push({
            path: icon.path,
            name: icon.name,
            ext: '',
            size: 0,
            mtime: 0,
            isDir: true,
            decision: 'hide',
            reason: '系统图标：可收纳（从桌面隐藏，随时能还原）',
          })
        }
      } catch {
        /* 读不到系统图标不影响正常功能 */
      }
    }

    // 桌面位置还要带上「公共桌面」：装好的软件快捷方式大多在那里，
    // 只扫用户桌面会出现「桌面一堆图标、软件里看不到」。
    if (isDesktop && existsSync(paths.publicDesktop)) {
      try {
        const pub = await listCandidates(db, paths.publicDesktop, opts)
        const seen = new Set(cands.map((c) => c.path.toLowerCase()))
        for (const c of pub) {
          if (seen.has(c.path.toLowerCase())) continue
          // 公共桌面属于「所有用户」，普通账户没有写权限：
          // 搬走后还原不回去（EPERM）。所以这里只识别、允许查看，
          // 但永不搬走 —— 避免出现「能收纳却还原不回来」的死局。
          cands.push({
            ...c,
            decision: 'skip' as const,
            reason: '公共桌面（所有用户共享），只识别不搬走',
          })
        }
      } catch {
        /* 没有公共桌面就跳过 */
      }
    }
    // 应用用户的自定义偏好：整类排除、逐项永不整理
    const prefs = readPrefs(db, loc.id)
    const off = new Set(prefs.disabledCategories)
    const ex = new Set(prefs.excluded.map((x) => x.toLowerCase()))
    return cands.map((c) => {
      if (ex.has(c.path.toLowerCase())) {
        return { ...c, decision: 'skip' as const, reason: '你设为「永不整理」' }
      }
      const cat = docCategory(c.ext, c.name, c.reason)
      if (off.has(cat)) {
        return {
          ...c,
          decision: 'skip' as const,
          reason: '「' + (CATEGORY_LABEL[cat] ?? cat) + '」已被你排除',
        }
      }
      return c
    })
  })

  /** 读取某个收纳位置的整理偏好 */
  ipcMain.handle('loc:prefs', (_e, id: unknown) => {
    const key = typeof id === 'string' ? id : DEFAULT_LOCATION_ID
    return readPrefs(db, key)
  })

  /** 保存整理偏好（整类排除 + 逐项永不整理） */
  ipcMain.handle('loc:setPrefs', (_e, id: unknown, prefs: unknown) => {
    const key = typeof id === 'string' ? id : DEFAULT_LOCATION_ID
    const o = (prefs ?? {}) as { disabledCategories?: unknown; excluded?: unknown }
    const disabledCategories = Array.isArray(o.disabledCategories)
      ? o.disabledCategories.filter((x): x is string => typeof x === 'string')
      : []
    const excluded = Array.isArray(o.excluded)
      ? o.excluded.filter((x): x is string => typeof x === 'string')
      : []
    setSetting(db, 'orgPrefs:' + key, serializeOrgPrefs({ disabledCategories, excluded }))
    return { ok: true, disabledCategories, excluded }
  })

  /** 整理某个位置：候选 → 该位置自己的收纳箱（按类别分子夹） */
  ipcMain.handle('loc:organize', async (_e, id: unknown, only: unknown) => {
    const list = locList()
    const loc = list.find((x) => x.id === id) ?? locFallback()
    const onlyPaths = Array.isArray(only) ? only.filter((x): x is string => typeof x === 'string') : undefined
    const rules = readRules(db)

    /*
     * 先摘出「桌面系统图标」的请求。
     *
     * 它们不是文件，没法搬进收纳箱；等价操作是**从桌面隐藏**（写 HKCU 注册表），
     * 而且完全可还原。账本里用 dst = '__shell_hidden__' 记一笔，
     * 还原时按这个标记把它们重新显示出来。
     */
    const shellPaths = (onlyPaths ?? []).filter((x) => x.startsWith('shell:'))
    const realPaths = (onlyPaths ?? []).filter((x) => !x.startsWith('shell:'))
    let shellHidden = 0
    if (shellPaths.length > 0) {
      for (const sp of shellPaths) {
        const clsid = clsidFromPath(sp)
        const r = setShellIconVisible(clsid, false)
        if (!r.ok) continue
        const name = listShellIcons().find((x) => x.path === sp)?.name ?? clsid
        insertMove(db, { src: sp, dst: '__shell_hidden__', name, size: 0, sha256: '', scope: loc.id })
        shellHidden++
      }
      writeRestorePlan(db, paths.dataDir, paths.inbox)
    }
    // 只有系统图标时，不用再走文件搬运
    if (realPaths.length === 0 && shellPaths.length > 0) {
      return { moved: shellHidden, failed: 0, skipped: 0, details: [], hidden: shellHidden }
    }

    if (loc.id === DEFAULT_LOCATION_ID) {
      // 桌面位置处理「用户桌面」。
      //
      // 公共桌面（C:\Users\Public\Desktop）里的文件**一律不搬**：
      // 那是所有用户共享的位置，普通账户没有写权限，
      // 搬走之后就还原不回去（EPERM: operation not permitted）。
      // 曾经出现过「能收纳、还原不回来」的死局，所以现在公共桌面只识别、只显示，
      // 允许用户查看和用「在收纳箱中显示」定位，但永不搬动。
      assertOrganizeAllowed()
      assertSandboxOnly(paths.desktop, paths.dataRoot)
      assertSandboxOnly(loc.inbox, paths.dataRoot)
      const chosen =
      shellPaths.length > 0
        ? realPaths.length > 0
          ? realPaths
          : undefined
        : onlyPaths && onlyPaths.length > 0
          ? onlyPaths
          : undefined
      const pubPrefix = (paths.publicDesktop + '\\').toLowerCase()
      const blocked = chosen ? chosen.filter((x) => x.toLowerCase().startsWith(pubPrefix)) : []
      const fromUser = chosen ? chosen.filter((x) => !x.toLowerCase().startsWith(pubPrefix)) : undefined

      const rUser = await applyOrganize(db, loc.source, loc.inbox, rules, fromUser, {
        scope: loc.id,
        userInitiated: true,
      })

      writeRestorePlan(db, paths.dataDir, paths.inbox)
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send('fs:changed', { dir: loc.source })
      return {
        ok: true,
        moved: rUser.moved,
        failed: rUser.failed,
        skipped: rUser.skipped + blocked.length,
        // 明确告诉界面：这些是公共桌面的，被有意跳过了
        blockedByPolicy: blocked.length,
        blockedReason:
          blocked.length > 0
            ? `有 ${blocked.length} 个文件在「公共桌面」（所有用户共享），` +
              '普通账户没有写权限，搬走后还原不回来，所以没有移动它们。'
            : undefined,
        inbox: loc.inbox,
      }
    }

    // 非桌面位置：搬进该位置自己的收纳箱（<文件夹>\收纳箱），按类别再分子夹
    await mkdir(loc.inbox, { recursive: true })
    const r = await applyOrganizeTo(db, loc.source, {
      mode: 'inbox',
      inboxDir: loc.inbox,
      rules,
      userInitiated: true,
      onlyPaths,
      scope: loc.id,
      categorize: true,
    })
    writeRestorePlan(db, paths.dataDir, paths.inbox)
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('fs:changed', { dir: loc.source })
    return { ok: true, ...r, inbox: loc.inbox }
  })

  /** 一键撤销某个位置的整理（只撤它自己的，不碰别的位置） */
  ipcMain.handle('loc:undo', async (_e, id: unknown) => {
    if (typeof id !== 'string') return { ok: false }
    const loc = locList().find((x) => x.id === id) ?? locFallback()
    const r = await undoAllMoves(db, loc.id, paths.desktop)
    // 还原后重建图标缓存：否则桌面会显示成白纸图标（文件本身是好的）
    if (r.restored > 0) refreshIconCacheSoon(loc.source)
    writeRestorePlan(db, paths.dataDir, paths.inbox)
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('fs:changed', { dir: loc.source })
    return r
  })

  /** 某个位置有多少条可撤销记录 */
  /** 某个位置自己的搬运记录（右栏「已收纳」用，只含本位置的） */
  ipcMain.handle('loc:moves', async (_e, id: unknown) => {
    if (typeof id !== 'string') return []
    // 位置已不存在就别再返回它的记录（避免删掉的工作区还显示旧内容）
    if (!locList().some((x) => x.id === id)) return []
    await reconcileMoves(db)
    return listMoves(db, 2000, id)
  })

  ipcMain.handle('loc:pending', async (_e, id: unknown) => {
    if (typeof id !== 'string') return 0
    await reconcileMoves(db)
    return listMoves(db, 5000, id).filter((m) => !m.undoneAt).length
  })

  ipcMain.handle('organize:undoAll', async () => {
    await reconcileMoves(db)
    const r = await undoAllMoves(db, undefined, paths.desktop)
    writeRestorePlan(db, paths.dataDir, paths.inbox)
    // 还原后桌面内容变了，通知所有窗口刷新
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('fs:changed', { dir: paths.desktop })
    return r
  })

  /**
   * 桌面系统图标（此电脑 / 回收站 / 网络 / 控制面板）被「收纳」之后在收纳箱里是看不见的，
   * 因为它们不是文件。用户在收纳箱里翻不到，会以为东西丢了。
   * 这个接口把「被我隐藏掉、现在还没还原」的系统图标列出来，界面据此给一条恢复入口。
   */
  ipcMain.handle('organize:hiddenShell', async () => {
    try {
      return listShellIcons()
        .filter((i) => !i.visible)
        .map((i) => ({ path: i.path, name: i.name }))
    } catch {
      return []
    }
  })

  /** 把某个系统图标恢复显示到桌面（等价于还原那条搬运记录） */
  ipcMain.handle('organize:showShell', async (_e, target: unknown) => {
    if (typeof target !== 'string' || !target.startsWith('shell:')) {
      return { ok: false, error: '不是系统图标' }
    }
    const clsid = clsidFromPath(target)
    const r = setShellIconVisible(clsid, true)
    if (!r.ok) return { ok: false, error: r.error ?? '恢复桌面图标失败' }
    const rec = listMoves(db, 5000).find((m) => !m.undoneAt && m.srcPath === target)
    if (rec) markMoveUndone(db, rec.id)
    writeRestorePlan(db, paths.dataDir, paths.inbox)
    return { ok: true }
  })

  ipcMain.handle('organize:list', async () => {    // 先对账：收纳箱里已经没有的文件，标记为已还原，界面就不会再提示要还原
    await reconcileMoves(db)
    return listMoves(db)
  })

  /**
   * 按路径精确还原：给浏览页里「右键某个已收纳的文件 → 还原到原位置」用。
   *
   * 用户不用去收纳页翻账本，在哪看到它就能在哪把它放回去。
   * 传入的是文件当前所在路径（收纳箱里的路径），找出它对应的那条搬运记录再还原。
   */
  ipcMain.handle('organize:restoreByPath', async (_e, target: unknown) => {
    if (typeof target !== 'string' || !target) return { ok: false, error: '路径无效' }
    try {
      await reconcileMoves(db)
      // 在所有未还原记录里找 dstPath 等于这个文件的（大小写不敏感，Windows 路径）
      const all = listMoves(db, 5000)
      const rec = all.find((m) => !m.undoneAt && m.dstPath.toLowerCase() === target.toLowerCase())
      if (!rec) {
        return { ok: false, error: '找不到这个文件的收纳记录（可能不是被本程序收纳的）' }
      }
      const r = await undoMove(db, rec.id, paths.desktop)
      if (r.ok) {
        refreshIconCacheSoon(dirname(rec.srcPath))
        for (const w of BrowserWindow.getAllWindows()) {
          w.webContents.send('fs:changed', { dir: dirname(rec.srcPath) })
          w.webContents.send('fs:changed', { dir: paths.inbox })
        }
      }
      return {
        ok: r.ok,
        error: r.error,
        name: rec.name,
        restoredTo: rec.srcPath,
      }
    } catch (e) {
      return { ok: false, error: String(e) }
    }
  })

  ipcMain.handle('organize:undo', async (_e, id: unknown) => {
    if (typeof id !== 'number') return { ok: false, error: '记录无效' }
    const r = await undoMove(db, id, paths.desktop)
    if (r.ok) refreshIconCacheSoon(paths.desktop)
    return r
  })

  /**
   * 界面显示的版本号必须与安装包一致。
   * 用 app.getVersion()（读的是打包时写进 exe 的版本），不再在界面里硬编码。
   */
  ipcMain.handle('app:version', () => ({
    version: app.getVersion(),
    isPackaged: app.isPackaged,
  }))

  ipcMain.handle('app:trayInfo', () => trayInfo())

  ipcMain.handle('app:uninstallInfo', () => {
    const exeDir = dirname(app.getPath('exe'))
    const names = ['Uninstall DeskStation.exe', 'Uninstall 桌面工作站.exe']
    const uninstaller = names.map((n) => join(exeDir, n)).find((p) => existsSync(p)) ?? null
    return { packaged: app.isPackaged, exeDir, uninstaller }
  })

  ipcMain.handle('app:runUninstaller', async () => {
    const exeDir = dirname(app.getPath('exe'))
    const names = ['Uninstall DeskStation.exe', 'Uninstall 桌面工作站.exe']
    const uninstaller = names.map((n) => join(exeDir, n)).find((p) => existsSync(p))
    if (!uninstaller) {
      return { ok: false, error: '找不到卸载程序（开发模式下没有安装包）' }
    }
    try {
      // 独立进程拉起卸载器，然后本程序退出，避免自己删自己
      spawn(uninstaller, [], { detached: true, stdio: 'ignore', windowsHide: false }).unref()
      setTimeout(() => app.quit(), 900)
      return { ok: true }
    } catch (e) {
      return { ok: false, error: String(e) }
    }
  })

  // ── 桌面小窗 / 文件夹面板 ──
  ipcMain.handle('mini:data', async (_e, key: unknown) => {
    const k = typeof key === 'string' ? key : ''
    const todayMoved = countMovesToday(db)
    // 用户手动调过大小就不再自动贴合内容
    const userSized = getSetting(db, `miniUserSized:${k.toLowerCase()}`) === '1'
    /**
     * 待办面板的 key 就是 'todo'（固定值，不是路径）。
     * 不单独处理的话会掉进下面的「文件夹面板」分支，去 existsSync('todo') 找一个不存在的目录。
     */
    if (k === 'todo') return { mode: 'todo', todayMoved, userSized }
    if (k) {
      // 文件夹面板：只给这个文件夹的内容，图标一并带回，避免面板里图标一块块补
      const files = existsSync(k) ? await readDirLive(k) : []
      let icons: Record<string, string> = {}
      try {
        const targets = files.filter((f) => !f.isDir).slice(0, 80).map((f) => f.path)
        if (targets.length > 0) icons = await getIcons(targets, 'normal')
      } catch {
        icons = {}
      }
      return { mode: 'folder', folder: k, files, icons, todayMoved, userSized }
    }
    const recent = recentFiles(db, 5)
    let apps: FileRow[] = []
    try {
      apps = listDir(db, paths.desktop).filter((f) => f.ext === '.lnk' && !isHiddenPath(db, f.path))
    } catch {
      apps = []
    }
    return { mode: 'default', recent, apps: apps.slice(0, 6), todayMoved, userSized }
  })

  /** 小窗「总在最上方」：读当前状态 */
  /** 给文件（软件快捷方式 / 文档）建立小窗 */
  // ── 待办 ─────────────────────────────────────────────
  /**
   * 首启 / 重装检测。
   *
   * 卸载不删用户数据（原则），所以重装后能看到上次的记录。
   * 这里把「有没有旧数据」如实告诉界面，让用户自己选：
   * 继续用，还是以全新状态开始（旧数据改名备份，不删除）。
   */
  ipcMain.handle('app:firstRun', () => detectFirstRun(db, paths))

  /**
   * 以全新状态开始。
   *
   * 不能当场改名（应用正握着索引库句柄，改名后写入会跑进备份里）。
   * 所以只写标记 + 重启，真正执行放在下次启动、开库之前。
   */
  ipcMain.handle('app:startFresh', async () => {
    assertWritable('以全新状态开始')
    const r = requestFresh(paths)
    if (!r.ok) return { ok: false, error: r.error ?? '写标记失败' }
    /*
     * 自动重启。测试里要抑制它：重启会抢走 userData 锁，
     * 让测试没法再用 electron.launch 起第二个实例（会报
     * "Unable to move the cache: 拒绝访问"）。
     * 所以给一个显式开关，只影响测试，不影响真实用户。
     */
    if (process.env['DS_NO_RELAUNCH'] !== '1') {
      setTimeout(() => {
        app.relaunch()
        app.exit(0)
      }, 900)
    }
    return { ok: true, needsRestart: true }
  })

  /** 继续使用原有数据：记一笔，以后不再追问 */
  ipcMain.handle('app:keepLegacy', () => {
    assertWritable('记录首启选择')
    markKeptLegacy(db)
    return { ok: true, stats: collectStats(db, paths) }
  })

  ipcMain.handle('todo:list', () => listTodos(db))
  ipcMain.handle('todo:add', (_e, text: unknown, priority: unknown, due: unknown) =>
    addTodo(db, String(text ?? ''), priority, String(due ?? '')),
  )
  ipcMain.handle('todo:done', (_e, id: unknown, done: unknown) => {
    setTodoDone(db, Number(id), done === true)
    return true
  })
  ipcMain.handle('todo:priority', (_e, id: unknown, p: unknown) => {
    setTodoPriority(db, Number(id), p)
    return true
  })
  ipcMain.handle('todo:text', (_e, id: unknown, text: unknown) => {
    setTodoText(db, Number(id), String(text ?? ''))
    return true
  })
  ipcMain.handle('todo:remove', (_e, id: unknown) => {
    removeTodo(db, Number(id))
    return true
  })
  /** 打开待办面板（设置页 / 托盘 / 小窗菜单都走这个） */
  ipcMain.handle('todo:open', () => {
    try {
      openTodoPanel({ db, preloadPath: join(__dirname, '../preload/index.js'), rendererUrl: process.env['ELECTRON_RENDERER_URL'] })
      return { ok: true }
    } catch (e) {
      return { ok: false, error: String(e) }
    }
  })
  ipcMain.handle('todo:enabled', () => todoEnabled(db))
  ipcMain.handle('todo:setEnabled', (_e, on: unknown) => {
    const next = on === true
    setTodoEnabled(db, next)
    if (next) {
      try {
        openTodoPanel({ db, preloadPath: join(__dirname, '../preload/index.js'), rendererUrl: process.env['ELECTRON_RENDERER_URL'] })
      } catch {
        /* 打不开就只记设置 */
      }
    } else {
      closePanel('todo')
    }
    return next
  })

  /** 一次给多个文件建小窗（分类右键「全部建小窗」） */
  /** 把某一类汇总成一个图标网格小窗（用户要求：不是一文件一窗口） */
  ipcMain.handle('mini:openCategory', (_e, category: unknown, label: unknown) => {
    const c = typeof category === 'string' ? category : ''
    if (!c) return { ok: false }
    openCategoryPanel(
      { db, preloadPath: join(__dirname, '../preload/index.js'), rendererUrl: process.env['ELECTRON_RENDERER_URL'] },
      c,
      typeof label === 'string' ? label : c,
    )
    return { ok: true }
  })

  ipcMain.handle('mini:pinMany', (_e, files: unknown) =>
    pinFiles(
      { db, preloadPath: join(__dirname, '../preload/index.js'), rendererUrl: process.env['ELECTRON_RENDERER_URL'] },
      Array.isArray(files) ? (files as string[]) : [],
    ),
  )
  /** 一次关掉多个文件小窗 */
  ipcMain.handle('mini:unpinMany', (_e, files: unknown) =>
    unpinFiles(
      { db, preloadPath: join(__dirname, '../preload/index.js'), rendererUrl: process.env['ELECTRON_RENDERER_URL'] },
      Array.isArray(files) ? (files as string[]) : [],
    ),
  )

  ipcMain.handle('mini:pinFile', (_e, file: unknown) => {
    if (typeof file !== 'string' || !file) return { ok: false }
    try {
      pinFile({ db, preloadPath: join(__dirname, '../preload/index.js'), rendererUrl: process.env['ELECTRON_RENDERER_URL'] }, file)
      return { ok: true }
    } catch (e) {
      return { ok: false, error: String(e) }
    }
  })

  ipcMain.handle('mini:unpinFile', (_e, file: unknown) => {
    if (typeof file !== 'string' || !file) return { ok: false }
    unpinFile({ db, preloadPath: join(__dirname, '../preload/index.js'), rendererUrl: process.env['ELECTRON_RENDERER_URL'] }, file)
    return { ok: true }
  })

  /**
   * 「添加软件快捷方式…」：弹系统文件选择框，把选中的 .lnk/.exe/.url 钉到小窗。
   *
   * 用户反馈：小窗里想加自己的软件快捷方式，右键菜单根本没有入口。
   * 之前只有代码内部调用 pinMany 的地方（浏览页的右键），小窗自己没法加。
   */
  ipcMain.handle('mini:pickAndPin', async (e) => {
    try {
      const win = BrowserWindow.fromWebContents(e.sender) ?? undefined
      const opts: Electron.OpenDialogOptions = {
        title: '选择要放到小窗的软件快捷方式',
        properties: ['openFile', 'multiSelections'],
        filters: [
          { name: '软件快捷方式', extensions: ['lnk', 'exe', 'url', 'bat', 'cmd'] },
          { name: '所有文件', extensions: ['*'] },
        ],
      }
      const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
      if (r.canceled || r.filePaths.length === 0) return { ok: false, canceled: true, added: 0 }
      const res = pinFiles(
        { db, preloadPath: join(__dirname, '../preload/index.js'), rendererUrl: process.env['ELECTRON_RENDERER_URL'] },
        r.filePaths,
      )
      return { ok: true, added: r.filePaths.length, result: res }
    } catch (err) {
      return { ok: false, error: String(err), added: 0 }
    }
  })

  ipcMain.handle('mini:files', () => pinnedFiles(db))

  /** 贴顶 / 自动收起 */
  ipcMain.handle('mini:dock', (_e, key: unknown) => {
    const k = typeof key === 'string' ? key : ''
    // 一次性给全：edge / 收纳 / **展开** / 钉住。
    // 界面以前只拿前三个，然后自己推导展开状态 —— 和主进程不一致就会「缩成一条还展不开」。
    return dockStateOf(db, k)
  })
  /** 贴靠到任意一条边（top/bottom/left/right/none） */
  ipcMain.handle('mini:setDockEdge', (_e, key: unknown, edge: unknown) => {
    const k = typeof key === 'string' ? key : ''
    const e = typeof edge === 'string' ? edge : 'none'
    setDockEdge(db, k, (['top', 'bottom', 'left', 'right'].includes(e) ? e : 'none') as 'top' | 'bottom' | 'left' | 'right' | 'none')
    return true
  })
  ipcMain.handle('mini:setDock', (_e, key: unknown, on: unknown) => {
    setDockTop(db, typeof key === 'string' ? key : '', on === true)
    return true
  })
  ipcMain.handle('mini:setAutoHide', (_e, key: unknown, on: unknown) => {
    setAutoHide(db, typeof key === 'string' ? key : '', on === true)
    return true
  })
  /** 鼠标进入/离开时展开收起 */
  ipcMain.handle('mini:setExpanded', (_e, key: unknown, expanded: unknown) => {
    setExpanded(typeof key === 'string' ? key : '', expanded === true)
    return true
  })

  /** 钉住 = 不自动收起（和「总在最上方」是两件事） */
  /**
   * 自己实现拖动：渲染进程算好屏幕坐标，这里只负责挪窗口。
   *
   * 为什么不用 -webkit-app-region: drag？
   * 那个区域在 Windows 上会被系统接管，**鼠标事件不会传给渲染进程**，
   * 于是「任意位置右键出菜单」就失效了（用户反馈右键只有顶部有效，就是它）。
   * 自己拖动两边都能满足：哪里都能拖，哪里都能右键。
   */
  /** 读窗口当前位置（自己实现拖动时要算偏移） */
  /** 用户拖边缘改小窗大小（夹在允许范围内，见 resizePanel） */
  /** 拖动松手时吸附到最近的屏幕边（并开启自动收起） */
  ipcMain.handle('mini:snapEdge', (_e, key: unknown) => snapEdge(typeof key === 'string' ? key : ''))

  ipcMain.handle('mini:resizeTo', (_e, key: unknown, rect: unknown) => {
    const k = typeof key === 'string' ? key : ''
    const r = rect as { x?: number; y?: number; width?: number; height?: number } | null
    if (!r || typeof r.width !== 'number' || typeof r.height !== 'number') return { ok: false }
    return resizePanel(db, k, {
      x: Number(r.x ?? 0),
      y: Number(r.y ?? 0),
      width: r.width,
      height: r.height,
    })
  })

  ipcMain.handle('mini:pos', (_e, key: unknown) => {
    const k = typeof key === 'string' ? key : ''
    const w = getMiniWindow(k)
    if (!w || w.isDestroyed()) return null
    const b = w.getBounds()
    return { x: b.x, y: b.y, width: b.width, height: b.height }
  })

  /** 拖动开始：冻结自动改尺寸/吸附，避免「拖一下就变大」 */
  ipcMain.handle('mini:dragStart', (_e, key: unknown) => {
    beginDrag(typeof key === 'string' ? key : '')
    return true
  })

  /** 拖动结束：解冻并恢复悬停监视 */
  ipcMain.handle('mini:dragEnd', (_e, key: unknown) => {
    endDrag(typeof key === 'string' ? key : '')
    return true
  })

  ipcMain.handle('mini:moveTo', (_e, key: unknown, x: unknown, y: unknown) => {
    const k = typeof key === 'string' ? key : ''
    const w = getMiniWindow(k)
    if (!w || w.isDestroyed()) return false
    if (typeof x !== 'number' || typeof y !== 'number') return false
    // 拖动期间尺寸被别的路径（贴靠动画/自适应/悬停展开）改了？按回原尺寸
    enforceDragSize(k)
    w.setPosition(Math.round(x), Math.round(y))
    // 拖动热路径：每帧只记内存。曾经的写法是每帧 userMoved() ——
    // 同步 SQLite 写 + notifyDockState 广播，120Hz 鼠标就是每秒上百次写库 + IPC，
    // 主线程被顶住，用户看到的就是「拖着拖着卡死」。
    noteDragPos(k, x, y)
    return true
  })

  ipcMain.handle('mini:pinOpen', (_e, key: unknown) => isPinOpen(db, typeof key === 'string' ? key : ''))
  ipcMain.handle('mini:setPinOpen', (_e, key: unknown, on: unknown) => {
    setPinOpen(db, typeof key === 'string' ? key : '', on === true)
    return true
  })

  ipcMain.handle('mini:onTop', (_e, key: unknown) => {
    const k = typeof key === 'string' ? key : ''
    return isPinnedTop(db, k)
  })

  /** 小窗「总在最上方」：设置并立即生效 */
  ipcMain.handle('mini:setOnTop', (_e, key: unknown, on: unknown) => {
    const k = typeof key === 'string' ? key : ''
    return setPinnedTop(db, k, on === true)
  })

  ipcMain.handle('mini:hide', (_e, key?: unknown) => {
    hidePanel(typeof key === 'string' ? key : '')
    ctx.refreshTray?.()
    return { ok: true }
  })

  ipcMain.handle('mini:show', (_e, key?: unknown) => {
    showPanel(typeof key === 'string' ? key : '')
    ctx.refreshTray?.()
    return { ok: true }
  })

  ipcMain.handle('mini:fit', (_e, key: unknown, h: unknown) =>
    fitMiniHeight(typeof key === 'string' ? key : '', Number(h)),
  )

  ipcMain.handle('mini:openMain', (_e, target?: unknown) => {
    ctx.showMainWindow?.()
    if (typeof target === 'string' && target) {
      const miniKeys = new Set(listPanels().map((p) => p.window.id))
      const w = BrowserWindow.getAllWindows().find((x) => !miniKeys.has(x.id))
      w?.webContents.send('nav:goto', { path: target })
    }
    return { ok: true }
  })

  // 右键「为此文件夹建立小窗」
  ipcMain.handle('mini:pin', (_e, folder: unknown) => {
    if (typeof folder !== 'string' || !folder) return { ok: false, error: '路径无效' }
    if (!existsSync(folder)) return { ok: false, error: '这个文件夹已经不在了' }
    const list = pinnedFolders(db)
    const lower = folder.toLowerCase()
    if (!list.some((p) => p.toLowerCase() === lower)) {
      setSetting(db, 'miniPinned', JSON.stringify([...list, folder]))
    }
    try {
      const w = openPanel({ db, preloadPath: join(__dirname, '../preload/index.js'), rendererUrl: process.env['ELECTRON_RENDERER_URL'] }, folder)
      w.once('ready-to-show', () => showPanel(folder))
    } catch (e) {
      return { ok: false, error: String(e) }
    }
    ctx.refreshTray?.()
    return { ok: true }
  })

  ipcMain.handle('mini:unpin', (_e, folder: unknown) => {
    if (typeof folder !== 'string') return { ok: false }
    closePanel(folder.toLowerCase())
    ctx.refreshTray?.()
    return { ok: true }
  })

  /**
   * 应用来源。
   *
   * 以前只扫「桌面 + 收纳箱里的 .lnk」——那只能看到用户自己放的快捷方式，
   * 开始菜单里装好的软件（本机有 136 个）一个都识别不到，功能等于废掉。
   * 现在按 Windows 上「软件实际会在哪」的顺序收集：
   *   1. 桌面 / 收纳箱里的快捷方式（用户自己摆的，优先）
   *   2. 用户开始菜单 %APPDATA%\Microsoft\Windows\Start Menu\Programs
   *   3. 公共开始菜单 %ProgramData%\Microsoft\Windows\Start Menu\Programs
   *   4. 注册表 App Paths（免安装 / 命令行型程序）
   * 按「名字 + 目标」去重，避免同一个软件出现三四次。
   */
  ipcMain.handle('apps:list', async () => {
    const found: FileRow[] = []

    const addShortcutsFrom = async (dir: string, deep: boolean): Promise<void> => {
      try {
        if (deep) {
          // 开始菜单是两级目录（厂商 → 快捷方式），递归收集 .lnk
          const walk = async (d: string, depth: number): Promise<void> => {
            if (depth > 3) return
            let entries
            try {
              entries = await readdir(d, { withFileTypes: true })
            } catch {
              return
            }
            for (const e of entries) {
              const full = join(d, e.name)
              if (e.isDirectory()) await walk(full, depth + 1)
              else if (/\.(lnk|url)$/i.test(e.name)) {
                try {
                  const st = await stat(full)
                  found.push({
                    path: full,
                    parent: d,
                    name: e.name.replace(/\.(lnk|url)$/i, ''),
                    ext: extname(e.name).toLowerCase(),
                    size: st.size,
                    mtime: st.mtimeMs,
                    isDir: false,
                    depth: 0,
                  })
                } catch {
                  /* 读不到就跳过 */
                }
              }
            }
          }
          await walk(dir, 0)
          return
        }
        const rows = await readDirLive(dir)
        for (const r of rows) {
          if (r.isDir) continue
          const isShortcut = ['.lnk', '.url', '.appref-ms'].includes(r.ext)
          // 桌面上直接放着的 .exe 也是可启动的软件，但安装程序不算
          const isProgram = r.ext === '.exe' && !/setup|install|安装|卸载|uninst/i.test(r.name)
          if (!isShortcut && !isProgram) continue
          found.push(r)
        }
      } catch {
        /* 目录不存在就跳过 */
      }
    }

    // 1) 用户桌面 + 公共桌面 + 收纳箱（装好的软件快捷方式大多在公共桌面）
    await addShortcutsFrom(paths.desktop, false)
    await addShortcutsFrom(paths.publicDesktop, false)
    await addShortcutsFrom(paths.inbox, false)

    // 2) 用户开始菜单 + 3) 公共开始菜单
    const startMenus = [
      join(process.env['APPDATA'] ?? '', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
      join(process.env['ProgramData'] ?? '', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    ]
    for (const sm of startMenus) await addShortcutsFrom(sm, true)

    // 4) 注册表 App Paths（免安装程序）
    try {
      const roots = [
        'HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths',
        'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths',
      ]
      const seenExe = new Set<string>()
      for (const root of roots) {
        for (const exe of listSubKeys(root)) {
          const target = readRegDefault(root + '\\' + exe)
          if (!target) continue
          const clean = target.replace(/^"|"$/g, '')
          if (!/\.exe$/i.test(clean)) continue
          if (seenExe.has(exe.toLowerCase())) continue
          seenExe.add(exe.toLowerCase())
          try {
            const st = await stat(clean)
            found.push({
              path: clean,
              parent: dirname(clean),
              name: exe.replace(/\.exe$/i, ''),
              ext: '.exe',
              size: st.size,
              mtime: st.mtimeMs,
              isDir: false,
              depth: 0,
            })
          } catch {
            /* 目标不存在就跳过 */
          }
        }
      }
    } catch {
      /* 没有注册表权限就算了 */
    }

    // 去重：同一个软件可能在桌面、开始菜单、App Paths 各出现一次
    const dedup: FileRow[] = []
    const seen = new Set<string>()
    for (const r of found) {
      if (isHiddenPath(db, r.path)) continue
      const k = (r.name + '|' + r.path).toLowerCase()
      const nameOnly = r.name.toLowerCase()
      if (seen.has(k) || seen.has('n:' + nameOnly)) continue
      seen.add(k)
      seen.add('n:' + nameOnly)
      dedup.push(r)
    }

    const withTarget = withShortcutTargets(dedup)
    let icons: Record<string, string> = {}
    try {
      icons = await getIcons(withTarget.slice(0, 80).map((r) => r.path), 'normal')
    } catch {
      icons = {}
    }
    return { apps: withTarget, icons }
  })

  // 真正关闭一个面板（文件夹面板用）：销毁窗口并取消钉住，不然重启又会冒出来
  ipcMain.handle('mini:close', (_e, key: unknown) => {
    closePanel(typeof key === 'string' ? key : '')
    ctx.refreshTray?.()
    return { ok: true }
  })

  ipcMain.handle('mini:fitContent', (_e, key: unknown) => {
    resetMiniSizing(db, typeof key === 'string' ? key : '')
    return { ok: true }
  })

  ipcMain.handle('mini:resetPos', (_e, key: unknown) => {
    resetMiniPos(db, typeof key === 'string' ? key : '')
    return { ok: true }
  })

  ipcMain.handle('mini:reveal', (_e, target: unknown) => {
    if (typeof target !== 'string' || !target) return { ok: false }
    shell.showItemInFolder(target)
    return { ok: true }
  })

  ipcMain.handle('mini:pinned', () => pinnedFolders(db))

  ipcMain.handle('settings:reset', () => {
    // 把所有设置项恢复为默认值（不碰用户文件、不碰索引）
    const d = DEFAULT_SETTINGS
    setSetting(db, 'theme', d.theme)
    setSetting(db, 'organizeMode', d.organizeMode)
    setSetting(db, 'reduceMotion', d.reduceMotion ? '1' : '0')
    setSetting(db, 'indexScope', d.indexScope)
    setSetting(db, 'customPaths', d.customPaths)
    setSetting(db, 'viewMode', d.viewMode)
    setSetting(db, 'iconSize', d.iconSize)
    setSetting(db, 'watchDesktop', d.watchDesktop ? '1' : '0')
    setSetting(db, 'sidebarCollapsed', d.sidebarCollapsed ? '1' : '0')
    setSetting(db, 'scanThrottle', d.scanThrottle)

    // 「恢复默认」应当也把左栏「其他位置」恢复成出厂的两个（存在的才放）
    const home = ctx.paths.home
    const seed = [join(home, 'Downloads'), 'C:\\File']
      .filter((p) => existsSync(p))
      .map((p) => ({ label: p, path: p }))
    setSetting(db, 'sidebarLocations', JSON.stringify(seed))

    nativeTheme.themeSource = d.theme
    broadcastTheme()
    setTimeout(broadcastTheme, 0)
    setTimeout(broadcastTheme, 120)
    ctx.restartWatcher?.()
    return { ok: true, settings: d }
  })

  ipcMain.handle('clipboard:write', (_e, text: unknown) => {
    if (typeof text !== 'string') return { ok: false }
    clipboard.writeText(text)
    return { ok: true }
  })

  ipcMain.handle('shell:openExternal', async (_e, url: unknown) => {
    if (typeof url !== 'string') return { ok: false }
    const safe = /^(mailto:|https?:\/\/)/i.test(url)
    if (!safe) return { ok: false }
    await shell.openExternal(url)
    return { ok: true }
  })

  ipcMain.handle('settings:get', (): AppSettings => ({
    theme: (getSetting(db, 'theme') as ThemeSource) ?? DEFAULT_SETTINGS.theme,
    organizeMode: (getSetting(db, 'organizeMode') as OrganizeMode) ?? DEFAULT_SETTINGS.organizeMode,
    reduceMotion: getSetting(db, 'reduceMotion') === '1',
    indexScope: (getSetting(db, 'indexScope') as IndexScope) ?? DEFAULT_SETTINGS.indexScope,
    customPaths: getSetting(db, 'customPaths') ?? DEFAULT_SETTINGS.customPaths,
    viewMode: (getSetting(db, 'viewMode') as ViewMode) ?? DEFAULT_SETTINGS.viewMode,
    iconSize: (getSetting(db, 'iconSize') as IconSize) ?? DEFAULT_SETTINGS.iconSize,
    watchDesktop: getSetting(db, 'watchDesktop') !== '0',
    sidebarCollapsed: getSetting(db, 'sidebarCollapsed') === '1',
    scanThrottle: getSetting(db, 'scanThrottle') === 'off' ? 'off' : 'auto',
    sidebarLocations: getSetting(db, 'sidebarLocations') ?? DEFAULT_SETTINGS.sidebarLocations,
    previewEnabled: getSetting(db, 'previewEnabled') === '1',
    inboxGroupOrder: getSetting(db, 'inboxGroupOrder') ?? '',
    organizeSort: getSetting(db, 'organizeSort') ?? '',
    inboxes: getSetting(db, 'inboxes') ?? '',
    activeInbox: getSetting(db, 'activeInbox') ?? DEFAULT_INBOX_ID,
    miniEnabled: getSetting(db, 'miniEnabled') !== '0',
    // 新手引导是否看过：'1' = 看过。必须在这里返回，
    // 否则前端写进去也读不到，引导每次启动都会再弹一次。
    tourDone: getSetting(db, 'tourDone') ?? '',
  }))

  ipcMain.handle('settings:set', (_e, key: unknown, value: unknown) => {
    if (typeof key !== 'string') return { ok: false }
    if (key === 'theme') {
      const v = value as ThemeSource
      applyThemeSource(v)
      setSetting(db, 'theme', v)
      return { ok: true }
    }
    if (key === 'browseSort') {
      const v = String(value)
      if (!/^(mtime|name|size|type):(asc|desc)$/.test(v)) return { ok: false }
      setSetting(db, 'browseSort', v)
      return { ok: true }
    }
    if (key === 'organizeSort') {
      // 收纳页排序方式：name|mtime|size|type 加 :asc/:desc
      const v = String(value)
      if (!/^(name|mtime|size|type):(asc|desc)$/.test(v)) return { ok: false }
      setSetting(db, 'organizeSort', v)
      return { ok: true }
    }
    if (key === 'organizeMode') {
      setSetting(db, 'organizeMode', String(value))
      // 切模式时重拍快照：切到自动的那一刻桌面上的东西不该被搬
      ctx.restartWatcher?.()
      return { ok: true }
    }
    if (key === 'reduceMotion') {
      setSetting(db, 'reduceMotion', value ? '1' : '0')
      return { ok: true }
    }
    if (key === 'indexScope') {
      const v = String(value)
      if (!['common', 'full', 'custom'].includes(v)) return { ok: false }
      setSetting(db, 'indexScope', v)
      return { ok: true }
    }
    if (key === 'customPaths') {
      setSetting(db, 'customPaths', String(value))
      return { ok: true }
    }
    if (key === 'scanThrottle') {
      setSetting(db, 'scanThrottle', value === 'off' ? 'off' : 'auto')
      return { ok: true }
    }
    if (key === 'watchDesktop') {
      setSetting(db, 'watchDesktop', value ? '1' : '0')
      ctx.restartWatcher?.()
      return { ok: true }
    }
    if (key === 'viewMode') {
      const v = String(value)
      if (!['list', 'compact', 'icon'].includes(v)) return { ok: false }
      setSetting(db, 'viewMode', v)
      return { ok: true }
    }
    if (key === 'iconSize') {
      const v = String(value)
      if (!['sm', 'md', 'lg'].includes(v)) return { ok: false }
      setSetting(db, 'iconSize', v)
      return { ok: true }
    }
    if (key === 'miniEnabled') {
      setSetting(db, 'miniEnabled', value ? '1' : '0')
      if (value) showPanel('')
      else hidePanel('')
      ctx.refreshTray?.()
      return { ok: true }
    }
    if (key === 'previewEnabled') {
      setSetting(db, 'previewEnabled', value ? '1' : '0')
      return { ok: true }
    }
    if (key === 'inboxGroupOrder') {
      setSetting(db, 'inboxGroupOrder', typeof value === 'string' ? value : '')
      return { ok: true }
    }
    if (key === 'miniPinned') {
      // 供外部/测试整体重置钉住列表；正常增删走 mini:pin / mini:unpin
      setSetting(db, 'miniPinned', typeof value === 'string' ? value : JSON.stringify(value ?? []))
      ctx.refreshTray?.()
      return { ok: true }
    }
    if (key === 'miniResetPos') {
      resetMiniPos(db)
      return { ok: true }
    }
    if (key === 'freshAskedAt') {
      // 「已经问过要不要全新开始」的标记，由引导结束时写入
      setSetting(db, 'freshAskedAt', String(value ?? new Date().toISOString()))
      return { ok: true }
    }
    if (key === 'tourDone') {
      // 新手引导「看过了」的标记。必须进白名单：
      // 原来未知 key 一律 return { ok: false }，前端写了也存不下来，
      // 表现为「每次启动都弹引导」（踩过）。
      setSetting(db, 'tourDone', value === '1' || value === 1 ? '1' : '')
      return { ok: true }
    }
    if (key === 'sidebarCollapsed') {
      setSetting(db, 'sidebarCollapsed', value ? '1' : '0')
      return { ok: true }
    }
    if (key === 'sidebarLocations') {
      setSetting(db, 'sidebarLocations', String(value))
      return { ok: true }
    }
    return { ok: false }
  })

  ipcMain.handle('theme:set', (_e, v: unknown) => {
    const source = v as ThemeSource
    if (!['light', 'dark', 'system'].includes(source)) return { ok: false }
    applyThemeSource(source)
    setSetting(db, 'theme', source)
    return { ok: true }
  })

  ipcMain.handle('theme:resolved', () => (nativeTheme.shouldUseDarkColors ? 'dark' : 'light'))
}

export function broadcastTheme(): void {
  const resolved = nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
  for (const w of BrowserWindow.getAllWindows()) {
    w.webContents.send('theme:changed', { resolved })
  }
}

/**
 * 改主题源并广播。
 * 坑：nativeTheme.themeSource 赋值后，shouldUseDarkColors 在同一 tick 里可能还是旧值，
 * 此时广播出去的是错的主题；而 system 与之前有效值相同时系统又不会再发 updated 事件。
 * 所以先立即广播一次，再在下两个 tick 各补一次，确保界面收到的是最终值。
 */
export function applyThemeSource(v: ThemeSource): void {
  nativeTheme.themeSource = v
  broadcastTheme()
  setTimeout(broadcastTheme, 0)
  setTimeout(broadcastTheme, 120)
}

export function watchNativeTheme(): void {
  nativeTheme.on('updated', broadcastTheme)
}

export function nameOf(p: string): string {
  return basename(p)
}
