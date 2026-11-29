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
const MIN_W = 240
const MAX_W = 560
const MIN_H = 120
const MAX_H = 640
const MARGIN = 24

type Ctx = { db: Db; preloadPath: string; rendererUrl?: string }

const wins = new Map<string, BrowserWindow>()
const saveTimers = new Map<string, NodeJS.Timeout>()
/** 每个面板最后一次「自动贴合」的高度，用来判断当前高度是不是用户手动改的 */
const lastFitHeight = new Map<string, number>()
let stateCtx: Ctx | null = null

export type MiniTarget = { key: string; folder?: string }

function keyOf(folder?: string): string {
  return folder ? folder.toLowerCase() : ''
}

function clampH(h: number): number {
  if (!Number.isFinite(h)) return 320
  return Math.max(MIN_H, Math.min(MAX_H, Math.round(h)))
}

function clampW(w: number): number {
  if (!Number.isFinite(w)) return WIDTH
  return Math.max(MIN_W, Math.min(MAX_W, Math.round(w)))
}

/** 用户手动拖过边缘之后，就不再自动贴合内容（否则会被强行改回去） */
function userSized(db: Db, key: string): boolean {
  return getSetting(db, `miniUserSized:${key}`) === '1'
}

function setUserSized(db: Db, key: string, v: boolean): void {
  setSetting(db, `miniUserSized:${key}`, v ? '1' : '0')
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

function defaultPos(h: number, offsetIndex = 0, width = WIDTH): { x: number; y: number } {
  const area = screen.getPrimaryDisplay().workArea
  return {
    x: area.x + area.width - width - MARGIN - offsetIndex * (width + 12),
    y: Math.round(area.y + (area.height - h) / 2),
  }
}

function ensureOnScreen(
  x: number,
  y: number,
  h: number,
  offsetIndex: number,
  width = WIDTH,
): { x: number; y: number } {
  const area = screen.getPrimaryDisplay().workArea
  const inX = x >= area.x && x + width <= area.x + area.width
  const inY = y >= area.y && y + h <= area.y + area.height
  return inX && inY ? { x, y } : defaultPos(h, offsetIndex, width)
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
  const widthKey = `miniWidth:${key}`
  const h = clampH(Number(getSetting(ctx.db, heightKey) ?? getSetting(ctx.db, 'miniHeight') ?? 320))
  const w = clampW(Number(getSetting(ctx.db, widthKey) ?? WIDTH))
  const saved = readPos(ctx.db, key)
  const offsetIndex = wins.size
  const pos = saved ? ensureOnScreen(saved.x, saved.y, h, offsetIndex, w) : defaultPos(h, offsetIndex, w)

  const workArea = screen.getPrimaryDisplay().workArea

  const win = new BrowserWindow({
    width: w,
    height: h,
    x: pos.x,
    y: pos.y,
    show: false,
    frame: false,
    transparent: true,
    // 允许拖动边缘缩放，但用 min/max 夹住范围，避免缩成一个点或铺满屏幕
    resizable: true,
    minWidth: MIN_W,
    maxWidth: MAX_W,
    minHeight: MIN_H,
    // 上限取「内容上限」和「屏幕能放下的高度」两者较小值
    maxHeight: Math.min(MAX_H, Math.max(MIN_H, workArea.height - 80)),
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

  // 「总在最上方」可在小窗右键菜单里开关（默认开）。
  // 有些用户需要让它被其他窗口盖住，硬编码置顶会一直挡着别人。
  // 创建时直接读设置（默认置顶，用户可在右键菜单里关掉）
  win.setAlwaysOnTop(getSetting(ctx.db, 'miniOnTop:' + key) !== '0', 'floating')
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
  // 用户拖边缘改过大小：记住尺寸，并停止自动贴合内容
  win.on('resized', () => {
    if (win.isDestroyed()) return
    const b = win.getBounds()
    setSetting(ctx.db, `miniHeight:${key}`, String(clampH(b.height)))
    setSetting(ctx.db, `miniWidth:${key}`, String(clampW(b.width)))
    setUserSized(ctx.db, key, true)
  })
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

/**
 * 小窗显示时重新应用一次「总在最上方」。
 * 主窗口被激活（点击、Alt+Tab）之后，floating 层级的小窗会退到后面，
 * 表现就是「小窗被别的窗口挡住了」。每次 show 都重新抬一次。
 */
export function reassertOnTop(key: string): void {
  const w = getMiniWindow(key)
  if (!w || w.isDestroyed() || !stateCtx) return
  if (!isPinnedTop(stateCtx.db, key)) return
  w.setAlwaysOnTop(true, 'floating')
  w.moveTop()
}

export function showPanel(key = ''): void {
  // 先按设置把置顶层级抬起来，再显示（避免显示出来立刻被主窗口盖住）
  try {
    reassertOnTop(key)
  } catch {
    /* 抬不起来就按原样显示 */
  }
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

/** 这个小窗是否「总在最上方」（默认 true，用户可关掉） */
export function isPinnedTop(db: Db, key: string): boolean {
  return getSetting(db, 'miniOnTop:' + keyOf(key)) !== '0'
}

/** 切换「总在最上方」：立即作用到窗口并持久化，返回生效后的状态 */
export function setPinnedTop(db: Db, key: string, on: boolean): boolean {
  setSetting(db, 'miniOnTop:' + keyOf(key), on ? '1' : '0')
  const w = getMiniWindow(key)
  if (w && !w.isDestroyed()) {
    // 'floating' 让它在普通窗口之上，但不会盖住全屏应用
    w.setAlwaysOnTop(on, 'floating')
    return w.isAlwaysOnTop()
  }
  return on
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

export function fitMiniHeight(key: string, h: number): { ok: boolean; height?: number; skipped?: boolean } {
  const w = getMiniWindow(key)
  if (!w) return { ok: false }
  // 用户手动拖过大小就不自动改，否则每刷新一次内容窗口就被强行改回去
  if (stateCtx && userSized(stateCtx.db, keyOf(key))) return { ok: true, skipped: true }
  const next = clampH(h)
  const b = w.getBounds()
  if (b.height === next) return { ok: true, height: next }
  // 固定顶边：内容变高/变矮时窗口向下伸缩，y 保持不变。
  // 固定顶边：内容变高/变矮时窗口向下伸缩，y 保持不变。
  w.setBounds({ x: b.x, y: b.y, width: b.width, height: next })
  lastFitHeight.set(keyOf(key), next)
  if (stateCtx) setSetting(stateCtx.db, `miniHeight:${keyOf(key)}`, String(next))
  return { ok: true, height: next }
}

/** 恢复「按内容自适应」：清掉手动缩放的标记，允许重新贴合 */
export function resetMiniSizing(db: Db, key = ''): void {
  const k = keyOf(key)
  setUserSized(db, k, false)
  const w = getMiniWindow(key)
  if (w && !w.isDestroyed()) {
    const b = w.getBounds()
    w.setBounds({ x: b.x, y: b.y, width: WIDTH, height: clampH(Number(getSetting(db, `miniHeight:${k}`) ?? 320)) })
  }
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
    setSetting(stateCtx.db, `miniWidth:${k}`, String(b.width))
    // 记住的是「用户自己调过」这件事：高度与最后一次自动贴合值不同，就认为他手动调过。
    // 不能只依赖窗口 resized 事件——程序化 setBounds 不一定触发它。
    const fit = lastFitHeight.get(k)
    if (fit === undefined || Math.abs(fit - b.height) > 1) setUserSized(stateCtx.db, k, true)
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
