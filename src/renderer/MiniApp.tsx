import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import MiniMenu, { type MiniMenuItem } from './components/MiniMenu'
import type { FileRow } from '../shared/types'
import { groupByCategory } from '../shared/types'
import FileIcon from './components/FileIcon'
import { FolderGlyph } from './components/Glyph'
import { useDismissMenu } from './components/useDismissMenu'
import TodoPanel from './components/TodoPanel'
import CategoryPanel from './components/CategoryPanel'
import { fmtSize, seedIcons } from './hooks'

type Params = {
  key: string
  folder: string
  file: string
  todo: boolean
  /** 分类汇总小窗：分类 id（如 app / image） */
  cat: string
  /** 分类显示名（如「软件」） */
  catLabel: string
}

function readParams(): Params {
  const q = new URLSearchParams(window.location.search)
  return {
    key: q.get('key') ?? '',
    folder: q.get('folder') ?? '',
    // 文件小窗：把一个软件/文档单独做成小窗放在桌面
    file: q.get('file') ?? '',
    // 待办面板：复用同一套小窗机制（贴顶/自动收起/置顶都能用）
    todo: q.get('todo') === '1',
    // 分类汇总小窗：一个分类一个窗口，里面是图标网格（不是一文件一窗口）
    cat: q.get('cat') ?? '',
    catLabel: q.get('label') ?? '',
  }
}

/**
 * 小窗的缩放手柄：4 条边 + 4 个角。
 *
 * 为什么要自己做：小窗是 frameless + 整窗 no-drag（为了「哪里都能右键」），
 * 系统的边缘缩放区被渲染进程的指针事件盖住了 —— 按边缘时走的是「移动」，
 * 于是「按边缘拉不动」，拖动时还会和系统缩放打架（窗口莫名变长）。
 *
 * 这里放 8 条透明细条：边 5px、角 10px，只占最外圈，不挡内容。
 * 缩放范围由主进程夹住（宽 240~560 / 高 120~640）。
 */
function ResizeHandles({
  onStart,
  onMove,
  onUp,
}: {
  onStart: (dir: string) => (e: React.PointerEvent) => void
  onMove: (e: React.PointerEvent) => void
  onUp: (e: React.PointerEvent) => void
}): JSX.Element {
  const E = 5
  const C = 10
  const base: React.CSSProperties = { position: 'absolute', zIndex: 50, touchAction: 'none' }
  const zones: { dir: string; style: React.CSSProperties }[] = [
    { dir: 'n', style: { ...base, top: 0, left: C, right: C, height: E, cursor: 'ns-resize' } },
    { dir: 's', style: { ...base, bottom: 0, left: C, right: C, height: E, cursor: 'ns-resize' } },
    { dir: 'w', style: { ...base, left: 0, top: C, bottom: C, width: E, cursor: 'ew-resize' } },
    { dir: 'e', style: { ...base, right: 0, top: C, bottom: C, width: E, cursor: 'ew-resize' } },
    { dir: 'nw', style: { ...base, top: 0, left: 0, width: C, height: C, cursor: 'nwse-resize' } },
    { dir: 'ne', style: { ...base, top: 0, right: 0, width: C, height: C, cursor: 'nesw-resize' } },
    { dir: 'sw', style: { ...base, bottom: 0, left: 0, width: C, height: C, cursor: 'nesw-resize' } },
    { dir: 'se', style: { ...base, bottom: 0, right: 0, width: C, height: C, cursor: 'nwse-resize' } },
  ]

  return (
    <>
      {zones.map((z) => (
        <div
          key={z.dir}
          data-resize={z.dir}
          style={z.style}
          onPointerDown={onStart(z.dir)}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          onLostPointerCapture={onUp}
        />
      ))}
    </>
  )
}

export default function Mini(): JSX.Element {
  const { key, folder, file, todo, cat, catLabel } = useMemo(readParams, [])
  const isFolderPanel = !!folder
  const isFilePanel = !!file

  const [recent, setRecent] = useState<FileRow[]>([])
  const [apps, setApps] = useState<FileRow[]>([])
  const [files, setFiles] = useState<FileRow[]>([])
  const [todayMoved, setTodayMoved] = useState(0)
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<FileRow[]>([])
  const [searchOpen, setSearchOpen] = useState(false)
  const [icons, setIcons] = useState<Record<string, string>>({})
  const [active, setActive] = useState(0)
  const [ready, setReady] = useState(false)
  const [err, setErr] = useState('')
  /**
   * 分类汇总小窗的状态。
   * 条目清单不通过 URL 传（太长），这里按 category 自己从候选里筛出来。
   */
  const isCatPanel = !!cat
  const catLabelRef = useRef<string>(catLabel)
  const [catItems, setCatItems] = useState<{ path: string; name: string }[]>([])
  useEffect(() => {
    if (!cat) return
    let alive = true
    void (async () => {
      try {
        // 收纳箱才是整理后文件的所在；桌面候选整理完就空了
        const locs = await window.api.loc.list()
        const inbox = locs.find((x) => x.id === 'desktop')?.inbox ?? ''
        const res = await window.api.listDir(inbox)
        if (!alive) return
        // listDir 返回的是 { rows, icons }
        const files = (res?.rows ?? []).filter((x) => !x.isDir)
        const groups = groupByCategory(files)
        const g = groups.find((x) => x.category === cat)
        setCatItems((g?.items ?? []).map((x) => ({ path: String(x.path), name: String(x.name) })))
        if (g?.label) catLabelRef.current = g.label
      } catch {
        /* 读不到就显示空 */
      }
    })()
    return () => {
      alive = false
    }
  }, [cat])
  // 自己实现拖动用的状态（按住点相对窗口左上角的偏移）
  const dragRef = useRef<{ ox: number; oy: number; sx: number; sy: number; ready: boolean; moved: boolean } | null>(null)
  /**
   * 缩放状态。
   *
   * 为什么自己做缩放：小窗是 frameless + 整窗 no-drag（为了「哪里都能右键」），
   * 系统的边缘缩放区被渲染进程的指针事件盖住了 —— 用户按边缘时走的是「移动」，
   * 于是「按边缘拉不动」，而且拖动时窗口还会莫名变长。
   * 这里按 8 个方向自己算矩形，交给主进程夹范围（宽 240~560 / 高 120~640）。
   */
  const resizeRef = useRef<{
    dir: string
    sx: number
    sy: number
    rect: { x: number; y: number; width: number; height: number }
  } | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)

  /**
   * 菜单锚点：出现在鼠标位置，但不超出窗口边界。
   *
   * 与 .tour-bubble / 主界面菜单同一套规则：先贴着鼠标，再按菜单尺寸往里收。
   * 之前这里把 X 硬夹到 120px，导致菜单永远跑到左上角（用户截图）。
   */
  const atCursor = (e: { clientX: number; clientY: number }): { x: number; y: number } => {
    const MENU_W = 176
    const MENU_H = 220
    const vw = window.innerWidth
    const vh = window.innerHeight
    return {
      x: Math.max(4, Math.min(e.clientX, Math.max(4, vw - MENU_W))),
      y: Math.max(4, Math.min(e.clientY, Math.max(4, vh - MENU_H))),
    }
  }
  // 右键菜单的二级页：贴靠位置放进去，菜单才不会被小窗截断
  const [menuPage, setMenuPage] = useState<'root' | 'dock'>('root')
  // 菜单实测高度与最终位置：先渲染，再按真实高度把菜单夹进窗口
  const menuRef = useRef<HTMLDivElement>(null)
  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null)
  // 底部软件图标自己的右键菜单
  const [appMenu, setAppMenu] = useState<{ x: number; y: number; app: FileRow } | null>(null)
  // 「总在最上方」当前状态（右键菜单里切换）
  const [onTop, setOnTop] = useState(true)
  // 钉住 = 不自动收起（和「总在最上方」分开，默认关）
  const [pinOpen, setPinOpen] = useState(false)
  // 贴顶停靠 + 悬停自动收起
  const [dock, setDock] = useState(false)
  // 贴靠在哪条边（none/top/bottom/left/right）
  const [edge, setEdge] = useState<'none' | 'top' | 'bottom' | 'left' | 'right'>('none')
  const [autoHide, setAutoHide] = useState(false)
  const [expanded, setExpanded] = useState(true)
  /**
   * 展开瞬间给外壳挂 data-expanding="1"，让内容做一次 GPU 滑入。
   *
   * 窗口几何是主进程 setBounds 改的（整数取整 + Windows 合成），
   * 单靠它看起来会有一点抖；内容层再叠一层位移+淡入，观感是「一起滑进来」。
   * 只挂牌 260ms（和主进程动画同一时长），不做常驻。
   */
  const [expanding, setExpanding] = useState(false)
  /** 缩放拖动中：同样要关掉毛玻璃，否则每帧重算模糊 ≈ 卡死 */
  const [resizing, setResizing] = useState(false)
  // 文件小窗要显示的那个文件
  const [fileRow, setFileRow] = useState<FileRow | null>(null)

  const inputRef = useRef<HTMLInputElement>(null)
  const headerRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const appsRef = useRef<HTMLDivElement>(null)
  const footRef = useRef<HTMLDivElement>(null)
  // 待办面板的高度参照：它没有文件列表，得量它自己的内容高度
  const todoShellRef = useRef<HTMLDivElement>(null)

  const load = useCallback(async (): Promise<void> => {
    const d = await window.api.mini.data(key)
    if (d.mode === 'folder') {
      seedIcons(d.icons)
      setFiles(d.files ?? [])
    } else {
      setRecent(d.recent ?? [])
      setApps(d.apps ?? [])
    }
    setTodayMoved(d.todayMoved ?? 0)
    setUserSized(!!d.userSized)
    setReady(true)
  }, [key])

  // 读贴顶 / 自动收起设置
  useEffect(() => {
    /**
     * **展开状态必须听主进程的。**
     *
     * 之前这里是自己推导：`setExpanded(!(edge !== 'none' && autoHide))`，
     * 完全没考虑「钉住」。而主进程的规则是「钉住 = 永远展开」——
     * 于是两边打架：窗口明明完整地留在屏幕里，界面却只画一条 10px 细条，
     * 而且因为钉住时主进程不盯鼠标，这条细条永远展不开（用户报的那个 bug）。
     *
     * 现在 mini.dock() 直接返回主进程算好的 expanded / pinned，照着用就行。
     */
    void window.api.mini.dock(key).then((d) => {
      const e = (d?.edge ?? 'none') as 'none' | 'top' | 'bottom' | 'left' | 'right'
      setEdge(e)
      setDock(e !== 'none')
      setAutoHide(!!d?.autoHide)
      setExpanded(typeof d?.expanded === 'boolean' ? d.expanded : true)
      if (typeof d?.pinned === 'boolean') setPinOpen(d.pinned)
    })
    void window.api.mini.pinOpen(key).then((v) => setPinOpen(!!v))
    // 展开/收起由**主进程**按光标位置判定后推过来。
    // 之前是前端 onMouseEnter/onMouseLeave 来回发 IPC，窗口一变高就触发「离开」，
    // 收起后又「进入」，形成死循环，表现为疯狂刷新 —— 现在彻底交给主进程。
    const off = window.api.mini.onDockState((s) => {
      const e = (s?.edge ?? 'none') as 'none' | 'top' | 'bottom' | 'left' | 'right'
      setEdge(e)
      setDock(e !== 'none')
      setAutoHide(!!s?.autoHide)
      setExpanded(!!s?.expanded)
      if (s?.expanded) {
        setExpanding(true)
        window.setTimeout(() => setExpanding(false), 280)
      }
      if (typeof s?.pinned === 'boolean') setPinOpen(s.pinned)
    })
    // 「钉住 / 收纳」是互斥的：主进程改了哪个都要让界面跟上，否则菜单会同时打两个勾
    const offPin = window.api.mini.onPinChanged((p) => {
      if (p?.key !== undefined && p.key !== key) return
      setPinOpen(!!p?.pinned)
      if (p?.pinned) setAutoHide(false)
    })
    return () => {
      off()
      offPin()
    }
  }, [key])

  // 文件小窗：读出这个文件的名称/图标
  useEffect(() => {
    if (!isFilePanel) return
    void window.api.listDir(file.replace(/\\[^\\]+$/, '')).then((res) => {
      const row = res.rows.find((x) => x.path.toLowerCase() === file.toLowerCase())
      if (row) {
        seedIcons(res.icons)
        setFileRow(row)
      } else {
        // 父目录列不出来（比如文件在根目录）就退回用路径自己拼一个
        const name = file.split('\\').pop() ?? file
        const ext = name.includes('.') ? '.' + name.split('.').pop()!.toLowerCase() : ''
        const parent = file.replace(/\\[^\\]+$/, '')
        setFileRow({ path: file, name, ext, size: 0, mtime: 0, isDir: false, parent, depth: 1 })
      }
    })
  }, [file, isFilePanel])

  // 常用软件扫描比首屏慢：空了就在稍后补两次（只在空的时候补）
  useEffect(() => {
    if (isFolderPanel || isFilePanel || todo) return
    const timers = [1200, 3500].map((ms) =>
      window.setTimeout(() => {
        if (apps.length === 0) void load()
      }, ms),
    )
    return () => timers.forEach((t) => window.clearTimeout(t))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isFolderPanel, isFilePanel, todo, apps.length])

  useEffect(() => {
    // 主题用启动快照立即就位，避免首帧浅色再跳深色
    document.documentElement.dataset['theme'] = window.api.boot.theme
    document.documentElement.dataset['reduce'] = window.api.boot.reduceMotion ? '1' : '0'
    const offTheme = window.api.theme.onChange(({ resolved }) => {
      document.documentElement.dataset['theme'] = resolved
    })
    void load()
    const offFs = window.api.fs.onChange(() => void load())
    const onFocus = (): void => void load()
    window.addEventListener('focus', onFocus)
    return () => {
      offTheme()
      offFs()
      window.removeEventListener('focus', onFocus)
    }
  }, [load])

  // 搜索（仅默认面板、且展开时）
  useEffect(() => {
    const q = query.trim()
    if (!q) {
      setHits([])
      setActive(0)
      return
    }
    let alive = true
    const t = setTimeout(() => {
      void window.api.search(q).then((r) => {
        if (!alive) return
        setHits(r.slice(0, 8))
        setActive(0)
      })
    }, 60)
    return () => {
      alive = false
      clearTimeout(t)
    }
  }, [query])

  useEffect(() => {
    if (searchOpen) inputRef.current?.focus()
  }, [searchOpen])

  const list = isFolderPanel
    ? files
    : query.trim()
      ? hits
      : recent

  // 图标：列表 + 常用软件，两处都请求（否则软件图标会退化成字母徽章）
  useEffect(() => {
    const paths = [
      ...list.filter((f) => !f.isDir).map((f) => f.path),
      ...apps.map((a) => a.path),
    ]
    const uniq = [...new Set(paths)].filter((p) => !icons[p])
    if (uniq.length === 0) return
    let alive = true
    void window.api.icons(uniq, 'normal').then((m) => {
      if (alive && Object.keys(m).length > 0) setIcons((old) => ({ ...old, ...m }))
    })
    return () => {
      alive = false
    }
  }, [list, apps, icons])

  // 高度自适应：只在「用户没手动调过大小」且仅首次加载时贴合一次。
  // 之后再变内容也不改窗口大小（内容超出就在列表里滚动），
  // 否则用户自己拖好的尺寸会被每次刷新强行改回去。
  const fittedRef = useRef(false)
  const [userSized, setUserSized] = useState(false)
  const [fitNonce, setFitNonce] = useState(0)
  useEffect(() => {
    /**
     * 分类汇总窗**不参与**「按内容自适应高度」。
     * 它的内容是一个图标网格，没有 headerRef/listRef 可量，
     * 硬算出来只有几十像素，会把窗口压成一条（实测被压到 120px，图标全看不见）。
     * 汇总窗的高度由用户拖拽决定，初始 360x420。
     */
    // 分类窗自己按网格量高度（在 CategoryPanel 里做），这里不参与
    if (isCatPanel) return
    if (fittedRef.current || userSized) return
    if (!ready && !todo) return
    const t = setTimeout(() => {

  if (todo) {
        // 待办面板：量它自己的内容高度（没有文件列表可量）
        const h = todoShellRef.current?.offsetHeight ?? 0
        if (h > 0) void window.api.mini.fit(key, h + 2)
        fittedRef.current = true
        return
      }
      const header = headerRef.current?.offsetHeight ?? 0
      const foot = footRef.current?.offsetHeight ?? 0
      const appsH = appsRef.current?.offsetHeight ?? 0
      const listContent = listRef.current ? Math.min(listRef.current.scrollHeight, 480) : 0
      void window.api.mini.fit(key, header + foot + appsH + listContent + 4)
      fittedRef.current = true
    }, 60)
    return () => clearTimeout(t)
  }, [ready, userSized, key, fitNonce, todo])

  /**
   * 按菜单**真实高度**把它夹进窗口。
   * 只按项数估算会出错（文件夹菜单 9 项、软件菜单 5 项，估少了菜单就溢出，
   * 最下面那项点不到）。所以先渲染、再量、再挪。
   */
  useLayoutEffect(() => {
    const el = menuRef.current
    if (!el) {
      setMenuPos(null)
      return
    }
    const vh = window.innerHeight
    const vw = window.innerWidth
    const h = el.offsetHeight
    const w = el.offsetWidth
    const anchor = menu ?? { x: 8, y: 8 }
    const left = Math.max(4, Math.min(anchor.x, vw - w - 4))
    const top = Math.max(4, Math.min(anchor.y, Math.max(4, vh - h - 4)))
    setMenuPos({ left, top })
  }, [menu, menuPage, appMenu])

  /**
   * 按下开始拖动。
   *
   * 用指针事件 + setPointerCapture 而不是 mousemove：
   * 小窗只有 300px 宽，鼠标一拖就出了窗口边界，
   * 普通 mousemove 只在窗口内触发，拖动会「跟丢」（实测 down 收到、move 一个都没有）。
   * 指针捕获之后，即使光标在窗口外，移动事件仍然送到这个元素。
   */
  /** 结束拖动（幂等：多个兜底入口都会调它） */
  const endDrag = (snap: boolean): void => {
    const d = dragRef.current
    if (!d) return
    dragRef.current = null
    // 解冻主进程的自动几何逻辑（applyDock / fitMiniHeight / 悬停监视）
    void window.api.mini.dragEnd(key)
    // 真的拖动过才吸附：原地点击不该触发贴边
    if (snap && d.moved) void window.api.mini.snapEdge(key)
  }

  const onShellPointerDown = (e: React.PointerEvent): void => {
    if (e.button !== 0) return
    const el = e.target as HTMLElement
    // 缩放手柄上不拖（那是改大小，不是移动）
    if (el.closest('[data-resize]')) return
    // 只有真正的条目和控件不拖（点选/滚动要用）；
    // 列表与软件区的**空白处**仍然可以拖，这样「哪个位置都能拖」才成立
    if (
      el.closest(
        'button, input, textarea, select, a, [role="menu"], .mini-row, .mini-app, .todo-row, .todo-group, .todo-check, .todo-dot, .todo-del, .todo-iconbtn',
      )
    ) {
      return
    }
    const host = e.currentTarget as HTMLElement
    try {
      host.setPointerCapture(e.pointerId)
    } catch {
      /* 个别环境不支持就算了 */
    }
    // 先冻结主进程的自动几何逻辑，再开始移动
    void window.api.mini.dragStart(key)
    dragRef.current = {
      sx: e.screenX,
      sy: e.screenY,
      // 锚点就绪前用 NaN 占位，pointerMove 看到 ready=false 就不动。
      // 不这样做的话，快速起拖时窗口会先按初值算到 (0,0) 附近再被纠正 —— 看起来像乱跳。
      ox: Number.NaN,
      oy: Number.NaN,
      ready: false,
      moved: false,
    }
    void window.api.mini.pos(key).then((pos) => {
      const d = dragRef.current
      if (!d || !pos) return
      d.ox = d.sx - pos.x
      d.oy = d.sy - pos.y
      d.ready = true
    })
  }

  const onShellPointerMove = (e: React.PointerEvent): void => {
    const d = dragRef.current
    if (!d) return
    /**
     * 最硬的一道保险：鼠标按钮已经松开就立刻结束拖动。
     *
     * Windows 上窗口在拖动中不断移动，pointer capture 有可能丢，
     * pointerup 就送不到渲染进程 —— dragRef 不清空，
     * 结果「松手之后窗口还跟着鼠标跑」。这里用 buttons 判断，
     * 完全不依赖 pointerup 是否到达。
     */
    if (e.buttons === 0) {
      endDrag(true)
      return
    }
    // 锚点没就绪先不动
    if (!d.ready) return
    if (!d.moved && Math.abs(e.screenX - d.sx) < 3 && Math.abs(e.screenY - d.sy) < 3) return
    d.moved = true
    void window.api.mini.moveTo(key, e.screenX - d.ox, e.screenY - d.oy)
  }

  /** 按下缩放手柄：记住方向、起点、当前矩形 */
  const startResize = (dir: string) => (e: React.PointerEvent): void => {
    if (e.button !== 0) return
    e.stopPropagation()
    // 必须抓在**手柄自己**身上：抓到父级 shell 的话，指针事件会被重定向到 shell，
    // 手柄上的 onPointerMove / onPointerUp 根本不会触发 ——
    // 表现为「拉边缘窗口不动」，而且 resizing 卡在 true（毛玻璃被永久关掉）。
    const host = e.currentTarget as HTMLElement
    try {
      host.setPointerCapture(e.pointerId)
    } catch {
      /* 不支持就算了 */
    }
    // 缩放期间关掉毛玻璃（否则每帧重算背景模糊，拖起来就是掉帧）
    setResizing(true)
    void window.api.mini.pos(key).then((r) => {
      if (!r) return
      resizeRef.current = {
        dir,
        sx: e.screenX,
        sy: e.screenY,
        rect: { x: r.x, y: r.y, width: r.width, height: r.height },
      }
    })
  }

  /** 缩放中：按方向改对应边（左边改 x+width，右边只改 width，角两个方向一起） */
  const onResizeMove = (e: React.PointerEvent): void => {
    const s = resizeRef.current
    // 松手事件丢了（捕获被系统抢走）也不能一直拖：按键已经松开就自己收尾
    if (!s) return
    if (e.buttons === 0) {
      onResizeUp(e)
      return
    }
    const dx = e.screenX - s.sx
    const dy = e.screenY - s.sy
    const r = { ...s.rect }
    if (s.dir.includes('e')) r.width = s.rect.width + dx
    if (s.dir.includes('w')) {
      r.width = s.rect.width - dx
      r.x = s.rect.x + dx
    }
    if (s.dir.includes('s')) r.height = s.rect.height + dy
    if (s.dir.includes('n')) {
      r.height = s.rect.height - dy
      r.y = s.rect.y + dy
    }
    void window.api.mini.resizeTo(key, r)
  }

  const onResizeUp = (e: React.PointerEvent): void => {
    resizeRef.current = null
    setResizing(false)
    try {
      ;(e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId)
    } catch {
      /* 没捕获过就算了 */
    }
  }

  const onShellPointerUp = (): void => {
    // 拖动结束：贴边就吸附并开启自动收起（用户要的「移到哪条边就哪条边收起」）
    endDrag(true)
  }

  /**
   * 兜底：捕获丢失 / 窗口失焦时也要结束拖动。
   *
   * 不补这两条，一旦 pointerup 丢了，窗口就会一直跟着鼠标 ——
   * 这正是用户报的「鼠标不点按了移动到别处，小窗还跟着我」。
   */
  useEffect(() => {
    const onGlobalUp = (): void => endDrag(true)
    const onBlur = (): void => endDrag(false)
    window.addEventListener('pointerup', onGlobalUp, true)
    window.addEventListener('pointercancel', onGlobalUp, true)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('pointerup', onGlobalUp, true)
      window.removeEventListener('pointercancel', onGlobalUp, true)
      window.removeEventListener('blur', onBlur)
    }
    // endDrag 是稳定的闭包（只依赖 key），这里不把它放进依赖避免频繁重绑
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  /**
   * 选一个软件快捷方式加到小窗。
   *
   * 用户在「最近动过」小窗里找不到添加入口 —— 这块之前只能从浏览页右键加，
   * 小窗自己的菜单里没有。现在两处菜单都给了入口。
   */
  const pickApp = async (): Promise<void> => {
    const r = await window.api.mini.pickAndPin()
    if (r?.canceled) return
    if (!r?.ok) {
      setErr(r?.error ? `添加失败：${r.error}` : '添加失败')
      return
    }
    setErr(`已添加 ${r.added} 个软件快捷方式`)
    void load()
  }

  const openItem = async (f: FileRow): Promise<void> => {
    setErr('')
    if (f.isDir) {
      await window.api.mini.openInMain(f.path)
      return
    }
    const r = await window.api.open(f.path)
    if (!r.ok) setErr(r.error ?? '打不开这个文件')
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Escape') {
      if (query) {
        setQuery('')
        return
      }
      setSearchOpen(false)
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((i) => Math.min(i + 1, list.length - 1))
      return
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((i) => Math.max(i - 1, 0))
      return
    }
    if (e.key === 'Enter') {
      const pick = list[active]
      if (pick) void openItem(pick)
    }
  }

  /**
   * 窗口级菜单项（**全小窗唯一一份**）。
   *
   * 用户要求：「在软件部分显示软件部分的右键！这些要统一，只是显示的多与少」。
   * 所以这里不再各写一套 JSX，而是把条目算成数组交给 MiniMenu 渲染：
   *   · 所有面板共有的：打开主界面 / 大小适应内容 / 总在最上方 / 钉住 /
   *     贴靠屏幕边缘 / 收纳 / 位置复位 / 收起或关闭
   *   · 文件夹面板多出来的：在资源管理器中打开 / 复制文件夹路径 / 取消钉住
   * 差别只在「多几个少几个」，渲染、定位、关闭、键盘交互都只有一份实现。
   */
  const windowMenuItems: MiniMenuItem[] =
    menuPage === 'dock'
      ? [
          ...(['top', 'bottom', 'left', 'right'] as const).map((e2) => ({
            label:
              (edge === e2 ? '✓ ' : '') +
              ({ top: '顶部', bottom: '底部', left: '左侧', right: '右侧' } as const)[e2],
            onClick: () => {
              setEdge(e2)
              setDock(true)
              // 贴靠即收纳：同时开启自动收起，鼠标离开就缩成一条边
              setAutoHide(true)
              setMenuPage('root')
              void window.api.mini.setDockEdge(key, e2)
              void window.api.mini.setAutoHide(key, true)
            },
          })),
          {
            label: (edge === 'none' ? '✓ ' : '') + '不贴靠',
            onClick: () => {
              setEdge('none')
              setDock(false)
              setAutoHide(false)
              setMenuPage('root')
              void window.api.mini.setDockEdge(key, 'none')
              void window.api.mini.setAutoHide(key, false)
            },
          },
          { label: '', divider: true, onClick: () => {} },
          { label: '‹ 返回', keepOpen: true, onClick: () => setMenuPage('root') },
        ]
      : [
          {
            label: '打开主界面',
            onClick: () => void window.api.mini.openInMain(isFolderPanel ? folder : undefined),
          },
          ...(isFolderPanel
            ? [
                {
                  label: '在资源管理器中打开',
                  onClick: () => void window.api.mini.reveal(folder),
                },
                {
                  label: '复制文件夹路径',
                  onClick: () => {
                    void window.api.copyText(folder)
                    setErr('已复制路径')
                  },
                },
                { label: '取消钉住', onClick: () => void window.api.mini.unpin(folder) },
              ]
            : []),
          {
            label: '大小适应内容',
            onClick: () => {
              void window.api.mini.fitContent(key).then(() => {
                // 清掉「手动调过」标记并立即重新贴合一次
                fittedRef.current = false
                setUserSized(false)
                setFitNonce((n) => n + 1)
              })
            },
          },
          { label: '', divider: true, onClick: () => {} },
          {
            label: (onTop ? '✓ ' : '') + '总在最上方',
            onClick: () => {
              const next = !onTop
              setOnTop(next)
              void window.api.mini.setOnTop(key, next)
            },
          },
          {
            label: (pinOpen ? '✓ ' : '') + '钉住（不自动收起）',
            onClick: () => {
              const next = !pinOpen
              setPinOpen(next)
              void window.api.mini.setPinOpen(key, next)
            },
          },
          {
            label: '贴靠屏幕边缘 ›',
            keepOpen: true,
            onClick: () => setMenuPage('dock'),
          },
          ...(edge !== 'none'
            ? [
                {
                  label: (autoHide ? '✓ ' : '') + '收纳（鼠标离开自动收起）',
                  onClick: () => {
                    const next = !autoHide
                    setAutoHide(next)
                    setExpanded(!next)
                    void window.api.mini.setAutoHide(key, next)
                  },
                },
              ]
            : []),
          {
            label: '添加软件快捷方式…',
            onClick: () => void pickApp(),
          },
          { label: '位置复位', onClick: () => void window.api.mini.resetPos(key) },
          { label: '', divider: true, onClick: () => {} },
          {
            label: isFolderPanel ? '关闭这个小窗' : todo ? '收起待办' : '收起小窗',
            onClick: () =>
              isFolderPanel
                ? void window.api.mini.close(folder)
                : void window.api.mini.hide(key),
          },
        ]

  /** 关闭菜单并回到第一级（MiniMenu 的 onClose 与旧逻辑保持一致） */
  const closeMenu = useCallback(() => {
    setMenu(null)
    setMenuPage('root')
  }, [])

  /** 面板级菜单（三个分支共用同一个实例） */
  const topMenu = <MiniMenu at={menu} items={windowMenuItems} onClose={closeMenu} />

  const folderName = folder.split('\\').filter(Boolean).slice(-1)[0] || folder

  // 顶部右键菜单：不放底栏，调整项都收在这里（统一走 useDismissMenu）
  useDismissMenu(
    menu,
    useCallback(() => {
      setMenu(null)
      setMenuPage('root')
    }, []),
  )

  // 每次打开菜单都重新读一次，保证显示的是真实状态
  useEffect(() => {
    if (!menu) return
    void window.api.mini.onTop(key).then((v) => setOnTop(!!v))
  }, [menu, key])

  /**
   * 菜单项。
   * keepOpen=true 时点完不关菜单 —— 二级页（贴靠位置）要靠它，
   * 否则一点就把菜单关掉，根本进不去第二级。
   */
  const menuItem = (label: string, onClick: () => void, keepOpen = false): JSX.Element => (
    <button
      role="menuitem"
      onClick={(e) => {
        e.stopPropagation()
        if (!keepOpen) {
          setMenu(null)
          setAppMenu(null)
        }
        onClick()
      }}
      style={{
        display: 'block',
        width: '100%',
        textAlign: 'left',
        padding: '6px 10px',
        borderRadius: 6,
        fontSize: 12,
        color: 'var(--text)',
      }}
      onMouseEnter={(e) => {
        e.currentTarget.style.background = 'var(--mini-hover)'
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.background = 'transparent'
      }}
    >
      {label}
    </button>
  )

  /**
   * 贴顶 + 自动收起时的「收起态」：
   * 窗口只有 10px 高，这里画一条贴顶细条，鼠标移上去就展开。
   * 用 onMouseEnter 通知主进程把窗口变高（窗口一变高，下面完整界面就出来了）。
   */
  if (dock && autoHide && !expanded && !pinOpen) {
    /**
     * 收起态：窗口已经被主进程挪到屏幕外，只露出靠边的一条。
     * 这里只负责把那条画出来（位置跟着 edge 走），**不监听鼠标**——
     * 展开与否完全由主进程按光标位置判定，避免来回抖动。
     *
     * 条件里必须带 `!pinOpen`：钉住时主进程不会收起，界面如果还画这条，
     * 就会在**窗口内部**（离屏幕边缘一截的地方）出现一条假的收起条，
     * 而真正的面板内容根本没渲染 —— 用户看到的就是「缩小了、鼠标移过去还展不开」。
     */
    const vertical = edge === 'left' || edge === 'right'
    return (
      <div
        className="mini-dock-strip"
        title="鼠标移到这条上会自动展开"
        style={{
          position: 'fixed',
          ...(vertical
            ? { top: 0, bottom: 0, [edge === 'left' ? 'right' : 'left']: 0, width: 10 }
            : { left: 0, right: 0, [edge === 'top' ? 'bottom' : 'top']: 0, height: 10 }),
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: 'pointer',
          background: 'var(--mini-bg, rgba(28,28,30,0.92))',
          border: '1px solid var(--mini-stroke, rgba(255,255,255,0.14))',
          borderRadius: 8,
        }}
      >
        <span
          style={
            vertical
              ? { width: 3, height: 34, borderRadius: 2, background: 'var(--text-3, #8e8e93)' }
              : { width: 34, height: 3, borderRadius: 2, background: 'var(--text-3, #8e8e93)' }
          }
        />
      </div>
    )
  }

  /**
   * 待办面板：内容和样式都走 TodoPanel，外层沿用 mini 的毛玻璃外壳。
   * 右键菜单复用同一套（贴顶 / 自动收起 / 置顶 / 关闭），保持一致。
   */
  if (todo) {
    return (
      <div
        ref={todoShellRef}
        className="mini-shell"
        data-expanding={expanding ? '1' : '0'}
        data-animating={expanding || resizing ? '1' : '0'}
        /*
          不要写 height:auto —— 那会让外壳只有内容那么高，
          窗口剩下的部分是**透明的**，看起来像「下面一块空白还占着位置」，
          而且那块透明区仍然会挡住鼠标，点不到后面的东西。
          填满 100vh 之后，卡片背景覆盖整个窗口，既没有透明块也不误导。
        */
        style={{ height: '100vh' }}
        onPointerDown={onShellPointerDown}
      onContextMenu={(e) => {
        // 空白处右键 = 窗口级菜单（和标题栏右键同一套）
        const el = e.target as HTMLElement
        if (el.closest('[data-item-menu]')) return
        e.preventDefault()
        e.stopPropagation()
        setMenu(atCursor(e))
      }}
        onPointerMove={onShellPointerMove}
        onPointerUp={onShellPointerUp}
        onPointerCancel={onShellPointerUp}
        onLostPointerCapture={() => endDrag(true)}
      >
        <ResizeHandles onStart={startResize} onMove={onResizeMove} onUp={onResizeUp} />
        <TodoPanel
          panelKey={key}
          onToast={(m) => setErr(m)}
          onMenu={(at) => {
            // null = 面板内部要开自己的菜单，先把窗口级菜单关掉
            setMenu(at)
            if (!at) setMenuPage('root')
          }}
        />
        {topMenu}
      </div>
    )
  }

  /**
   * 文件小窗：把一个软件快捷方式 / 文档单独做成小窗放在桌面。
   * 界面刻意做得很小：一行图标 + 名称，点一下就打开。
   */
  if (isFilePanel) {
    const row = fileRow
    return (
      <div
        className="mini-shell"
        data-expanding={expanding ? '1' : '0'}
        data-animating={expanding || resizing ? '1' : '0'}
        onPointerDown={onShellPointerDown}
      onContextMenu={(e) => {
        // 空白处右键 = 窗口级菜单（和标题栏右键同一套）
        const el = e.target as HTMLElement
        if (el.closest('[data-item-menu]')) return
        e.preventDefault()
        e.stopPropagation()
        setMenu(atCursor(e))
      }}
        onPointerMove={onShellPointerMove}
        onPointerUp={onShellPointerUp}
        onPointerCancel={onShellPointerUp}
        onLostPointerCapture={() => endDrag(true)}
      >
        <ResizeHandles onStart={startResize} onMove={onResizeMove} onUp={onResizeUp} />
        <div
          className="mini-drag"
          ref={headerRef}
          onContextMenu={(e) => {
            e.preventDefault()
            e.stopPropagation()
            setMenu(atCursor(e))
          }}
        >
          <div
            className="mini-grip"
            title="按住这里可拖动小窗"
            onContextMenu={(e) => {
              e.preventDefault()
              e.stopPropagation()
              setMenu(atCursor(e))
            }}
          >
            <svg width="8" height="12" viewBox="0 0 8 12" aria-hidden>
              {[0, 4, 8].map((y) =>
                [1.5, 6].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y + 1.5} r="1.1" fill="currentColor" />),
              )}
            </svg>
          </div>
          <div className="mini-title" title={file}>
            <span className="mini-title-text">{row?.name ?? '文件小窗'}</span>
          </div>
        </div>

        <div style={{ padding: '10px 12px 14px' }}>
          <button
            className="mini-nodrag"
            onClick={() => void window.api.open(file)}
            title={'打开：' + file}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              width: '100%',
              padding: '10px 12px',
              borderRadius: 10,
              border: '1px solid var(--mini-stroke, rgba(255,255,255,0.12))',
              background: 'var(--mini-card, rgba(255,255,255,0.06))',
              color: 'inherit',
              cursor: 'pointer',
              textAlign: 'left',
            }}
          >
            {row ? (
              <FileIcon url={icons[row.path]} ext={row.ext} isDir={row.isDir} size={30} />
            ) : (
              <FolderGlyph size={30} />
            )}
            <span style={{ minWidth: 0, flex: 1 }}>
              <span style={{ display: 'block', fontSize: 12.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {row?.name ?? '读取中…'}
              </span>
              <span style={{ display: 'block', fontSize: 10.5, color: 'var(--text-2)', marginTop: 2 }}>
                点一下打开
              </span>
            </span>
          </button>
        </div>
      </div>
    )
  }

      /**
   * 分类汇总小窗：一个卡片 + 图标网格。
   *
   * 条目从候选里按 category 自己筛（不通过 URL 传长清单）。
   * 右上角的「钉住 / 关闭」复用统一头部按钮。
   */
  /**
   * 面板右键菜单（挂到 body 上，避免被 .mini-shell 的 overflow:hidden 裁掉）。
   *
   * 抽成变量是因为要**两个地方共用**：默认文件面板 和 分类汇总小窗。
   * 之前只写在默认分支的 return 里，结果分类窗右键完全没菜单
   * —— 用户说的「右键的二级菜单都没做」就是这个。
   */



  if (isCatPanel) {
    return (
      <div
        className="mini-shell"
        data-expanding={expanding ? '1' : '0'}
        data-animating={expanding || resizing ? '1' : '0'}
        onPointerDown={onShellPointerDown}
      onContextMenu={(e) => {
        // 空白处右键 = 窗口级菜单（和标题栏右键同一套）
        const el = e.target as HTMLElement
        if (el.closest('[data-item-menu]')) return
        e.preventDefault()
        e.stopPropagation()
        setMenu(atCursor(e))
      }}
        onPointerMove={onShellPointerMove}
        onPointerUp={onShellPointerUp}
        onPointerCancel={onShellPointerUp}
        onLostPointerCapture={() => endDrag(true)}
      >
        <ResizeHandles onStart={startResize} onMove={onResizeMove} onUp={onResizeUp} />

        {/*
          标题行：拖动把手 + 分类名 + 数量 + 右上角「钉住 / 红 ×」。
          注意 CategoryPanel 只渲染网格，不要塞进这一行里 ——
          它带 height:100% 会把标题行撑坏、把按钮挤到左下角（之前就出过这个事故）。
        */}
        <div
          className="mini-head"
          style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, minHeight: 34 }}
        >
          <div className="mini-grip" title="按住这里可拖动">
            <svg width="8" height="12" viewBox="0 0 8 12" aria-hidden>
              {[0, 4, 8].map((y) =>
                [1.5, 6].map((x) => (
                  <circle key={`${x}-${y}`} cx={x} cy={y + 1.5} r="1.1" fill="currentColor" />
                )),
              )}
            </svg>
          </div>
          <svg
            width="13"
            height="13"
            viewBox="0 0 16 16"
            aria-hidden
            style={{ flexShrink: 0, opacity: 0.72 }}
          >
            <path
              d="M2 4.2c0-.7.6-1.3 1.3-1.3h2.5l1.2 1.4h5.7c.7 0 1.3.6 1.3 1.3v6c0 .7-.6 1.3-1.3 1.3H3.3c-.7 0-1.3-.6-1.3-1.3z"
              fill="currentColor"
            />
          </svg>
          <span
            className="mini-title-text"
            style={{
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              flex: 1,
              minWidth: 0,
            }}
          >
            {catLabelRef.current || '这一类的文件'}
          </span>
          <span style={{ fontSize: 11, color: 'var(--text-3)', flexShrink: 0 }}>{catItems.length}</span>

          {/* 右上角：钉住（不自动收起） */}
          <button
            className="mini-nodrag mini-iconbtn"
            aria-label={pinOpen ? '取消钉住' : '钉住（不自动收起）'}
            aria-pressed={pinOpen}
            title={pinOpen ? '已钉住：不会再自动收起（点击取消）' : '钉住：让这个窗口一直留在桌面上'}
            onClick={(e) => {
              e.stopPropagation()
              const next = !pinOpen
              setPinOpen(next)
              void window.api.mini.setPinOpen(key, next)
            }}
            style={{ flexShrink: 0, color: pinOpen ? 'var(--accent)' : undefined }}
          >
            <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden>
              <path
                d="M6.2 1.8h3.6l-.5 3.4 2 1.9v1.3H4.7V7.1l2-1.9z"
                fill={pinOpen ? 'currentColor' : 'none'}
                stroke="currentColor"
                strokeWidth="1.2"
                strokeLinejoin="round"
              />
              <path d="M8 8.6v5.6" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
            </svg>
          </button>

          {/* 右上角：红 × */}
          <button
            className="mini-nodrag mini-iconbtn"
            aria-label="关闭这个小窗"
            title="关闭这个小窗"
            onClick={(e) => {
              e.stopPropagation()
              void window.api.mini.close(key)
            }}
            style={{ flexShrink: 0, color: '#e5484d' }}
          >
            <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden>
              <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        <CategoryPanel items={catItems} miniKey={key} onToast={setErr} />
        {topMenu}
      </div>
    )
  }

  return (
    <div
      className="mini-shell"
        data-expanding={expanding ? '1' : '0'}
        data-animating={expanding || resizing ? '1' : '0'}
      onPointerDown={onShellPointerDown}
      onContextMenu={(e) => {
        // 空白处右键 = 窗口级菜单（和标题栏右键同一套）
        const el = e.target as HTMLElement
        if (el.closest('[data-item-menu]')) return
        e.preventDefault()
        e.stopPropagation()
        setMenu(atCursor(e))
      }}
      onPointerMove={onShellPointerMove}
      onPointerUp={onShellPointerUp}
      onPointerCancel={onShellPointerUp}
        onLostPointerCapture={() => endDrag(true)}
    >
        <ResizeHandles onStart={startResize} onMove={onResizeMove} onUp={onResizeUp} />
      <div
        className="mini-drag"
        ref={headerRef}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          setMenu(atCursor(e))
        }}
      >
        {/* 拖拽把手：只有这里能拖窗口，其余区域正常接收鼠标事件 */}
        <div
          className="mini-grip"
          title="按住这里可拖动小窗"
          onContextMenu={(e) => {
            e.preventDefault()
            e.stopPropagation()
            setMenu(atCursor(e))
          }}
        >
          <svg width="8" height="12" viewBox="0 0 8 12" aria-hidden>
            {[0, 4, 8].map((y) =>
              [1.5, 6].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y + 1.5} r="1.1" fill="currentColor" />),
            )}
          </svg>
        </div>
        {isFolderPanel ? (
          <div className="mini-title" title={folder}>
            <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden style={{ flexShrink: 0 }}>
              <path
                d="M1.5 4.2c0-.6.5-1.1 1.1-1.1h3l1.3 1.5h6.5c.6 0 1.1.5 1.1 1.1v5.6c0 .6-.5 1.1-1.1 1.1H2.6c-.6 0-1.1-.5-1.1-1.1V4.2z"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinejoin="round"
              />
            </svg>
            <span className="mini-title-text">{folderName}</span>
            <span className="mini-title-count">{files.length}</span>
          </div>
        ) : searchOpen ? (
          <div className="mini-search">
            <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden style={{ flexShrink: 0 }}>
              <circle cx="7" cy="7" r="4.6" fill="none" stroke="currentColor" strokeWidth="1.6" />
              <path d="M10.4 10.4L14 14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onKeyDown}
              onBlur={() => {
                // 不搜的时候自动缩回搜索图标（之前只在按 Esc 时才收，失焦就一直挂着）
                // 用 setTimeout 让「点结果行」的 click 先执行完再收，否则会点不动
                window.setTimeout(() => {
                  if (!query.trim()) setSearchOpen(false)
                }, 120)
              }}
              placeholder="搜文件、找软件…"
              spellCheck={false}
              autoComplete="off"
            />
            {query && (
              <button
                className="mini-nodrag mini-iconbtn"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setQuery('')
                  inputRef.current?.focus()
                }}
                title="清空"
                aria-label="清空搜索"
              >
                ✕
              </button>
            )}
          </div>
        ) : (
          <div className="mini-title">
            <span className="mini-title-text">最近动过</span>
          </div>
        )}

        {!isFolderPanel && !searchOpen && (
          <button
            className="mini-nodrag mini-iconbtn"
            onClick={() => setSearchOpen(true)}
            title="搜索（默认收起）"
            aria-label="搜索"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden>
              <circle cx="7" cy="7" r="4.6" fill="none" stroke="currentColor" strokeWidth="1.6" />
              <path d="M10.4 10.4L14 14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        )}

        {/* 右上角：钉住（不自动收起）—— 用户明确要求每个小窗都有 */}
        <button
          className="mini-nodrag mini-iconbtn"
          aria-label={pinOpen ? '取消钉住' : '钉住（不自动收起）'}
          aria-pressed={pinOpen}
          title={pinOpen ? '已钉住：不会再自动收起（点击取消）' : '钉住：让这个窗口一直留在桌面上'}
          onClick={(e) => {
            e.stopPropagation()
            const next = !pinOpen
            setPinOpen(next)
            void window.api.mini.setPinOpen(key, next)
          }}
          style={{ color: pinOpen ? 'var(--accent)' : undefined }}
        >
          <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden>
            <path
              d="M6.2 1.8h3.6l-.5 3.4 2 1.9v1.3H4.7V7.1l2-1.9z"
              fill={pinOpen ? 'currentColor' : 'none'}
              stroke="currentColor"
              strokeWidth="1.2"
              strokeLinejoin="round"
            />
            <path d="M8 8.6v5.6" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          </svg>
        </button>

        {/* 右上角：红 ×（关闭） */}
        <button
          className="mini-nodrag mini-iconbtn"
          onClick={async () => {
            if (isFolderPanel && folder) {
              // 关掉文件夹小窗 = 取消钉住，下次启动不再自动弹出
              await window.api.mini.unpin(folder)
            }
            await window.api.mini.hide(key)
          }}
          title={isFolderPanel ? '关闭这个文件夹小窗' : '收起小窗（Ctrl+Shift+D）'}
          aria-label="关闭这个小窗"
          style={{ color: '#e5484d' }}
        >
          <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden>
            <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
      </div>

      <div
        className="mini-list"
        ref={listRef}
        role="listbox"
        aria-label={isFolderPanel ? folderName : '最近动过'}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          setMenu(atCursor(e))
        }}
      >
        {!isFolderPanel && !query.trim() && list.length > 0 && <div className="mini-sub">最近动过</div>}

        {ready && list.length === 0 && (
          <div style={{ padding: '14px 12px', fontSize: 11.5, color: 'var(--text-3)', lineHeight: 1.7 }}>
            {isFolderPanel
              ? '这个文件夹是空的。'
              : query.trim()
                ? '没有匹配的文件'
                : '桌面还是空的。往桌面扔个文件试试。'}
          </div>
        )}

        {err && <div style={{ padding: '6px 12px 8px', fontSize: 10.5, color: 'var(--danger)' }}>{err}</div>}

        {list.map((f, i) => (
          <button
            key={f.path}
            className="mini-row"
            role="option"
            aria-selected={i === active}
            onMouseEnter={() => setActive(i)}
            onClick={() => void openItem(f)}
            title={`${f.name}\n${f.parent}`}
            style={i === active ? { background: 'var(--mini-hover)' } : undefined}
          >
            {f.isDir ? (
              <FolderGlyph size={16} />
            ) : (
              <FileIcon url={icons[f.path]} ext={f.ext} isDir={false} size={16} />
            )}
            <span className="mini-row-name">{f.name}</span>
            <span style={{ fontSize: 9.5, color: 'var(--text-3)', flexShrink: 0 }}>
              {f.isDir ? '' : fmtSize(f.size)}
            </span>
          </button>
        ))}
      </div>

      {/* 分界线：上面是文件列表，下面是常用软件。有它才不容易点错区 */}
      {!isFolderPanel && !query.trim() && apps.length > 0 && (
        <div
          aria-hidden
          style={{
            height: 1,
            margin: '2px 10px 0',
            background: 'var(--mini-stroke)',
            flexShrink: 0,
          }}
        />
      )}

      {!isFolderPanel && !query.trim() && apps.length > 0 && (
        <div className="mini-apps" ref={appsRef}>
          {apps.slice(0, 6).map((a) => (
            <button
              key={a.path}
              className="mini-app"
              onClick={() => void openItem(a)}
              onContextMenu={(e) => {
                e.preventDefault()
                e.stopPropagation()
                setAppMenu({ x: e.clientX, y: e.clientY, app: a })
              }}
              title={`${a.name}\n右键：在浏览里定位 / 挑选要显示的软件`}
            >
              <FileIcon url={icons[a.path]} ext={a.ext} isDir={false} size={22} />
              <span>{a.name.replace(/\.lnk$/i, '')}</span>
            </button>
          ))}
        </div>
      )}

      {/* 底部软件图标的右键菜单：与其它小窗同一套（MiniMenu），只是项不同 */}
      <MiniMenu
        at={appMenu ? { x: appMenu.x, y: appMenu.y } : null}
        onClose={() => setAppMenu(null)}
        items={
          appMenu
            ? ([
                { label: '打开这个软件', onClick: () => void openItem(appMenu.app) },
                {
                  label: '在资源管理器中显示',
                  onClick: () => void window.api.mini.reveal(appMenu.app.path),
                },
                {
                  label: '复制路径',
                  onClick: () => {
                    void window.api.copyText(appMenu.app.path)
                    setErr('已复制路径')
                  },
                },
                { label: '', onClick: () => {}, divider: true },
                { label: '在浏览中定位它', onClick: () => void window.api.mini.openInMain(appMenu.app.parent ?? '') },
                /*
                 * 这里原来还有一项「去浏览页挑要显示的软件」。
                 * 用户指出它和「添加软件快捷方式…」是重复的 —— 两者目的完全一样
                 * （往小窗加软件），只是入口不同：一个跳主界面挑，一个直接弹框挑。
                 * 现在只保留更直接的那个（弹框），少一步跳转、也少一份困惑。
                 */
                { label: '', divider: true, onClick: () => {} },
                {
                  label: '添加软件快捷方式…',
                  onClick: () => void pickApp(),
                },
                {
                  label: '把「' + appMenu.app.name.replace(/\.lnk$/i, '') + '」移出小窗',
                  onClick: () => {
                    void window.api.mini.unpinFile(appMenu.app.path).then(() => {
                      setErr('已从小窗移除')
                      void load()
                    })
                  },
                },
                { label: '', onClick: () => {}, divider: true },
                { label: '收起小窗', onClick: () => void window.api.mini.hide(key) },
              ] as MiniMenuItem[])
            : []
        }
      />

      {/* 底栏只给默认面板：文件夹小窗不需要「打开主界面」，调整项都在顶部右键菜单里 */}
      {!isFolderPanel && (
        <div className="mini-foot" ref={footRef}>
          <span>{todayMoved > 0 ? `今天收了 ${todayMoved} 件` : '今天还没收东西'}</span>
          <span style={{ flex: 1 }} />
          <button
            onClick={() => void window.api.mini.openInMain()}
            style={{ fontSize: 11, color: 'var(--accent)', flexShrink: 0 }}
            title="打开主界面"
          >
            打开主界面
          </button>
        </div>
      )}

      {topMenu}
    </div>
  )
}
