import { BrowserWindow, screen, shell } from 'electron'
import { join } from 'node:path'
import { getSetting, setSetting, type Db } from './db'

/**
 * 桌面小窗（设计 §8.1 / §11.6）+ 文件夹面板
 *
 * 两种小窗：
 *  - 默认面板（key = ''）：最近动过 + 常用软件 + 可展开搜索
 *  - 文件夹面板（key = 文件夹路径）：只显示该文件夹内容，不显示搜索
 *
 * 每个面板独立记位置（settings 里 miniPos:<key>），互不覆盖。
 */

const WIDTH = 300
const MIN_H = 180
const MAX_H = 480
const MARGIN = 24

type Ctx = { db: Db; preloadPath: string; rendererUrl?: string }

const wins = new Map<string, BrowserWindow>()
const saveTimers = new Map<string, NodeJS.Timeout>()
let stateCtx: Ctx | null = null

export type MiniTarget = { key: string; folder?: string }

function keyOf(folder?: string): string {
  return folder ? folder.toLowerCase() : ''
}

function clampH(h: number): number {
  if (!Number.isFinite(h)) return 320
  return Math.max(MIN_H, Math.min(MAX_H, Math.round(h)))
}

function readPos(db: Db, key: string): { x: number; y: number } | null {
  const raw = getSetting(db, `miniPos:${key}`) ?? (key === '' ? getSetting(db, 'miniPos') : null)
  if (!raw) return null
  try {
    const o = JSON.parse(raw)
    if (typeof o.x === 'number' && typeof o.y === 'number') return { x: o.x, y: o.y }
  } catch {
    /* 坏数据当没存过 */
  }
  return null
}

function defaultPos(h: number, offsetIndex = 0): { x: number; y: number } {
  const area = screen.getPrimaryDisplay().workArea
  return {
    x: area.x + area.width - WIDTH - MARGIN - offsetIndex * (WIDTH + 12),
    y: Math.round(area.y + (area.height - h) / 2),
  }
}

function ensureOnScreen(x: number, y: number, h: number, offsetIndex: number): { x: number; y: number } {
  const area = screen.getPrimaryDisplay().workArea
  const inX = x >= area.x && x + WIDTH <= area.x + area.width
  const inY = y >= area.y && y + h <= area.y + area.height
  return inX && inY ? { x, y } : defaultPos(h, offsetIndex)
}

export function pinnedFolders(db: Db): string[] {
  const raw = getSetting(db, 'miniPinned')
  if (!raw) return []
  try {
    const arr = JSON.parse(raw)
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string' && !!x) : []
  } catch {
    return []
  }
}

function setPinnedFolders(db: Db, list: string[]): void {
  setSetting(db, 'miniPinned', JSON.stringify(list))
}

/** 建立（或取回）一个面板 */
export function openPanel(ctx: Ctx, folder?: string): BrowserWindow {
  stateCtx = ctx
  const key = keyOf(folder)
  const existing = wins.get(key)
  if (existing && !existing.isDestroyed()) {
    if (!existing.isVisible()) existing.showInactive()
    return existing
  }

  const heightKey = `miniHeight:${key}`
  const h = clampH(Number(getSetting(ctx.db, heightKey) ?? getSetting(ctx.db, 'miniHeight') ?? 320))
  const saved = readPos(ctx.db, key)
  const offsetIndex = wins.size
  const pos = saved ? ensureOnScreen(saved.x, saved.y, h, offsetIndex) : defaultPos(h, offsetIndex)

  const win = new BrowserWindow({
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

  win.setAlwaysOnTop(true, 'floating')
  win.setVisibleOnAllWorkspaces(true)
  win.setMenuBarVisibility(false)
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  const query = { key, ...(folder ? { folder } : {}) }
  if (ctx.rendererUrl) {
    const qs = new URLSearchParams(query).toString()
    void win.loadURL(`${ctx.rendererUrl}/mini.html?${qs}`)
  } else {
    void win.loadFile(join(__dirname, '../renderer/mini.html'), { query })
  }

  const saveLater = (): void => {
    const t = saveTimers.get(key)
    if (t) clearTimeout(t)
    saveTimers.set(
      key,
      setTimeout(() => {
        if (win.isDestroyed()) return
        const b = win.getBounds()
        setSetting(ctx.db, `miniPos:${key}`, JSON.stringify({ x: b.x, y: b.y }))
      }, 400),
    )
  }
  win.on('moved', saveLater)
  win.on('closed', () => {
    wins.delete(key)
  })

  wins.set(key, win)
  return win
}

export function createMiniWindow(ctx: Ctx): BrowserWindow {
  return openPanel(ctx, undefined)
}

export function getMiniWindow(key = ''): BrowserWindow | null {
  const w = wins.get(keyOf(key))
  return w && !w.isDestroyed() ? w : null
}

export function listPanels(): { key: string; visible: boolean; window: BrowserWindow }[] {
  return [...wins.entries()]
    .filter(([, w]) => !w.isDestroyed())
    .map(([key, window]) => ({ key, visible: window.isVisible(), window }))
}

export function showPanel(key = ''): void {
  const w = getMiniWindow(key)
  if (!w) return
  if (w.isMinimized()) w.restore()
  w.showInactive()
}

export function hidePanel(key = ''): void {
  const w = getMiniWindow(key)
  if (!w) return
  saveBoundsNow(key)
  w.hide()
}

export function isPanelVisible(key = ''): boolean {
  const w = getMiniWindow(key)
  return !!w && w.isVisible()
}

export function togglePanel(key = ''): boolean {
  if (isPanelVisible(key)) {
    hidePanel(key)
    return false
  }
  showPanel(key)
  return true
}

/** 关闭某个面板并从「已钉住」列表里移除 */
export function closePanel(key: string): void {
  const w = getMiniWindow(key)
  if (key && stateCtx) {
    setPinnedFolders(
      stateCtx.db,
      pinnedFolders(stateCtx.db).filter((p) => keyOf(p) !== keyOf(key)),
    )
  }
  if (w) w.destroy()
  wins.delete(keyOf(key))
}

export function fitMiniHeight(key: string, h: number): { ok: boolean; height?: number } {
  const w = getMiniWindow(key)
  if (!w) return { ok: false }
  const next = clampH(h)
  const b = w.getBounds()
  if (b.height === next) return { ok: true, height: next }
  // 固定顶边：内容变高/变矮时窗口向下伸缩，y 保持不变。
  // 若固定底边，高度每次变化都会带动 y 漂移，导致「记住的位置」对不上。
  w.setBounds({ x: b.x, y: b.y, width: WIDTH, height: next })
  if (stateCtx) setSetting(stateCtx.db, `miniHeight:${keyOf(key)}`, String(next))
  return { ok: true, height: next }
}

/** 立即把位置写库（不防抖）：隐藏面板、退出应用时调用 */
export function saveBoundsNow(key?: string): void {
  if (!stateCtx) return
  const entries = key === undefined ? [...wins.entries()] : [[keyOf(key), getMiniWindow(key)] as const]
  for (const [k, w] of entries) {
    if (!w || w.isDestroyed()) continue
    const b = w.getBounds()
    setSetting(stateCtx.db, `miniPos:${k}`, JSON.stringify({ x: b.x, y: b.y }))
    setSetting(stateCtx.db, `miniHeight:${k}`, String(b.height))
  }
}

export function resetMiniPos(db: Db, key = ''): void {
  setSetting(db, `miniPos:${keyOf(key)}`, '')
  const w = getMiniWindow(key)
  const h = w ? w.getBounds().height : clampH(Number(getSetting(db, 'miniHeight') ?? 320))
  const p = defaultPos(h, 0)
  if (w) w.setBounds({ x: p.x, y: p.y, width: WIDTH, height: h })
}

export function destroyMini(): void {
  for (const [, w] of wins) if (!w.isDestroyed()) w.destroy()
  wins.clear()
}

export function isFolderPanelOpen(folder: string): boolean {
  return !!getMiniWindow(folder)
}
