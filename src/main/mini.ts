import { BrowserWindow, screen, shell } from 'electron'
import { join } from 'node:path'
import { getSetting, setSetting, type Db } from './db'
import { lockWindowZoom } from './zoom-lock'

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

/**
 * 这个面板是否被「钉住」——钉住 = 不自动收起，一直看得见。
 *
 * 必须和「总在最上方」分开：置顶默认是开的（层级），
 * 如果把「钉住」也绑在置顶上，那自动收起就永远失效了（真踩过这个坑）。
 * 钉住默认关闭，用户点了才生效。
 */
export function isPinOpen(db: Db, key: string): boolean {
  return getSetting(db, 'miniPinOpen:' + key) === '1'
}

export function setPinOpen(db: Db, key: string, on: boolean): void {
  setSetting(db, 'miniPinOpen:' + key, on ? '1' : '0')
  /**
   * 语义保持「钉住优先，但收纳开关本身不动」：
   *   · 钉住时不收起（applyDock / dockStateOf 里 pinned 直接压过 autoHide）
   *   · 取消钉住后，如果「收纳」还开着，就恢复「鼠标移开自动收起」
   * 反方向「开收纳 → 自动解除钉住」在 setAutoHide 里（最后一次操作赢）。
   */
  if (on) {
    expandedState.set(key, true)
    stopHoverWatch(key)
  }
  applyDock(key)
  // 界面上的「钉住 / 收纳」勾选跟着变（两边同步，别出现界面和主进程不一致）
  const w = getMiniWindow(key)
  if (w && !w.isDestroyed()) w.webContents.send('mini:pinChanged', { key, pinned: on })
}

/** 这个面板是否「悬停自动展开 / 离开自动收起」 */
export function isAutoHide(db: Db, key: string): boolean {
  return getSetting(db, 'miniAutoHide:' + key) === '1'
}

/** 当前是否已展开（贴靠 + 自动收起时才需要区分） */
const expandedState = new Map<string, boolean>()

/**
 * 「这个面板现在到底该是什么样」的**唯一事实来源**。
 *
 * 踩过的坑（用户反馈「待办小窗缩小显示有问题、不靠近屏幕边缘也缩小了、
 * 鼠标移到那边也展开不了」）：
 *   主进程认为「钉住 = 永远展开」→ 窗口留在屏幕里、完整高度；
 *   而渲染进程自己用 `dock && autoHide` 猜展开状态 → 以为该收起，
 *   于是在窗口**底部**画了一条 10px 细条（离屏幕边缘 142px），内容全不渲染。
 *   因为钉住时主进程不盯鼠标，这条细条永远展不开 —— 面板彻底点不动。
 *
 * 修法：展开/钉住一律由这里算，界面只负责照做，不再自己推导。
 */
export function dockStateOf(
  db: Db,
  key: string,
): { dock: boolean; edge: DockEdge; autoHide: boolean; expanded: boolean; pinned: boolean } {
  const edge = dockEdge(db, key)
  const autoHide = isAutoHide(db, key)
  const pinned = isPinOpen(db, key)
  // 贴靠 + 收纳 才会收；钉住永远展开（钉住优先，但不动收纳开关）；不贴靠永远展开
  const expanded = edge === 'none' || pinned || !autoHide ? true : (expandedState.get(key) ?? false)
  return { dock: edge !== 'none', edge, autoHide, expanded, pinned }
}
/** 每个面板的悬停监听定时器 */
const hoverTimers = new Map<string, NodeJS.Timeout>()
/** 几何过渡的定时器 */
const animTimers = new Map<string, NodeJS.Timeout>()
/** 每个窗口当前正在动画到的目标矩形（用于识别「重复请求同一目标」） */
const animTargets = new Map<string, Electron.Rectangle>()
/**
 * 「这次改几何是我自己做的」标记。
 * 用来区分「程序摆位置」和「用户拖窗口」——
 * 用户拖动时必须解除贴靠，程序摆位置时不能误判成拖动。
 */
const programmatic = new Set<string>()

/**
 * 平滑过渡窗口几何。
 *
 * 用户反馈：「小窗展开和收起的动画帧率很低，而且动画都不是很丝滑，
 *            要合理的动画曲率，高帧率」。
 *
 * 这里做的四件事：
 *
 * ① 曲率按方向分开。展开用 easeOutQuint —— 一上来就走，末尾慢慢贴合，
 *   像抽屉被推出来；收起用 easeInOutQuint —— 先蓄力再收，不会「啪」地弹走。
 *   （之前两个方向都用 easeInOutCubic，展开时前半段显得拖沓。）
 *
 * ② 时长 260ms。60Hz 下约 16 帧、120Hz 下约 31 帧。帧数越多，观感越顺；
 *   220ms 在 60Hz 下只有 13 帧，稍微掉一帧就能看出来。
 *
 * ③ 不用 setInterval。setInterval(16) 在索引/扫描这类 CPU 忙的时候会漂移，
 *   一次积压好几帧一起触发，看起来就是「一顿一顿」。
 *   改成 setTimeout 串起来、用 performance.now() 计时：
 *   每帧算完再排下一帧，永远不会积压。
 *
 * ④ 收尾帧精确落在目标矩形上。插值到 p=1 时会有 ±1 的取整误差，
 *   不收尾的话窗口会差一两个像素，看着像「没对齐」。
 *
 * 另外：setBounds 在 Windows 上是同步的，一口气调太密反而更卡。
 * 所以按实测耗时自适应 —— 如果一帧要 20ms，就把间隔放宽到 20ms，
 * 而不是硬塞 16ms 造成排队。
 */
/**
 * 掐掉这个窗口正在跑的几何动画。
 *
 * 被 beginDrag 调用：动画每帧都会 setBounds（含 width/height），
 * 拖动开始时若还有残余帧，窗口就会在用户手里「自己变大 / 变矮」。
 */
function cancelAnimation(win: BrowserWindow): void {
  const id = String(win.id)
  const t = animTimers.get(id)
  if (t) {
    clearTimeout(t)
    animTimers.delete(id)
  }
  animTargets.delete(id)
  programmatic.delete(id)
}

/**
 * 这一次 setBounds 是程序自己摆的（贴靠归位 / 内容自适应），不是用户拖的。
 *
 * 为什么要显式标记：Windows 上程序化 setBounds 一样会触发 resized / moved，
 * 而这两个处理器会把几何当成「用户的选择」写进数据库 ——
 * 于是贴靠动画的中间帧、悬停展开的高度全被记成用户尺寸，
 * 下次任何一次归位都按那个尺寸重摆，用户看到的就是「拖一下就自己变大」。
 */
function applyBounds(win: BrowserWindow, rect: Electron.Rectangle): void {
  if (win.isDestroyed()) return
  const id = String(win.id)
  programmatic.add(id)
  try {
    win.setBounds(rect)
  } catch {
    /* 窗口没了就算了 */
  }
  setTimeout(() => programmatic.delete(id), 160)
}

/** 正在被程序摆（或正在跑几何动画）——这期间的 resized / moved 一律不算用户操作 */
function isProgrammaticWin(win: BrowserWindow): boolean {
  const id = String(win.id)
  return programmatic.has(id) || animTimers.has(id)
}

function animateBounds(
  win: BrowserWindow,
  target: Electron.Rectangle,
  ms = 260,
  direction: 'expand' | 'collapse' = 'expand',
  key = '',
): void {
  const id = String(win.id)
  // 用户正在拖这个窗口：任何几何都不许改（位置和尺寸都归拖动通道管）
  if (key && isDragActive(key)) return
  /**
   * 如果已经有动画在跑、而且目标完全一样，就不要再打断它。
   *
   * 踩过的坑：贴靠面板展开时，悬停监视每 120ms 调一次 applyDock，
   * 每次都请求同一个目标矩形。原来每次都会 clearTimeout 重开动画，
   * 结果动画永远走不完 —— 实测只走了 156px 就停在 y=-130（该到 0 的）。
   * 现在目标相同就直接返回，让它自己跑完。
   */
  const running = animTargets.get(id)
  if (
    running &&
    animTimers.has(id) &&
    running.x === target.x &&
    running.y === target.y &&
    running.width === target.width &&
    running.height === target.height
  ) {
    return
  }
  const old = animTimers.get(id)
  if (old) {
    clearTimeout(old)
    animTimers.delete(id)
  }
  animTargets.set(id, target)
  const from = win.getBounds()
  const same =
    from.x === target.x && from.y === target.y && from.width === target.width && from.height === target.height
  if (same) return

  const t0 = performance.now()
  programmatic.add(id)

  /**
   * 每帧位移上限。
   *
   * 为什么需要：缓动是按**时间**算的，一旦某一帧因为 IPC / 合成晚到，
   * 那一帧的 p 会突然变大，于是「一步跨很远」—— 实测 314px 的位移首帧就跳了 95px，
   * 肉眼看就是卡一下。
   *
   * 这里给每帧加一个位移上限（行程的 1/12），来晚的帧会自动被拆成几帧走完，
   * 曲线形状基本不变，但任何一帧都不会跳。
   */
  const travelPx = Math.max(
    Math.abs(target.x - from.x),
    Math.abs(target.y - from.y),
    Math.abs(target.width - from.width),
    Math.abs(target.height - from.height),
  )
  /*
   * 每帧位移上限 = 行程的 1/6。
   *
   * 之前设成 1/12，结果 314px 的位移要 12 帧才走完 ——
   * 时间到了 p=1 却还没走完，动画被硬拉长到 ~500ms，
   * 表现为「卡着走一半停住」（实测停在 y=-157，该到 0）。
   * 1/6 既能把来晚的帧拆开、避免一步跳太远，又不会拖长总时长。
   */
  const maxStep = Math.max(8, travelPx / 6)
  let lastRect = { x: from.x, y: from.y, width: from.width, height: from.height }

  /**
   * 缓动曲线：按方向选。
   *
   * 踩过的坑：一开始用 easeOutQuint，算下来**第一帧就跳了 46% 的行程**
   * （实测 314px 的位移，首帧直接 -314 → -170），肉眼就是「啪」地弹一下，
   * 再顺的曲线也救不回来。窗口几何是整数像素，首帧跳太多必然显得不丝滑。
   *
   * 所以：
   *  · 展开用 easeOutCubic —— 首帧约 17%（60Hz / 260ms 下约 55px），
   *    有「立刻响应」的感觉，又不会跳一大截
   *  · 收起用 easeInOutCubic —— 起步速度接近 0，不会被「弹」出去，收得干净
   */
  const ease = (p: number): number => {
    if (direction === 'expand') {
      return 1 - Math.pow(1 - p, 3)
    }
    return p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2
  }

  const step = (): void => {
    // 跑到一半用户开始拖了：立刻收尾，剩下的帧一条 setBounds 都不许发
    if (key && isDragActive(key)) {
      animTimers.delete(id)
      animTargets.delete(id)
      programmatic.delete(id)
      return
    }
    if (win.isDestroyed()) {
      animTimers.delete(id)
      animTargets.delete(id)
      programmatic.delete(id)
      return
    }
    const now = performance.now()
    const p = Math.min(1, (now - t0) / ms)
    const last = p >= 1
    const frameStart = performance.now()

    try {
      if (last) {
        // 收尾：精确落到目标，避免取整误差留下 1~2px 没对齐
        win.setBounds(target)
      } else {
        const e = ease(p)
        let nx = Math.round(from.x + (target.x - from.x) * e)
        let ny = Math.round(from.y + (target.y - from.y) * e)
        let nw = Math.round(from.width + (target.width - from.width) * e)
        let nh = Math.round(from.height + (target.height - from.height) * e)
        // 单帧位移钳制：任何一帧都不许跳超过 maxStep
        nx = Math.max(lastRect.x - maxStep, Math.min(lastRect.x + maxStep, nx))
        ny = Math.max(lastRect.y - maxStep, Math.min(lastRect.y + maxStep, ny))
        nw = Math.max(lastRect.width - maxStep, Math.min(lastRect.width + maxStep, nw))
        nh = Math.max(lastRect.height - maxStep, Math.min(lastRect.height + maxStep, nh))
        lastRect = { x: nx, y: ny, width: nw, height: nh }
        win.setBounds({ x: nx, y: ny, width: nw, height: nh })
      }
    } catch {
      /* 窗口没了就算了 */
    }

    if (last) {
      animTimers.delete(id)
      animTargets.delete(id)
      // 动画结束后再留一小段保护，避免最后一次 setBounds 触发 moved 被当成拖动
      setTimeout(() => programmatic.delete(id), 120)
      return
    }

    /*
     * 自适应间隔：这一帧 setBounds 花了多久，下一帧就至少等这么久，
     * 否则会排队积压（积压的表现就是一卡一卡地跳好几位）。
     * 上限 16ms（60Hz 一帧），下限 4ms。
     */
    const cost = performance.now() - frameStart
    const delay = Math.max(4, Math.min(16, 16 - cost))
    const timer = setTimeout(step, delay)
    animTimers.set(id, timer)
  }

  step()
}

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
  // 拖动中一律不自动改几何：否则贴边面板一拖就被「悬停展开」顶回存储高度
  if (isDragActive(key)) return
  const area = screen.getPrimaryDisplay().workArea
  const st = dockStateOf(stateCtx.db, key)
  const edge = st.edge
  const autoHide = st.autoHide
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
    applyBounds(w, { x: pos.x, y: pos.y, width, height: full })
    notifyDockState(key)
    return
  }

  /**
   * 「钉住」时永不自动收起（用户预期：钉住了就一直看得见）。
   * 注意这里用的是 miniPinOpen，不是 miniOnTop：
   * 置顶只影响层级，默认就是开的，不能拿来当「钉住」用。
   */
  const pinned = st.pinned
  // 展开判定已经收敛到 dockStateOf，界面不再自己猜（见那里的注释）
  const expanded = st.expanded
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
  // 目标比当前大 = 展开（用 easeOutQuint），否则 = 收起（用 easeInOutQuint）
  const cur = w.getBounds()
  const dir: 'expand' | 'collapse' = full * width >= cur.height * cur.width ? 'expand' : 'collapse'
  animateBounds(w, { x: Math.round(x), y: Math.round(y), width, height: full }, 260, dir, key)
  if (!w.isVisible()) w.showInactive()
  // 摆放后确认一次置顶状态：实测出现过「设置是置顶、窗口实际没置顶」，会被主界面盖住
  w.setAlwaysOnTop(isPinnedTop(stateCtx.db, key), 'floating')


  // 钉住时不盯鼠标（不会收起）；自动收起时才需要
  if (autoHide && !pinned) startHoverWatch(key)
  else stopHoverWatch(key)
  notifyDockState(key)
}

/** 把当前的贴靠状态推给界面（界面据此决定画不画那条细边、画在哪一侧） */
function notifyDockState(key: string): void {
  const w = getMiniWindow(key)
  if (!w || w.isDestroyed() || !stateCtx) return
  const st = dockStateOf(stateCtx.db, key)
  try {
    w.webContents.send('mini:dockState', {
      edge: st.edge,
      autoHide: st.autoHide,
      expanded: st.expanded,
      pinned: st.pinned,
    })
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
  /**
   * 先拆掉旧监听再建新的。
   *
   * 踩过的坑：监听把「贴在哪条边」在启动时捕获成 edge0，而 startHoverWatch 原来
   * 一看到已有定时器就直接 return —— 于是用户在菜单里把「顶部」换成「底部/左侧/右侧」后，
   * 鼠标判定还在按**旧边**那条细条算，表现为「换了个边以后鼠标移过去再也展不开」。
   * 现在每次都重建：设置一变（setDockEdge / setAutoHide / setPinOpen 都会走 applyDock），
   * 监听就跟着换成最新状态。
   */
  stopHoverWatch(key)
  /**
   * 设置只在启动监听时读一次。
   *
   * 原来每个 tick 都要读 3 次（贴靠边 / 是否自动收起 / 是否钉住），
   * 120ms 一次 = 每秒 24 次 SQLite 查询，而且只要面板贴着边就一直查下去。
   * 这是白白烧 CPU 的典型写法 —— 设置变化本来就有 setDockEdge / setAutoHide /
   * setPinOpen 三个入口，在那里重建监听即可。
   */
  const db = stateCtx?.db
  if (!db) return
  const edge0 = dockEdge(db, key)
  const autoHide0 = isAutoHide(db, key)
  const pinned0 = isPinOpen(db, key)
  if (edge0 === 'none' || !autoHide0 || pinned0) return
  /**
   * 迟滞（hysteresis）+ 停留判定。
   *
   * 用户反馈「小窗会跟着鼠标走」：原来只要光标进出判定区就立刻展开/收起，
   * 鼠标从屏幕边缘扫过时面板就一路抖着开合，看起来像在追鼠标。
   *
   * 现在：
   *  · 展开：光标要在细条上**连续停留 180ms**（路过不算）
   *  · 收起：光标要离开窗口 **24px 以外**并持续 260ms（擦边不收起）
   * 这样面板只在「你真的想去点它」或「你真的走开了」时才动。
   */
  let pending: boolean | null = null
  let dwell = 0
  const DWELL_EXPAND = 180
  const DWELL_COLLAPSE = 260
  const LEAVE_MARGIN = 24

  const timer = setInterval(() => {
    const w = getMiniWindow(key)
    if (!w || w.isDestroyed()) {
      stopHoverWatch(key)
      return
    }
    if (!w.isVisible()) return
    /**
     * 动画进行中不介入。
     *
     * 踩过的坑：展开动画跑了一半，悬停监视这一拍把 expandedState 翻成 false，
     * 于是 applyDock 用「收起」的新几何重新 animateBounds ——
     * 动画从当前位置重新开始，实测表现为「走到 y=-45 就停住」，很难查。
     * 让动画自己跑完，下一拍再判断状态。
     */
    if (isDragActive(key) || animTimers.has(String(w.id))) return
    const edge = edge0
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
      // 展开后要真的走开一段距离才算「离开」，否则贴着边缘微小移动就收起
      inside =
        cur.x >= b.x - LEAVE_MARGIN &&
        cur.x <= b.x + b.width + LEAVE_MARGIN &&
        cur.y >= b.y - LEAVE_MARGIN &&
        cur.y <= b.y + b.height + LEAVE_MARGIN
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
    if (inside === expanded) {
      // 已经处在想要的状态，清掉待定计时
      pending = null
      dwell = 0
      return
    }
    if (pending === inside) {
      dwell += 120
    } else {
      pending = inside
      dwell = 0
    }
    const need = inside ? DWELL_EXPAND : DWELL_COLLAPSE
    if (dwell >= need) {
      pending = null
      dwell = 0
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
  // 没有贴靠就没有「鼠标离开收起」这回事，直接忽略，避免留下矛盾状态
  if (on && dockEdge(db, key) === 'none') return
  setSetting(db, 'miniAutoHide:' + key, on ? '1' : '0')
  if (on) {
    // 收纳和钉住互斥：开收纳就解除钉住（否则永远不会收起，用户会以为坏了）
    setSetting(db, 'miniPinOpen:' + key, '0')
  }
  expandedState.set(key, !on)
  applyDock(key)
  // 让界面上的「钉住」按钮同步成未钉住
  const w = getMiniWindow(key)
  if (w && !w.isDestroyed()) w.webContents.send('mini:pinChanged', { key, pinned: false })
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

/**
 * 一次给多个文件建小窗（分类标题右键「全部建小窗」用）。
 *
 * 逐个建而不是另写一套：pinFile 已经处理了「记进 pinned 列表 + 开窗 + 显示」，
 * 这里只做循环 + 计数。上限 30 个，避免一口气开几十个窗口把机器拖死。
 */
export function pinFiles(ctx: Ctx, files: string[]): { opened: number; capped: boolean } {
  const MAX = 30
  const list = files.filter((f) => typeof f === 'string' && f.length > 0)
  const use = list.slice(0, MAX)
  for (const f of use) pinFile(ctx, f)
  return { opened: use.length, capped: list.length > MAX }
}

/** 一次关掉多个文件小窗 */
export function unpinFiles(ctx: Ctx, files: string[]): { closed: number } {
  let n = 0
  for (const f of files) {
    if (typeof f !== 'string' || !f) continue
    unpinFile(ctx, f)
    n++
  }
  return { closed: n }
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
/**
 * 把新窗口挪到一个不与已有小窗重叠的位置。
 *
 * 用户反馈「小窗与小窗之间最好不能重叠，重叠内容就看不见看不清了」。
 * 做法：先看目标位置和谁重叠，重叠就按对角线一格一格挪，挪到不重叠或挪到头为止。
 */
function avoidOverlap(
  pos: { x: number; y: number },
  w: number,
  h: number,
  selfKey: string,
): { x: number; y: number } {
  const area = screen.getPrimaryDisplay().workArea
  const others = [...wins.entries()]
    .filter(([k, win]) => k !== selfKey && !win.isDestroyed() && win.isVisible())
    .map(([, win]) => win.getBounds())
  const overlaps = (a: Electron.Rectangle, b: Electron.Rectangle): boolean =>
    a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
  let x = pos.x
  let y = pos.y
  for (let i = 0; i < 24; i++) {
    const rect = { x, y, width: w, height: h }
    if (!others.some((o) => overlaps(rect, o))) return { x, y }
    // 往左下挪一格；挪出屏幕就回到右边重新往下排
    x -= 24
    y += 24
    if (x < area.x + 8) {
      x = area.x + area.width - w - MARGIN
      y += 24
    }
    if (y + h > area.y + area.height - 8) {
      y = area.y + 8
      x -= 24
    }
  }
  return { x, y }
}

/**
 * 用户拖完窗口之后要做的两件事：记住位置、解除贴靠。
 *
 * 为什么单独做一个函数：拖动是渲染进程调 mini:moveTo 驱动的，
 * 而 Windows 上程序化 setPosition **不会**触发 moved 事件，
 * 所以写在 moved 里的解除贴靠永远不会执行（实测确认过）。
 * 这里由拖动通道直接调用，才真的生效。
 */
/**
 * 拖动松手时的「吸附」。
 *
 * 用户要求：「移到最顶部就能顶部自动收起，移动左右或者底部都可以自动收起」。
 * 所以松手时看窗口离哪条边最近（阈值 24px）：
 *   · 够近 → 贴靠那条边 + 开启自动收起（鼠标离开就缩成一条细边）
 *   · 都不近 → 保持浮动，不动
 * 阈值不能太大，否则用户想把窗口放在屏幕中间附近时会被"吸"走。
 */
export function snapEdge(key: string): { edge: DockEdge } {
  if (!stateCtx) return { edge: 'none' }
  const w = getMiniWindow(key)
  if (!w || w.isDestroyed()) return { edge: 'none' }
  const db = stateCtx.db
  const b = w.getBounds()
  const area = screen.getPrimaryDisplay().workArea
  const SNAP = 24

  const dTop = Math.abs(b.y - area.y)
  const dBottom = Math.abs(area.y + area.height - (b.y + b.height))
  const dLeft = Math.abs(b.x - area.x)
  const dRight = Math.abs(area.x + area.width - (b.x + b.width))
  const min = Math.min(dTop, dBottom, dLeft, dRight)

  if (min > SNAP) {
    // 离所有边都远 → 保持浮动。如果原来贴着边，解除贴靠，别让它继续缩。
    if (dockEdge(db, key) !== 'none') {
      setSetting(db, 'miniDock:' + key, 'none')
      setSetting(db, 'miniAutoHide:' + key, '0')
      expandedState.set(key, true)
      stopHoverWatch(key)
      notifyDockState(key)
    }
    return { edge: 'none' }
  }

  const edge: DockEdge =
    min === dTop ? 'top' : min === dBottom ? 'bottom' : min === dLeft ? 'left' : 'right'
  /**
   * 吸附前先把**当前**尺寸记成这个面板的尺寸。
   *
   * 不记的话 applyDock 会拿存储里的旧宽高重新摆一遍 —— 用户把窗口调小过、
   * 或者贴靠展开时用的是「上次的高度」，松手瞬间窗口就"变回"另一个大小，
   * 看起来就是「拖一下它自己缩放了」。吸附只该改位置，不该改尺寸。
   */
  setSetting(db, 'miniWidth:' + key, String(clampW(b.width)))
  setSetting(db, 'miniHeight:' + key, String(clampH(b.height)))
  setSetting(db, 'miniDock:' + key, edge)
  // 吸附即开启自动收起：鼠标离开就缩成一条边
  setSetting(db, 'miniAutoHide:' + key, '1')
  expandedState.set(key, true)
  applyDock(key)
  return { edge }
}

/**
 * 正在被用户拖动的面板集合。
 *
 * 用户反馈「拖动小窗会自动扩大」。原因不是 moveTo 改尺寸，而是：
 *  · 悬停监视在拖动过程中看到光标落在贴边细条上 → 展开 → applyDock 用存储高度
 *    重新 setBounds → 看起来就是「拖一下突然变大」
 *  · fitMiniHeight（按内容自适应）也会在拖动中改高度
 *
 * 所以拖动期间把这些「自动改几何」的入口全部冻结，松手再恢复。
 */
const draggingKeys = new Map<string, number>()
/** 单次拖动最长可信时间：超过就认为 endDrag 丢了，自动作废 */
const DRAG_MAX_MS = 10_000

/**
 * 拖动开始那一刻的窗口尺寸，拖动期间强制沿用它。
 *
 * 尺寸本来只该由 setBounds 改，而拖动通道只调 setPosition —— 但还有几条
 * 「会顺手改尺寸」的路径：贴靠动画 animateBounds、按内容自适应 fitMiniHeight、
 * 悬停展开 applyDock。它们各自都有 isDragActive 闸门，问题是**已经在跑的
 * 动画**不受闸门管：拖动开始的瞬间若还有一帧没跑完，它会继续把 width/height
 * 插值到目标值，用户看到的就是「拖着拖着小窗自己变大」。
 *
 * 所以这里做两件事：拖动开始时掐掉在跑的动画，并把尺寸钉死；
 * 之后每一次移动都核对一遍尺寸，被改了立刻按回去。
 */
const dragSize = new Map<string, { width: number; height: number }>()

/** 拖动期间的最新位置（内存），松手时一次性落库 */
const dragPos = new Map<string, { x: number; y: number }>()

/** 拖动中记录位置：不写库。同步 SQLite 每帧写会把主线程顶住，表现为拖动发涩 / 卡死 */
export function noteDragPos(key: string, x: number, y: number): void {
  dragPos.set(keyOf(key), { x: Math.round(x), y: Math.round(y) })
}

/** 真正在拖？超时的脏标记顺手清掉 */
function isDragActive(key: string): boolean {
  const at = draggingKeys.get(key)
  if (at === undefined) return false
  if (Date.now() - at > DRAG_MAX_MS) {
    draggingKeys.delete(key)
    return false
  }
  return true
}

export function beginDrag(key: string): void {
  draggingKeys.set(key, Date.now())
  // 拖动时绝不能再有悬停展开/收起在抢窗口
  stopHoverWatch(key)
  const w = getMiniWindow(keyOf(key))
  if (w && !w.isDestroyed()) {
    const b = w.getBounds()
    // 钉住尺寸：拖动全程必须是这个宽高
    dragSize.set(key, { width: b.width, height: b.height })
    // 掐掉正在跑的贴靠动画，否则它每帧 setBounds 会把刚拖开的位置和尺寸拽回去
    cancelAnimation(w)
  }
}

/**
 * 拖动移动时核对尺寸：被任何路径改了就按回拖动开始时的大小。
 *
 * 只改尺寸、不动位置 —— 位置由渲染进程按鼠标算好传进来。
 */
export function enforceDragSize(key: string): void {
  const lock = dragSize.get(key)
  if (!lock) return
  const w = getMiniWindow(keyOf(key))
  if (!w || w.isDestroyed()) return
  const b = w.getBounds()
  if (b.width === lock.width && b.height === lock.height) return
  w.setBounds({ x: b.x, y: b.y, width: lock.width, height: lock.height })
}

export function endDrag(key: string): void {
  draggingKeys.delete(key)
  dragSize.delete(key)
  const moved = dragPos.get(keyOf(key))
  dragPos.delete(keyOf(key))
  if (!stateCtx) return
  const db = stateCtx.db
  // 拖动期间没写库，松手在这里补一次：位置 + 拖走即解除贴靠
  if (moved) userMoved(db, key, moved.x, moved.y)
  // 松手后按当前状态重建悬停监视（只有贴边 + 自动收起 + 未钉住 才需要）
  if (dockEdge(db, key) !== 'none' && isAutoHide(db, key) && !isPinOpen(db, key)) {
    startHoverWatch(key)
  }
}

export function isDragging(key: string): boolean {
  return isDragActive(key)
}

export function userMoved(db: Db, key: string, x: number, y: number): void {
  setSetting(db, 'miniPos:' + key, JSON.stringify({ x: Math.round(x), y: Math.round(y) }))
  if (dockEdge(db, key) === 'none') return
  // 拖走就是浮动：解除贴靠 + 关掉自动收起，别让它在用户挪开后又自己缩回去
  setSetting(db, 'miniDock:' + key, 'none')
  setSetting(db, 'miniAutoHide:' + key, '0')
  expandedState.set(key, true)
  stopHoverWatch(key)
  notifyDockState(key)
}

/**
 * 打开「分类汇总小窗」。
 *
 * 用户要求：把某一类的全部条目**汇总到一个**小窗里（图标网格），
 * 而不是一个文件开一个窗口。
 *
 * key 用 cat:<category>，同一个分类只会有一个窗口（再点就提到前面）。
 * 条目清单不通过 URL 传（太长），渲染进程按 category 自己从候选里筛，
 * 所以这里只把 category 和 label 带过去。
 */
export function openCategoryPanel(
  ctx: Ctx,
  category: string,
  label: string,
): BrowserWindow {
  stateCtx = ctx
  const key = 'cat:' + category
  const existing = wins.get(key)
  if (existing && !existing.isDestroyed()) {
    if (!existing.isVisible()) existing.showInactive()
    existing.moveTop()
    return existing
  }
  // 汇总窗默认宽一点、高一点：要放图标网格
  /**
   * 图标网格要够高，否则一行就被压扁（实测出现过 120px 高的汇总窗）。
   * 读取历史尺寸时给一个下限 260：即使以前存过很小的值，也不会再压扁。
   */
  const storedW = Number(getSetting(ctx.db, 'miniWidth:' + key) ?? 0)
  const storedH = Number(getSetting(ctx.db, 'miniHeight:' + key) ?? 0)
  const width = clampW(storedW > 0 ? storedW : 360)
  const height = clampH(Math.max(260, storedH > 0 ? storedH : 420))
  const basePos = defaultPos(height, wins.size, width)
  const pos = avoidOverlap(basePos, width, height, key)

  const win = new BrowserWindow({
    width,
    height,
    x: pos.x,
    y: pos.y,
    show: false,
    frame: false,
    transparent: true,
    resizable: true,
    minWidth: MIN_W,
    maxWidth: MAX_W,
    minHeight: MIN_H,
    maxHeight: Math.min(MAX_H, Math.max(MIN_H, screen.getPrimaryDisplay().workArea.height - 80)),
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
  win.setAlwaysOnTop(getSetting(ctx.db, 'miniOnTop:' + key) !== '0', 'floating')

  const base = ctx.rendererUrl
  const qs = `?key=${encodeURIComponent(key)}&cat=${encodeURIComponent(category)}&label=${encodeURIComponent(label)}`
  const url = base ? base + 'mini.html' + qs : `file://${require('node:path').join(__dirname, '../renderer/mini.html')}${qs}`
  void win.loadURL(url)

  win.on('resized', () => {
    // 程序自己摆出来的尺寸（贴靠动画 / 内容自适应）不是「用户调过大小」，
    // 记下来会让 userSized 被误置真，之后面板就再也不跟着内容长了。
    if (programmatic.has(String(win.id))) return
    // 拖动期间窗口几何归拖动通道管，别把被动改出来的尺寸记成用户尺寸
    if (win.isDestroyed() || isDragActive(key)) return
    const b = win.getBounds()
    setSetting(ctx.db, 'miniHeight:' + key, String(clampH(b.height)))
    setSetting(ctx.db, 'miniWidth:' + key, String(clampW(b.width)))
    setUserSized(ctx.db, key, true)
  })
  win.on('moved', () => {
    // 拖动中窗口每一步都在动，按「偏离贴边 24px」判定必然成立 ——
    // 会在拖动中途把贴靠清成浮动并停掉悬停监视，松手后下一拍又把窗口拽回边上（瞬移）。
    if (isDragActive(key) || isProgrammaticWin(win)) return
    if (win.isDestroyed()) return
    const b = win.getBounds()
    setSetting(ctx.db, 'miniPos:' + key, JSON.stringify({ x: b.x, y: b.y }))
  })
  win.on('closed', () => {
    wins.delete(key)
  })

  lockWindowZoom(win)
  wins.set(key, win)
  const showIt = (): void => {
    if (!win.isDestroyed() && !win.isVisible()) win.showInactive()
  }
  win.webContents.once('did-finish-load', showIt)
  setTimeout(showIt, 600)
  return win
}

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
  const basePos = saved ? ensureOnScreen(saved.x, saved.y, h, offsetIndex, w) : defaultPos(h, offsetIndex, w)
  // 新窗口不能和已有小窗叠在一起：叠了就互相遮挡、看不清内容
  const pos = avoidOverlap(basePos, w, h, key)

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
    // 程序自己摆出来的尺寸（贴靠动画 / 内容自适应）不是「用户调过大小」，
    // 记下来会让 userSized 被误置真，之后面板就再也不跟着内容长了。
    if (programmatic.has(String(win.id))) return
    // 拖动期间窗口几何归拖动通道管，别把被动改出来的尺寸记成用户尺寸
    if (win.isDestroyed() || isDragActive(key)) return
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
  win.on('moved', () => {
    // 拖动中窗口每一步都在动，按「偏离贴边 24px」判定必然成立 ——
    // 会在拖动中途把贴靠清成浮动并停掉悬停监视，松手后下一拍又把窗口拽回边上（瞬移）。
    if (isDragActive(key) || isProgrammaticWin(win)) return
    saveLater()
    /**
     * 用户把窗口拖走了 → 自动解除贴靠。
     *
     * 判断依据用**实际位置**，不靠「是不是程序改的」这种时序标记：
     * 贴靠状态下窗口应该紧贴某条边，一旦它离那条边超过 24px，
     * 就说明是人拖走了 —— 那就转成浮动，不再自动收起。
     * 用户抱怨的「我移动这么远它怎么还自己收」就是没做这件事。
     */
    if (!stateCtx || win.isDestroyed()) return
    const edge = dockEdge(ctx.db, key)
    if (edge === 'none') return
    const b = win.getBounds()
    const area = screen.getPrimaryDisplay().workArea
    const full = clampH(Number(getSetting(ctx.db, 'miniHeight:' + key) ?? 320))
    const strip = DOCK_STRIP
    const expanded = expandedState.get(key) ?? true
    const shiftV = expanded ? 0 : Math.max(0, full - strip)
    const shiftH = expanded ? 0 : Math.max(0, b.width - strip)
    let expectY = b.y
    let expectX = b.x
    if (edge === 'top') expectY = area.y - shiftV
    else if (edge === 'bottom') expectY = area.y + area.height - full + shiftV
    else if (edge === 'left') expectX = area.x - shiftH
    else if (edge === 'right') expectX = area.x + area.width - b.width + shiftH
    const drifted = Math.abs(b.y - expectY) > 24 || Math.abs(b.x - expectX) > 24
    if (!drifted) return
    setSetting(ctx.db, 'miniDock:' + key, 'none')
    setSetting(ctx.db, 'miniAutoHide:' + key, '0')
    expandedState.set(key, true)
    stopHoverWatch(key)
    notifyDockState(key)
  })
  win.on('closed', () => {
    wins.delete(key)
  })

  lockWindowZoom(win)
  wins.set(key, win)
  /**
   * 页面加载完再补推一次贴靠状态。
   *
   * openPanel 里的 applyDock 发生在 loadURL 之后、页面还没跑起来的时候，
   * 那一次 send 会丢掉 —— 界面只能靠猜（这正是「缩成一条又展不开」的入口）。
   * 这里在页面真正就绪后补一次，保证界面拿到的是主进程的事实。
   */
  win.webContents.once('did-finish-load', () => {
    if (win.isDestroyed()) return
    notifyDockState(key)
  })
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
  // 拖动中不改高度：否则拖一下内容就把它顶大/顶小
  if (isDragActive(key)) return { ok: true, skipped: true }
  // 贴靠状态的高度由 applyDock 统一算，自适应再插手就会在贴边处上下跳
  if (stateCtx && dockEdge(stateCtx.db, key) !== 'none') return { ok: true, skipped: true }
  if (stateCtx && userSized(stateCtx.db, keyOf(key))) return { ok: true, skipped: true }
  const next = clampH(h)
  const b = w.getBounds()
  if (b.height === next) return { ok: true, height: next }
  // 固定顶边：内容变高/变矮时窗口向下伸缩，y 保持不变。
  // 固定顶边：内容变高/变矮时窗口向下伸缩，y 保持不变。
  applyBounds(w, { x: b.x, y: b.y, width: b.width, height: next })
  lastFitHeight.set(keyOf(key), next)
  if (stateCtx) setSetting(stateCtx.db, `miniHeight:${keyOf(key)}`, String(next))
  return { ok: true, height: next }
}

/**
 * 用户拖边缘改大小。
 *
 * 为什么不用系统自带的边缘缩放：
 * 小窗是 frameless + 整窗 no-drag（为了「哪里都能右键」），
 * 结果系统缩放区被渲染进程的指针事件盖住 —— 用户按边缘时走的是「移动」，
 * 表现就是「按边缘拉不动」而且拖动时窗口会莫名其妙变长。
 *
 * 所以缩放自己实现：渲染进程算出目标矩形，这里夹到允许范围内再落地。
 * 限制：宽 240~560，高 120~640，且不能超出工作区。
 */
export function resizePanel(
  db: Db,
  key: string,
  rect: { x: number; y: number; width: number; height: number },
): { ok: boolean; rect?: Electron.Rectangle } {
  const k = keyOf(key)
  const w = getMiniWindow(k)
  if (!w || w.isDestroyed()) return { ok: false }
  const area = screen.getPrimaryDisplay().workArea
  const width = clampW(Math.round(rect.width))
  const height = clampH(Math.round(rect.height))
  // 夹进工作区：不能拖出屏幕，也不能让标题栏跑出去
  const x = Math.round(Math.max(area.x, Math.min(rect.x, area.x + area.width - width)))
  const y = Math.round(Math.max(area.y, Math.min(rect.y, area.y + area.height - 40)))
  const next = { x, y, width, height }
  try {
    w.setBounds(next)
  } catch {
    return { ok: false }
  }
  // 记住尺寸：之后内容变化不再自动改高度（否则用户拉好的大小会被内容顶回去）
  setSetting(db, 'miniWidth:' + k, String(width))
  setSetting(db, 'miniHeight:' + k, String(height))
  setSetting(db, 'miniPos:' + k, JSON.stringify({ x, y }))
  setUserSized(db, k, true)
  lastFitHeight.set(k, height)
  return { ok: true, rect: next }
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
  // 窗口销毁了 interval 还在跑、还去调已销毁窗口的方法 = 主线程上的空转
  for (const k of [...hoverTimers.keys()]) stopHoverWatch(k)
  for (const t of animTimers.values()) clearTimeout(t)
  animTimers.clear()
  animTargets.clear()
  programmatic.clear()
  for (const [, w] of wins) if (!w.isDestroyed()) w.destroy()
  wins.clear()
}

export function isFolderPanelOpen(folder: string): boolean {
  return !!getMiniWindow(folder)
}
