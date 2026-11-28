import { app, BrowserWindow, shell, nativeTheme } from 'electron'
import { join } from 'node:path'
import { readdir, stat } from 'node:fs/promises'
import { appPaths } from './paths'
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
} from './db'
import { registerIpc, watchNativeTheme, broadcastTheme } from './ipc'
import { scanAll, readDirLive } from './scanner'
import { watchMany, type WatchHandle } from './watcher'
import type { IndexState, ThemeSource } from '../shared/types'

let mainWindow: BrowserWindow | null = null
const paths = appPaths(app.getPath('home'))
const db = openDb(paths.dbPath)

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

/** 扫一批根目录。force=true 时忽略目录台账，全量重扫。 */
async function scanRoots(roots: string[], force: boolean): Promise<{ files: number; dirs: number }> {
  let files = 0
  let dirs = 0
  let batches = 0

  const onBatch = (rows: Parameters<typeof upsertFiles>[1]): void => {
    try {
      upsertFiles(db, rows)
      batches++
      // 每 10 批（约 2 万条）追平一次全文索引，扫描期间也能走 FTS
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
      noRecurse: SKIP_DIRS,
      force,
      signal: abortFlag,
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
 * 三种模式：
 *  - auto        启动时用。12 小时内扫过就跳过，避免每次都卡。
 *  - incremental 增量刷新。靠目录 mtime 台账，没变过的层不读盘。
 *  - full        全量重建。忽略台账，逐层重读。
 */
function startIndex(mode: 'auto' | 'incremental' | 'full' = 'auto'): void {
  if (scanning) return

  const last = Number(getSetting(db, 'lastScanAt') ?? '0')
  const have = countFiles(db)
  const fresh = Date.now() - last < 12 * 3600 * 1000

  if (mode === 'auto' && have > 1000 && fresh) {
    state.phase = 'ready'
    state.total = have
    state.seen = have
    state.finishedAt = last
    emit(true)
    return
  }

  const force = mode === 'full'

  scanning = true
  abortFlag = { aborted: false }
  state.phase = 'scanning'
  state.seen = 0
  state.startedAt = Date.now()
  state.finishedAt = null
  state.error = null
  emit(true)

  const home = paths.home
  const priority = [paths.desktop, join(home, 'Downloads'), join(home, 'Documents'), 'C:\\File']

  const run = async (): Promise<void> => {
    const t0 = Date.now()

    const first = await scanRoots(priority, force)
    state.seen = first.files + first.dirs
    emit(true)

    const all = await scanRoots([getSetting(db, 'indexScope') ?? 'C:\\'], force)

    try {
      if (countFiles(db) > 0 && ftsCount(db) === 0) rebuildFts(db)
      else drainFts(db)
    } catch (e) {
      state.error = String(e)
    }

    setSetting(db, 'lastScanAt', String(Date.now()))
    state.phase = 'ready'
    state.total = first.files + first.dirs + all.files + all.dirs
    state.seen = state.total
    state.finishedAt = Date.now()
    setSetting(db, 'lastScanMs', String(Date.now() - t0))
    setSetting(db, 'lastScanMode', mode)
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
    })
}

/** 只刷新一个目录（监测到变化时用），代价是毫秒级 */
async function refreshDir(dir: string): Promise<void> {
  const rows = await readDirLive(dir)
  try {
    upsertFiles(db, rows)
    removeMissingIn(db, dir, rows.map((r) => r.path))
    catchUpFts(db, 5000)
  } catch (e) {
    state.error = String(e)
  }
  for (const w of BrowserWindow.getAllWindows()) {
    w.webContents.send('fs:changed', { dir })
  }
}

function startWatcher(): void {
  watcher?.close()
  watcher = null
  if (getSetting(db, 'watchDesktop') === '0') return

  const home = paths.home
  const dirs = [paths.desktop, join(home, 'Downloads'), 'C:\\File'].filter(Boolean)
  watcher = watchMany(dirs, (dir) => void refreshDir(dir), 1500)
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
    },
  })

  win.once('ready-to-show', () => win.show())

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

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
    }
  })

  void app.whenReady().then(async () => {
    const savedTheme = (getSetting(db, 'theme') as ThemeSource) ?? 'system'
    nativeTheme.themeSource = savedTheme
    watchNativeTheme()

    await seedBaselineOnce()

    registerIpc({
      db,
      state,
      paths,
      startIndex: (mode?: 'auto' | 'incremental' | 'full') => startIndex(mode ?? 'incremental'),
      restartWatcher: startWatcher,
    })

    mainWindow = createMainWindow()

    setTimeout(() => {
      // 首次启动全量；之后靠 mtime 台账走增量
      startIndex('auto')
      startWatcher()
      broadcastTheme()
    }, 500)

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        mainWindow = createMainWindow()
      }
    })
  })

  app.on('window-all-closed', () => {
    watcher?.close()
    if (process.platform !== 'darwin') app.quit()
  })
}
