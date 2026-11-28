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
} from './db'
import { registerIpc, watchNativeTheme, broadcastTheme } from './ipc'
import { scanAll } from './scanner'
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

/**
 * 索引。
 * 策略：
 *  1. 12 小时内扫过就不重复全盘扫（避免每次开应用都卡几分钟）
 *  2. 先扫常用目录（桌面/下载/文档/文献库），让有用的东西立刻可搜
 *  3. 全盘批次写入放在事务里，批间让出事件循环
 *  4. FTS 全文索引在扫描结束后一次性重建，不在扫描期间逐条维护
 */
function startIndex(force = false): void {
  if (scanning) return

  const last = Number(getSetting(db, 'lastScanAt') ?? '0')
  const have = countFiles(db)
  const fresh = Date.now() - last < 12 * 3600 * 1000

  if (!force && have > 1000 && fresh) {
    state.phase = 'ready'
    state.total = have
    state.seen = have
    state.finishedAt = last
    emit(true)
    return
  }

  scanning = true
  abortFlag = { aborted: false }
  state.phase = 'scanning'
  state.seen = 0
  state.startedAt = Date.now()
  state.finishedAt = null
  state.error = null
  emit(true)

  const run = async (): Promise<void> => {
    const home = paths.home
    const priority = [
      paths.desktop,
      join(home, 'Downloads'),
      join(home, 'Documents'),
      'C:\\File',
    ]

    let files = 0
    let dirs = 0
    let batches = 0

    // 每 10 批（约 2 万条）追平一次全文索引，保证扫描期间也能走 FTS
    const onBatch = (rows: Parameters<typeof upsertFiles>[1]): void => {
      try {
        upsertFiles(db, rows)
        batches++
        if (batches % 10 === 0) catchUpFts(db)
      } catch (e) {
        state.error = String(e)
      }
    }

    // 第一轮：常用目录，快速可用
    for (const root of priority) {
      if (abortFlag.aborted) break
      if (!(await exists(root))) continue
      const r = await scanAll({
        root,
        noRecurse: SKIP_DIRS,
        signal: abortFlag,
        onBatch,
        onProgress: (seen) => {
          state.seen = seen + files
          emit()
        },
      })
      files += r.files
      dirs += r.dirs
      state.seen = files + dirs
      emit(true)
    }

    // 第二轮：全盘
    if (!abortFlag.aborted) {
      const root = getSetting(db, 'indexScope') ?? 'C:\\'
      const r = await scanAll({
        root,
        noRecurse: SKIP_DIRS,
        signal: abortFlag,
        onBatch,
        onProgress: (seen) => {
          state.seen = files + dirs + seen
          emit()
        },
      })
      files += r.files
      dirs += r.dirs
    }

    // 收尾：补齐水位线以上全部行
    try {
      if (countFiles(db) > 0 && ftsCount(db) === 0) rebuildFts(db)
      else drainFts(db)
    } catch (e) {
      state.error = String(e)
    }

    setSetting(db, 'lastScanAt', String(Date.now()))
    state.phase = 'ready'
    state.total = files + dirs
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
    })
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
      startIndex: () => startIndex(true),
    })

    mainWindow = createMainWindow()

    setTimeout(() => {
      startIndex(false)
      broadcastTheme()
    }, 500)

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        mainWindow = createMainWindow()
      }
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}

export { ftsCount }
