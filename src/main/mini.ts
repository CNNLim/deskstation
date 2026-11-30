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
/** 贴顶收起后露出的细长条高度（能悬停、能看见，又不挡视线） */
const DOCK_STRIP = 10
/** 贴顶时默认宽度 */
const DOCK_W = 460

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

/** 这个面板是否「悬停自动展开 / 离开自动收起」 */
export function isAutoHide(db: Db, key: string): boolean {
  return getSetting(db, 'miniAutoHide:' + key) === '1'
}

/** 当前是否已展开（贴靠 + 自动收起时才需要区分） */
const expandedState = new Map<string, boolean>()
/** 每个面板的悬停监听定时器 */
const hoverTimers = new Map<string, NodeJS.Timeout>()

/**
 * 贴靠屏幕的哪一条边。
 *
 * 之前写死成「屏幕正上方居中」是错的：用户想贴哪儿就该能贴哪儿。
 * 现在支持四条边，并且**沿边方向的位置保留用户自己拖到的坐标**，
 * 不再强行居中。
 */
export type DockEdge = 'none' | 'top' | 'bottom' | 'left' | 'right'

function normalizeEdge(v: string | null | undefined): DockEdge {
  return v === 'top' || v === 'bottom' || v === 'left' || v === 'right' ? v : 'none'
}

/** 这个面板贴在哪条边（兼容旧值 '1' = top） */
export function dockEdge(db: Db, key: string): DockEdge {
  const raw = getSetting(db, 'miniDock:' + key)
  if (raw === '1') return 'top'
  return normalizeEdge(raw)
}

/** 旧接口：只判断「有没有贴靠」 */
export function isDockTop(db: Db, key: string): boolean {
  return dockEdge(db, key) !== 'none'
}

function anchorOf(db: Db, key: string, w: number, h: number): { x: number; y: number } {
  return readPos(db, key) ?? defaultPos(h, 0, w)
}

/**
 * 按设置把窗口几何摆好。
 *
 * 收起时**不改变窗口尺寸**，而是把它整体往屏幕外挪，只露出靠边那一条。
 * 为什么不用「把高度设成 10」：Windows 对窗口有最小高度限制
 * （实测无论怎么设 minimumSize 或关掉 resizable，都会被夹到约 39px），
 * 那样收起效果会变成一块 39px 的挡板。挪出屏幕是唯一可靠的做法。
 */
export function applyDock(key: string): void {
  const w = getMiniWindow(key)
  if (!w || w.isDestroyed() || !stateCtx) return
  const area = screen.getPrimaryDisplay().workArea
  const edge = dockEdge(stateCtx.db, key)
  const autoHide = isAutoHide(stateCtx.db, key)
  const full = clampH(
    Number(getSetting(stateCtx.db, 'miniHeight:' + key) ?? getSetting(stateCtx.db, 'miniHeight') ?? 320),
  )
  const width = clampW(Number(getSetting(stateCtx.db, 'miniWidth:' + key) ?? WIDTH))

  if (edge === 'none') {
    stopHoverWatch(key)
    const pos = anchorOf(stateCtx.db, key, width, full)
    expandedState.set(key, true)
    try {
      w.setMinimumSize(MIN_W, MIN_H)
      w.setResizable(true)
    } catch {
      /* 忽略 */
    }
    w.setBounds({ x: pos.x, y: pos.y, width, height: full })
    notifyDockState(key)
    return
  }

  const expanded = autoHide ? (expandedState.get(key) ?? false) : true
  expandedState.set(key, expanded)

  // 沿边方向保留用户自己的位置（只是夹回工作区内），不强行居中
  const anchor = anchorOf(stateCtx.db, key, width, full)
  const clampX = Math.max(area.x, Math.min(anchor.x, area.x + area.width - width))
  const clampY = Math.max(area.y, Math.min(anchor.y, area.y + area.height - full))

  const shiftV = expanded ? 0 : Math.max(0, full - DOCK_STRIP)
  const shiftH = expanded ? 0 : Math.max(0, width - DOCK_STRIP)

  let x = clampX
  let y = clampY
  if (edge === 'top') y = area.y - shiftV
  else if (edge === 'bottom') y = area.y + area.height - full + shiftV
  else if (edge === 'left') x = area.x - shiftH
  else if (edge === 'right') x = area.x + area.width - width + shiftH

  try {
    w.setResizable(true)
    w.setMinimumSize(MIN_W, MIN_H)
  } catch {
    /* 个别平台不支持就算了 */
  }
  w.setBounds({ x: Math.round(x), y: Math.round(y), width, height: full })
  if (!w.isVisible()) w.showInactive()

  // 自动收起时才需要盯鼠标；不自动收起就停掉监听，避免空转
  if (autoHide) startHoverWatch(key)
  else stopHoverWatch(key)
  notifyDockState(key)
}

/** 把当前的贴靠状态推给界面（界面据此决定画不画那条细边、画在哪一侧） */
function notifyDockState(key: string): void {
  const w = getMiniWindow(key)
  if (!w || w.isDestroyed() || !stateCtx) return
  const edge = dockEdge(stateCtx.db, key)
  const autoHide = isAutoHide(stateCtx.db, key)
  const expanded = expandedState.get(key) ?? true
  try {
    w.webContents.send('mini:dockState', { edge, autoHide, expanded })
  } catch {
    /* 页面还没加载好，忽略 */
  }
}

/**
 * 主进程侧盯鼠标：**不再让界面来回发「我进来了/我出去了」**。
 *
 * 之前是前端 onMouseEnter 展开、onMouseLeave 收起，窗口一变高，
 * 鼠标就处在「离开」的判定里 → 收起 → 又「进入」→ 展开，
 * 于是疯狂来回刷新（用户看到的就是疯狂加载）。
 * 现在由主进程按固定节拍读光标位置，进/出都有明确的滞回，绝不抖。
 */
function startHoverWatch(key: string): void {
  if (hoverTimers.has(key)) return
  const timer = setInterval(() => {
    const w = getMiniWindow(key)
    if (!w || w.isDestroyed() || !stateCtx) {
      stopHoverWatch(key)
      return
    }
    if (!w.isVisible()) return
    const edge = dockEdge(stateCtx.db, key)
    if (edge === 'none' || !isAutoHide(stateCtx.db, key)) {
      stopHoverWatch(key)
      return
    }
    let cur: { x: number; y: number }
    try {
      cur = screen.getCursorScreenPoint()
    } catch {
      return
    }
    const b = w.getBounds()
    const expanded = expandedState.get(key) ?? false
    // 收起态：只有露在屏幕内的那一条算「碰到」；留 2px 容差防止边缘抖动
    // 展开态：整个窗口都算「在里面」，另外留一点余量，鼠标滑出边缘才收
    const pad = 2
    let inside: boolean
    if (expanded) {
      inside =
        cur.x >= b.x - pad &&
        cur.x <= b.x + b.width + pad &&
        cur.y >= b.y - pad &&
        cur.y <= b.y + b.height + pad
    } else {
      // 收起时窗口大部分在屏幕外，只判断可见那条
      const strip = {
        x: edge === 'left' ? b.x + b.width - DOCK_STRIP : b.x,
        y: edge === 'top' ? b.y + b.height - DOCK_STRIP : b.y,
        w: edge === 'left' || edge === 'right' ? DOCK_STRIP : b.width,
        h: edge === 'top' || edge === 'bottom' ? DOCK_STRIP : b.height,
      }
      inside =
        cur.x >= strip.x - pad &&
        cur.x <= strip.x + strip.w + pad &&
        cur.y >= strip.y - pad &&
        cur.y <= strip.y + strip.h + pad
    }
    if (inside !== expanded) {
      expandedState.set(key, inside)
      applyDock(key)
    }
  }, 120)
  hoverTimers.set(key, timer)
}

function stopHoverWatch(key: string): void {
  const t = hoverTimers.get(key)
  if (t) {
    clearInterval(t)
    hoverTimers.delete(key)
  }
}

/** 设置贴靠边（'none' 取消贴靠） */
export function setDockEdge(db: Db, key: string, edge: DockEdge): void {
  const next = normalizeEdge(edge)
  setSetting(db, 'miniDock:' + key, next)
  if (next === 'none') {
    // 取消贴靠时把自动收起也关掉，避免留在只剩一条的怪状态
    setSetting(db, 'miniAutoHide:' + key, '0')
    expandedState.set(key, true)
    stopHoverWatch(key)
  }
  applyDock(key)
}

/** 兼容旧接口：true = 贴到顶部，false = 取消 */
export function setDockTop(db: Db, key: string, on: boolean): void {
  setDockEdge(db, key, on ? 'top' : 'none')
}

/** 设置/取消自动收起（只有贴靠时有意义） */
export function setAutoHide(db: Db, key: string, on: boolean): void {
  setSetting(db, 'miniAutoHide:' + key, on ? '1' : '0')
  expandedState.set(key, !on)
  applyDock(key)
}

/** 展开/收起（保留给菜单「立刻收起」用；悬停由主进程自己判定） */
export function setExpanded(key: string, expanded: boolean): void {
  if (!stateCtx) return
  if (dockEdge(stateCtx.db, key) === 'none' || !isAutoHide(stateCtx.db, key)) return
  if (expandedState.get(key) === expanded) return
  expandedState.set(key, expanded)
  applyDock(key)
}

/** 打开（或取回）待办面板 */
export function openTodoPanel(ctx: Ctx): BrowserWindow {
  stateCtx = ctx
  const win = openPanel(ctx, undefined, undefined, true)
  if (!win.isVisible()) {
    const showIt = (): void => {
      if (!win.isDestroyed() && !win.isVisible()) win.showInactive()
    }
    win.webContents.once('did-finish-load', showIt)
    setTimeout(showIt, 600)
  }
  return win
}

export function isTodoPanelOpen(): boolean {
  return !!getMiniWindow('todo')
}

/** 已钉住的文件小窗（文件路径列表） */
export function pinnedFiles(db: Db): string[] {
  const raw = getSetting(db, 'miniFiles')
  if (!raw) return []
  try {
    const arr = JSON.parse(raw)
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string' && !!x) : []
  } catch {
    return []
  }
}

function setPinnedFiles(db: Db, list: string[]): void {
  setSetting(db, 'miniFiles', JSON.stringify(list))
}

/** 给某个文件（软件快捷方式、文档等）建立小窗 */
export function pinFile(ctx: Ctx, file: string): BrowserWindow {
  stateCtx = ctx
  const list = pinnedFiles(ctx.db)
  if (!list.some((x) => x.toLowerCase() === file.toLowerCase())) {
    setPinnedFiles(ctx.db, [...list, file])
  }
  const win = openPanel(ctx, undefined, file)
  // openPanel 里是 show:false（等页面加载好再显示）。
  // 用户点「建立小窗」之后必须真的看到窗口，所以这里补一次显示；
  // 不抢焦点（showInactive），避免把用户正在用的窗口顶掉。
  if (!win.isVisible()) {
    const showIt = (): void => {
      if (!win.isDestroyed() && !win.isVisible()) win.showInactive()
    }
    win.webContents.once('did-finish-load', showIt)
    // 兜底：万一 did-finish-load 已经过了
    setTimeout(showIt, 600)
  }
  return win
}

/** 关闭某个文件小窗并从列表里移除 */
export function unpinFile(ctx: Ctx, file: string): void {
  const list = pinnedFiles(ctx.db).filter((x) => x.toLowerCase() !== file.toLowerCase())
  setPinnedFiles(ctx.db, list)
  closePanel('file:' + file.toLowerCase())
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
export function openPanel(ctx: Ctx, folder?: string, file?: string, todo = false): BrowserWindow {
  stateCtx = ctx
  // 文件小窗用 file: 前缀，避免和同名文件夹撞 key；待办面板固定 key = 'todo'
  const key = todo ? 'todo' : file ? 'file:' + file.toLowerCase() : keyOf(folder)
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

  const query = { key, ...(folder ? { folder } : {}), ...(file ? { file } : {}), ...(todo ? { todo: '1' } : {}) }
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
    // 贴顶 + 自动收起时，收起状态的高度只有 10px —— 那不是用户想要的窗口高度，
    // 存下去会导致下次展开也只有 10px，所以跳过高度记录。
    if (isDockTop(ctx.db, key)) {
      const b2 = win.getBounds()
      setSetting(ctx.db, `miniWidth:${key}`, String(clampW(b2.width)))
      return
    }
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
  // 按「贴顶 / 自动收起」设置摆好几何；没有这些设置就保持原来的浮动位置
  try {
    applyDock(key)
  } catch {
    /* 摆不好就按原样显示 */
  }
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
  // 贴顶的小窗恢复显示时重新摆一次：收起状态应该还是收起状态
  try {
    if (stateCtx && isDockTop(stateCtx.db, key)) applyDock(key)
  } catch {
    /* 忽略 */
  }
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
  // 贴顶模式下窗口几何由 applyDock 统一管（收起 10px / 展开完整高度），
  // 不能再让「按内容自适应」插手，否则收起态会被内容高度顶回去，根本收不起来。
  if (stateCtx && isDockTop(stateCtx.db, key)) return { ok: true, skipped: true }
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
