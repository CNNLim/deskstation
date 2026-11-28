import { app, BrowserWindow, shell, nativeTheme } from 'electron'
import { join } from 'node:path'
import { readdir } from 'node:fs/promises'
import { appPaths } from './paths'
import { openDb, addBaseline, getBaseline, getSetting, upsertFiles } from './db'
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

async function seedBaselineOnce(): Promise<void> {
  if (getSetting(db, 'baselineDone') === '1') return
  try {
    const entries = await readdir(paths.desktop, { withFileTypes: true })
    addBaseline(
      db,
      entries.map((e) => join(paths.desktop, e.name)),
    )
    // 基线一旦记下就不再自动重建
    const { setSetting } = await import('./db')
    setSetting(db, 'baselineDone', '1')
  } catch {
    /* 桌面读不到就先不建基线，不影响启动 */
  }
}

function startIndex(): void {
  if (scanning) return
  scanning = true
  state.phase = 'scanning'
  state.seen = 0
  state.startedAt = Date.now()
  state.finishedAt = null
  state.error = null

  const emit = (force = false): void => {
    const now = Date.now()
    if (!force && now - lastEmit < 400) return
    lastEmit = now
    for (const w of BrowserWindow.getAllWindows()) {
      w.webContents.send('index:progress', { ...state })
    }
  }
  emit(true)

  const root = getSetting(db, 'indexScope') ?? 'C:\\'

  scanAll({
    root,
    noRecurse: [
      'C:\\Windows',
      'C:\\ProgramData',
      'C:\\$Recycle.Bin',
      'C:\\System Volume Information',
      'C:\\Recovery',
      'C:\\PerfLogs',
    ],
    onBatch: (rows) => {
      try {
        upsertFiles(db, rows)
      } catch (e) {
        state.error = String(e)
      }
      emit()
    },
    onProgress: (seen) => {
      state.seen = seen
      emit()
    },
  })
    .then((r) => {
      state.phase = 'ready'
      state.total = r.files + r.dirs
      state.seen = state.total
      state.finishedAt = Date.now()
      emit(true)
    })
    .catch((e) => {
      state.phase = 'error'
      state.error = String(e)
      emit(true)
    })
    .finally(() => {
      scanning = false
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

    registerIpc({ db, state, paths, startIndex })

    mainWindow = createMainWindow()

    // 窗口起来之后再开始扫，避免抢启动带宽
    setTimeout(() => {
      startIndex()
      broadcastTheme()
    }, 600)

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
