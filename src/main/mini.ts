import { BrowserWindow, screen, shell } from 'electron'
import { join } from 'node:path'
import { getSetting, setSetting, type Db } from './db'

/**
 * 桌面小窗（设计 §8.1 / §11.6）
 *
 * - 无边框、透明、置顶（floating 层级，不盖系统层）、不进任务栏
 * - 宽固定 300，高度按内容自适应（180–480）
 * - 默认贴屏幕右侧、垂直居中；拖动后记住位置
 * - 显示用 showInactive()：不主动抢焦点；用户点了才正常激活
 */

const WIDTH = 300
const MIN_H = 180
const MAX_H = 480
const MARGIN = 24

let mini: BrowserWindow | null = null
let saveTimer: NodeJS.Timeout | null = null
/** 建窗时记下 db，供 saveBoundsNow 这类无参出口使用 */
let stateDb: Db

type Ctx = { db: Db; preloadPath: string; rendererUrl?: string }

function clampH(h: number): number {
  if (!Number.isFinite(h)) return 300
  return Math.max(MIN_H, Math.min(MAX_H, Math.round(h)))
}

function readPos(db: Db): { x: number; y: number } | null {
  const raw = getSetting(db, 'miniPos')
  if (!raw) return null
  try {
    const o = JSON.parse(raw)
    if (typeof o.x === 'number' && typeof o.y === 'number') return { x: o.x, y: o.y }
  } catch {
    /* 坏数据就当没存过 */
  }
  return null
}

function savePos(db: Db, win: BrowserWindow): void {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    if (!win || win.isDestroyed()) return
    const b = win.getBounds()
    setSetting(db, 'miniPos', JSON.stringify({ x: b.x, y: b.y }))
  }, 400)
}

/** 默认位置：屏幕右侧、垂直居中 */
function defaultPos(h: number): { x: number; y: number } {
  const area = screen.getPrimaryDisplay().workArea
  return {
    x: area.x + area.width - WIDTH - MARGIN,
    y: Math.round(area.y + (area.height - h) / 2),
  }
}

/**
 * 校正到可见区域：屏幕分辨率变了、或上次位置在已拔掉的显示器上，
 * 都要把窗口拉回主屏，不能让它跑到屏幕外面点不到。
 */
function ensureOnScreen(x: number, y: number, h: number): { x: number; y: number } {
  const area = screen.getPrimaryDisplay().workArea
  const inX = x >= area.x && x + WIDTH <= area.x + area.width
  const inY = y >= area.y && y + h <= area.y + area.height
  if (inX && inY) return { x, y }
  return defaultPos(h)
}

export function createMiniWindow(ctx: Ctx): BrowserWindow {
  if (mini && !mini.isDestroyed()) return mini
  stateDb = ctx.db

  const h = clampH(Number(getSetting(ctx.db, 'miniHeight') ?? 320))
  const saved = readPos(ctx.db)
  const pos = saved ? ensureOnScreen(saved.x, saved.y, h) : defaultPos(h)

  mini = new BrowserWindow({
    width: WIDTH,
    height: h,
    x: pos.x,
    y: pos.y,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: ctx.preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  // floating 层级：比普通窗口高，但低于系统级界面（任务管理器等）
  mini.setAlwaysOnTop(true, 'floating')
  mini.setVisibleOnAllWorkspaces(true)
  mini.setMenuBarVisibility(false)

  mini.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  if (ctx.rendererUrl) {
    void mini.loadURL(`${ctx.rendererUrl}/mini.html`)
  } else {
    void mini.loadFile(join(__dirname, '../renderer/mini.html'))
  }

  mini.on('moved', () => mini && savePos(ctx.db, mini))
  mini.on('closed', () => {
    mini = null
  })

  return mini
}

export function getMiniWindow(): BrowserWindow | null {
  return mini && !mini.isDestroyed() ? mini : null
}

export function showMini(): void {
  const w = getMiniWindow()
  if (!w) return
  if (w.isMinimized()) w.restore()
  // 不主动抢焦点：只是显示出来
  w.showInactive()
}

export function hideMini(): void {
  const w = getMiniWindow()
  if (!w) return
  saveBoundsNow()
  w.hide()
}

/**
 * 立即把当前位置写库（不防抖）。
 * 不能只依赖 'moved' 事件：程序化 setBounds 在 Windows 上不一定触发它，
 * 用户拖动时又会触发，靠单一事件会导致「有时记住、有时忘」。
 * 所以隐藏小窗、退出应用时都强制落一次盘。
 */
export function saveBoundsNow(): void {
  const w = getMiniWindow()
  if (!w) return
  const b = w.getBounds()
  setSetting(stateDb, 'miniPos', JSON.stringify({ x: b.x, y: b.y }))
  setSetting(stateDb, 'miniHeight', String(b.height))
}

export function isMiniVisible(): boolean {
  const w = getMiniWindow()
  return !!w && w.isVisible()
}

export function toggleMini(): boolean {
  if (isMiniVisible()) {
    hideMini()
    return false
  }
  showMini()
  return true
}

/** 按内容自适应高度，底部固定（只往上长），右边缘不动 */
export function fitMiniHeight(h: number): { ok: boolean; height?: number } {
  const w = getMiniWindow()
  if (!w) return { ok: false }
  const next = clampH(h)
  const b = w.getBounds()
  if (b.height === next) return { ok: true, height: next }
  // 保持底边不动，视觉上更稳（向上长）
  const bottom = b.y + b.height
  w.setBounds({ x: b.x, y: bottom - next, width: WIDTH, height: next })
  return { ok: true, height: next }
}

export function resetMiniPos(db: Db): void {
  const w = getMiniWindow()
  const h = w ? w.getBounds().height : clampH(Number(getSetting(db, 'miniHeight') ?? 320))
  setSetting(db, 'miniPos', '')
  if (w) {
    const p = defaultPos(h)
    w.setBounds({ x: p.x, y: p.y, width: WIDTH, height: h })
  }
}

export function destroyMini(): void {
  if (mini && !mini.isDestroyed()) mini.destroy()
  mini = null
}
