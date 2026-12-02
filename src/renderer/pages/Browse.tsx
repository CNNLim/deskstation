import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ArchiveLocation } from '../api'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { PromptDialog } from '../components/PromptDialog'
import { useDismissMenu } from '../components/useDismissMenu'
import { NewLocationDialog } from '../components/NewLocationDialog'
import { IconFolder, IconInbox, IconPencil, IconPlus, IconTrash, IconUndo } from '../components/icons'
import type { FileRow, SearchHit, ViewMode, IconSize, SidebarLocation } from '../../shared/types'
import { parseLocations, serializeLocations, groupByCategory } from '../../shared/types'
import ExtBadge from '../components/ExtBadge'
import FileIcon from '../components/FileIcon'
import { FileGlyph, FolderGlyph } from '../components/Glyph'
import ShellGlyph, { shellKindOf } from '../components/ShellGlyph'
import { useList, fmtSize, fmtDate, useFileIcons, seedIcons } from '../hooks'

type Props = {
  query: string
  onOpen: (p: string) => void
  onToast: (m: string) => void
  /** 从别处（小窗）跳过来时指定的目录 */
  goto?: { path: string; n: number }
}

/** 一次最多渲染多少项。超过就提示用搜索，避免超大目录把界面拖死 */
const ROW_CAP = 600

const GRID: Record<IconSize, { min: number; glyph: number; lines: number; font: number; showMeta: boolean }> = {
  sm: { min: 94, glyph: 28, lines: 2, font: 10.5, showMeta: false },
  md: { min: 126, glyph: 44, lines: 4, font: 11, showMeta: true },
  lg: { min: 170, glyph: 64, lines: 4, font: 12, showMeta: true },
}

const VIEWS: { id: ViewMode; label: string; hint: string }[] = [
  { id: 'list', label: '列表', hint: '一行一个，显示大小和日期' },
  { id: 'compact', label: '紧凑', hint: '单行小字，一屏放更多' },
  { id: 'icon', label: '图标', hint: '像资源管理器那样按图标排布' },
]

export default function Browse({ query, onOpen, onToast, goto }: Props): JSX.Element {
  const boot = window.api.boot
  const [paths, setPaths] = useState<{ desktop: string; inbox: string } | null>(null)
  const [stack, setStack] = useState<string[]>([])
  const [selected, setSelected] = useState<number>(-1)
  // 初始值直接取同步快照：避免「先按默认 list 画一遍，设置异步到达后再跳成图标视图」
  const [view, setView] = useState<ViewMode>(boot.viewMode ?? 'list')
  const [iconSize, setIconSize] = useState<IconSize>(boot.iconSize ?? 'md')
  /**
   * 文件列表排序。默认「修改时间 新 → 旧」：
   * 用户最常找的是刚刚下载/改过的文件，按时间倒序最顺手。
   * 文件夹始终排在前面（和资源管理器一致），组内再按所选方式排。
   */
  const [fileSort, setFileSort] = useState<'mtime' | 'name' | 'size' | 'type'>(
    (boot as { fileSort?: 'mtime' | 'name' | 'size' | 'type' }).fileSort ?? 'mtime',
  )
  const [fileSortDesc, setFileSortDesc] = useState<boolean>(
    (boot as { fileSortDesc?: boolean }).fileSortDesc ?? true,
  )
  const [collapsed, setCollapsed] = useState(boot.sidebarCollapsed)
  const collapsedRef = useRef(boot.sidebarCollapsed)
  const [locations, setLocations] = useState<SidebarLocation[]>([])
  const [desktopEntries, setDesktopEntries] = useState<FileRow[]>([])
  const [pinned, setPinned] = useState<string[]>([])
  /** 已经建了小窗的文件路径（用来在菜单里显示「建立」还是「关闭」） */
  const [pinnedFiles, setPinnedFiles] = useState<string[]>([])
  const [menu, setMenu] = useState<{ x: number; y: number; item: FileRow | SearchHit } | null>(null)
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({})
  // 收纳箱分栏顺序：用户可以长按拖动标题栏调整，顺序存进设置
  const [groupOrder, setGroupOrder] = useState<string[]>([])
  const [dragCat, setDragCat] = useState<string | null>(null)
  const [dragOverCat, setDragOverCat] = useState<string | null>(null)
  const pressTimer = useRef<number | null>(null)
  const justDraggedRef = useRef(false)
  const [previewOn, setPreviewOn] = useState(false)
  // 收纳位置：名称 + 来源文件夹 + 自己的收纳箱，左栏逐个列出
  const [archives, setArchives] = useState<ArchiveLocation[]>([])
  const [locMenu, setLocMenu] = useState<{ x: number; y: number; loc: ArchiveLocation } | null>(null)
  // 删除收纳箱的二次确认（4 秒内再点才算）
  // 待确认删除的收纳位置（弹真正的确认框，不用「点两次」那种坑人交互）
  const [delConfirm, setDelConfirm] = useState<ArchiveLocation | null>(null)
  // 待重命名的收纳位置（window.prompt 在 Electron 里不支持，必须用应用内对话框）
  const [renameTarget, setRenameTarget] = useState<ArchiveLocation | null>(null)
  const [newLocOpen, setNewLocOpen] = useState(false)
  const [newLocSource, setNewLocSource] = useState('')
  // 整理当前文件夹：二次确认 + 忙碌态
  const [folderArm, setFolderArm] = useState(false)
  const [folderBusy, setFolderBusy] = useState(false)
  const [previewItem, setPreviewItem] = useState<FileRow | SearchHit | null>(null)
  const [preview, setPreview] = useState<{
    kind: string
    url?: string
    text?: string
    truncated?: boolean
    note?: string
    size: number
    ext: string
  } | null>(null)
  const [previewErr, setPreviewErr] = useState('')
  /**
   * 预览是否被「钉住」。
   *
   * 用户反馈：预览是跟着鼠标走的，鼠标一移开就换成别的文件，
   * 想仔细看一份文档时根本停不住。右键钉住之后，预览就锁在当前文件上，
   * 鼠标再怎么移都不会换，直到手动取消。
   */
  const [previewPinned, setPreviewPinned] = useState(false)
  /**
   * 分类标题的右键菜单。
   *
   * 用户要求：「按图中这样的小标题可右键直接一键建立全部软件的小窗，
   * 并且小窗要以图标显示」——所以这里带上该分类的全部条目，
   * 菜单里可以一次给整类建小窗 / 一次关掉整类的小窗。
   */
  const [catMenu, setCatMenu] = useState<{ x: number; y: number; category: string; label: string; items: FileRow[] } | null>(null)

  // 预览：跟随当前高亮/选中的文件
  useEffect(() => {
    if (!previewOn || !previewItem || previewItem.isDir) {
      setPreview(null)
      return
    }
    let alive = true
    setPreviewErr('')
    void window.api.preview(previewItem.path).then((r) => {
      if (!alive) return
      if (r.ok && r.info) setPreview(r.info)
      else {
        setPreview(null)
        setPreviewErr(r.error ?? '无法预览')
      }
    })
    return () => {
      alive = false
    }
  }, [previewOn, previewItem])

  // 文件右键菜单：点别处关闭（统一走 useDismissMenu，菜单内的点击不受影响）
  useDismissMenu(menu, useCallback(() => setMenu(null), []))

  const loadDesktopEntries = useCallback(async (): Promise<void> => {
    try {
      const res = await window.api.listDir(currentDesktopRef.current)
      seedIcons(res.icons)
      setDesktopEntries(res.rows)
    } catch {
      setDesktopEntries([])
    }
  }, [])
  const currentDesktopRef = useRef<string>('')
  // 首次加载中：显示骨架而不是「空文件夹」文案，避免看起来像没东西
  const [loadingFirst, setLoadingFirst] = useState(true)

  useEffect(() => {
    // 并行发起，别串行等：冷启动时索引在扫盘，串行会让首屏空更久
    void window.api.paths().then((p) => {
      setPaths(p)
      setStack([p.desktop])
      currentDesktopRef.current = p.desktop
      void window.api.listDir(p.desktop).then((res) => {
        seedIcons(res.icons)
        setDesktopEntries(res.rows)
        setLoadingFirst(false)
      })
    })
    // 先把骨架显示出来，避免「看起来是空的」
    setLoadingFirst(true)
    // 视图、图标尺寸、侧栏状态已从启动快照取得，这里只补左栏位置列表
    void window.api.settings.get().then((s) => {
      setLocations(parseLocations(s.sidebarLocations))
      setPreviewOn(!!(s as { previewEnabled?: boolean }).previewEnabled)
      void window.api.loc.list().then(setArchives)
      try {
        const raw = (s as { inboxGroupOrder?: string }).inboxGroupOrder
        setGroupOrder(raw ? (JSON.parse(raw) as string[]) : [])
      } catch {
        setGroupOrder([])
      }
    })
  }, [])

  const toggleSidebar = useCallback((): void => {
    const next = !collapsedRef.current
    collapsedRef.current = next
    setCollapsed(next)
    void window.api.settings.set('sidebarCollapsed', next)
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault()
        toggleSidebar()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [toggleSidebar])

  const parent = stack.length > 0 ? stack[stack.length - 1] : null
  const { items, loading, error, refresh } = useList(query.trim() ? null : (parent ?? null), query)

  // 监测到变化：刷新右栏 + 左栏桌面清单
  useEffect(() => {
    const off = window.api.fs.onChange(() => {
      refresh()
      void loadDesktopEntries()
    })
    return off
  }, [refresh, loadDesktopEntries])

  useEffect(() => setSelected(-1), [items.length, query, parent, view])

  // 小窗跳转：直接把这个目录作为当前路径
  useEffect(() => {
    if (!goto?.path) return
    setStack([goto.path])
  }, [goto?.n])

  const changeView = async (v: ViewMode): Promise<void> => {
    setView(v)
    await window.api.settings.set('viewMode', v)
  }
  const changeSize = async (s: IconSize): Promise<void> => {
    setIconSize(s)
    await window.api.settings.set('iconSize', s)
  }

  const saveLocations = async (next: SidebarLocation[]): Promise<void> => {
    setLocations(next)
    await window.api.settings.set('sidebarLocations', serializeLocations(next))
  }

  const addLocation = async (): Promise<void> => {
    const picked = await window.api.pickFolder()
    if (!picked) return
    if (locations.some((l) => l.path.toLowerCase() === picked.toLowerCase())) {
      onToast('这个位置已经在了')
      return
    }
    await saveLocations([...locations, { label: picked, path: picked }])
    onToast('已添加位置')
  }

  const removeLocation = async (path: string): Promise<void> => {
    await saveLocations(locations.filter((l) => l.path !== path))
    // 移除后如果正停在这个位置（或它的子目录），必须把中间视图挪走，
    // 否则会出现「列表里已经没有了，中间还在显示它」的矛盾状态。
    const cur = parent
    if (
      cur &&
      (cur.toLowerCase() === path.toLowerCase() ||
        cur.toLowerCase().startsWith(path.toLowerCase() + '\\'))
    ) {
      setStack(paths ? [paths.desktop] : [])
    }
    // 注意：移除只是从列表里去掉入口，磁盘上的文件一个都不会动
    onToast('已从列表移除（文件仍在原处，没有被删除）')
  }

  const handleClick = async (it: FileRow | SearchHit): Promise<void> => {
    if (it.isDir) {
      setStack((s) => [...s, it.path])
      return
    }
    const r = await window.api.open(it.path)
    if (!r.ok) onToast(r.error ?? '打不开这个文件')
  }

  const loadPinned = useCallback(async (): Promise<void> => {
    try {
      setPinned(await window.api.mini.pinned())
    setPinnedFiles(await window.api.mini.files())
    } catch {
      setPinned([])
    }
  }, [])

  useEffect(() => {
    void loadPinned()
  }, [loadPinned])

  /** 这个文件是不是已经有小窗了 */
  const isFilePinned = (path: string): boolean =>
    pinnedFiles.some((x) => x.toLowerCase() === path.toLowerCase())

  /** 重新读一遍文件小窗列表（建/关之后刷新菜单状态） */
  const refreshPinned = async (): Promise<void> => {
    try {
      setPinnedFiles(await window.api.mini.files())
    } catch {
      /* 读不到就保持原样 */
    }
  }

  const openMenu = (e: React.MouseEvent, it: FileRow | SearchHit): void => {
    e.preventDefault()
    e.stopPropagation()
    setMenu({ x: e.clientX, y: e.clientY, item: it })
  }

  const pinFolder = async (p: string): Promise<void> => {
    setMenu(null)
    const r = await window.api.mini.pin(p)
    if (r.ok) {
      await loadPinned()
      onToast('已建立这个文件夹的小窗')
    } else {
      onToast(r.error ?? '建立失败')
    }
  }

  const unpinFolder = async (p: string): Promise<void> => {
    setMenu(null)
    await window.api.mini.unpin(p)
    await loadPinned()
    onToast('已关闭这个文件夹的小窗')
  }

  const copyPath = async (p: string): Promise<void> => {
    setMenu(null)
    await window.api.copyText(p)
    onToast('路径已复制')
  }

  // 记住排序方式（下次打开还是这个顺序）
  const sortTouched = useRef(false)
  useEffect(() => {
    if (!sortTouched.current) return
    void window.api.settings.set('browseSort', fileSort + (fileSortDesc ? ':desc' : ':asc'))
  }, [fileSort, fileSortDesc])

  /** 这个路径是不是在收纳箱里（收纳箱里的文件才能「还原到原位置」） */
  const inInboxPath = (p: string): boolean => {
    const box = paths?.inbox ?? ''
    if (!box) return false
    return p.toLowerCase().startsWith((box + '\\').toLowerCase())
  }

  const back = (): void => setStack((s) => (s.length > 1 ? s.slice(0, -1) : s))

  /**
   * 先排序再截断。
   * 文件夹优先（资源管理器习惯），同类里按所选字段；
   * 默认按修改时间倒序，保证「最近改过的在最上面」。
   */
  const sorted = useMemo(() => {
    const cmp = (a: FileRow | SearchHit, b: FileRow | SearchHit): number => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
      let r = 0
      if (fileSort === 'name') {
        r = a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true })
      } else if (fileSort === 'size') {
        r = (a.size ?? 0) - (b.size ?? 0)
      } else if (fileSort === 'type') {
        r = (a.ext ?? '').localeCompare(b.ext ?? '') || a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true })
      } else {
        r = (a.mtime ?? 0) - (b.mtime ?? 0)
      }
      return fileSortDesc ? -r : r
    }
    return [...items].sort(cmp)
  }, [items, fileSort, fileSortDesc])

  const shown = sorted.slice(0, ROW_CAP)
  const g = GRID[iconSize]
  const isDesktop = !!paths && parent === paths.desktop
  const isInbox = !!paths && parent === paths.inbox

  /**
   * 被「收纳」掉的桌面系统图标。
   *
   * 此电脑 / 回收站 / 网络 / 控制面板不是文件，是 Explorer 按注册表渲染的命名空间对象，
   * 收纳它们等于把它们从桌面隐藏 —— 所以在收纳箱目录里翻不到，
   * 用户会以为东西丢了。这里把「已隐藏、还没还原」的列出来，给一条恢复入口。
   */
  const [hiddenShell, setHiddenShell] = useState<{ path: string; name: string }[]>([])
  useEffect(() => {
    if (!isInbox) {
      setHiddenShell([])
      return
    }
    void window.api.organize
      .hiddenShell()
      .then((r) => setHiddenShell(r))
      .catch(() => setHiddenShell([]))
  }, [isInbox, parent])

  // 收纳箱按文档类型分组：PDF / Word / Excel / PPT / 图片 / 压缩包 / 其他
  // 三种视图都要分类：以前图标视图被排除在外，一换图标分类就没了
  const rawGroups = isInbox && !query.trim() ? groupByCategory(shown) : []
  // 按用户记住的顺序排列；没记录过的类别排在后面（按默认顺序）
  const groups =
    groupOrder.length === 0
      ? rawGroups
      : [...rawGroups].sort((a, b) => {
          const ia = groupOrder.indexOf(a.category)
          const ib = groupOrder.indexOf(b.category)
          return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib)
        })

  type Display =
    | { kind: 'header'; key: string; category: string; label: string; count: number }
    | { kind: 'row'; item: FileRow | SearchHit; idx: number }

  const displayRows: Display[] =
    groups.length > 0
      ? groups.flatMap((grp) => {
          const head: Display = {
            kind: 'header',
            key: `h:${grp.category}`,
            category: grp.category,
            label: grp.label,
            count: grp.items.length,
          }
          if (collapsedGroups[grp.category]) return [head]
          return [
            head,
            ...grp.items.map((item) => ({
              kind: 'row' as const,
              item,
              idx: shown.indexOf(item),
            })),
          ]
        })
      : shown.map((item, idx) => ({ kind: 'row' as const, item, idx }))

  // 收纳位置变化（新建/删除/重命名/整理后）：侧栏自动刷新，不用手动点
  useEffect(() => {
    const off = window.api.loc.onChanged(() => {
      void window.api.loc.list().then(setArchives)
    })
    return off
  }, [])

  // 收纳位置二级菜单：点别处关闭（统一走 useDismissMenu）
  useDismissMenu(locMenu, useCallback(() => setLocMenu(null), []))
  // 分类右键菜单同样点别处关闭
  useDismissMenu(catMenu, useCallback(() => setCatMenu(null), []))

  const toggleGroup = (c: string): void =>
    setCollapsedGroups((m) => ({ ...m, [c]: !m[c] }))

  /** 把分栏顺序写回设置，重启后保持 */
  const persistOrder = (order: string[]): void => {
    setGroupOrder(order)
    void window.api.settings.set('inboxGroupOrder', JSON.stringify(order))
  }

  /** 长按 320ms 后才进入拖动，避免误触；拖动经过其它栏标题时交换位置 */
  const beginPress = (cat: string) => (e: React.MouseEvent): void => {
    if (e.button !== 0) return
    if (pressTimer.current) window.clearTimeout(pressTimer.current)
    justDraggedRef.current = false
    pressTimer.current = window.setTimeout(() => {
      setDragCat(cat)
      setDragOverCat(cat)
    }, 320)
  }

  const cancelPress = (): void => {
    if (pressTimer.current) {
      window.clearTimeout(pressTimer.current)
      pressTimer.current = null
    }
    if (!dragCat) return
    // 结束拖动：把当前类别移动到目标位置
    if (dragOverCat && dragOverCat !== dragCat) {
      const cats: string[] = groups.map((g) => g.category as string)
      const from = cats.indexOf(dragCat)
      const to = cats.indexOf(dragOverCat)
      if (from >= 0 && to >= 0) {
        const next = [...cats]
        next.splice(from, 1)
        next.splice(to, 0, dragCat)
        persistOrder(next)
      }
    }
    justDraggedRef.current = true
    setDragCat(null)
    setDragOverCat(null)
  }

  // 拖动中的指针移动：找出指针下面是哪一栏的标题
  useEffect(() => {
    if (!dragCat) return
    const onMove = (ev: MouseEvent): void => {
      const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null
      const header = el?.closest('[data-cat]') as HTMLElement | null
      const cat = header?.dataset['cat']
      if (cat) setDragOverCat(cat)
    }
    const onUp = (): void => cancelPress()
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  })

  // 系统真实图标：只对文件取（ExtractAssociatedIcon 对目录取不到），
  // 文件夹用 SVG 文件夹图形，既好看也不用白问一次系统
  const fileTargets = shown
    .filter((i) => !i.isDir)
    .slice(0, view === 'icon' ? 160 : 150)
    .map((i) => i.path)
  const rowIcons = useFileIcons(fileTargets, view === 'icon' ? 'large' : 'normal')

  const renderIcon = (it: FileRow | SearchHit, size: number): JSX.Element => {
    if (it.isDir) return <FolderGlyph size={size} />
    const url = rowIcons[it.path]
    if (url) return <FileIcon url={url} ext={it.ext} isDir={false} size={size} />
    return size >= 28 ? <FileGlyph ext={it.ext} size={size} /> : <ExtBadge ext={it.ext} isDir={false} size={size} />
  }

  const sidebarItem = (label: string, onClick: () => void, active: boolean, indent = 0, hint?: string): JSX.Element => (
    <button
      key={label + hint}
      onClick={onClick}
      title={hint ?? label}
      tabIndex={collapsed ? -1 : 0}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        width: '100%',
        textAlign: 'left',
        padding: indent ? `5px 8px 5px ${8 + indent}px` : '7px 8px',
        borderRadius: 6,
        fontSize: indent ? 12 : 12.5,
        color: active ? 'var(--text)' : 'var(--text-2)',
        background: active ? 'var(--bg-active)' : 'transparent',
        marginBottom: 1,
      }}
    >
      <span
        style={{
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          flex: 1,
          minWidth: 0,
        }}
      >
        {label}
      </span>
    </button>
  )

  return (
    <div style={{ display: 'flex', height: '100%', minHeight: 0 }}>
      {/* 左栏：桌面内容 + 自定义位置 */}
      <aside
        data-tour="sidebar"
        aria-hidden={collapsed}
        style={{
          width: collapsed ? 0 : 230,
          flexShrink: 0,
          borderRightStyle: 'solid',
          borderRightWidth: collapsed ? 0 : 1,
          borderRightColor: collapsed ? 'transparent' : 'var(--stroke)',
          overflow: 'hidden',
          transition: 'width var(--dur-slow) var(--ease), border-color var(--dur-slow) var(--ease)',
          pointerEvents: collapsed ? 'none' : 'auto',
        }}
      >
        <div
          style={{
            width: 230,
            padding: '10px 8px',
            height: '100%',
            overflowY: 'auto',
            opacity: collapsed ? 0 : 1,
            transform: collapsed ? 'translateX(-8px)' : 'none',
            transition: 'opacity var(--dur-base) var(--ease), transform var(--dur-base) var(--ease)',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '4px 8px 6px',
            }}
          >
            <span style={{ fontSize: 11, color: 'var(--text-3)', letterSpacing: 0.4 }}>位置</span>
            <button
              className="btn btn--icon btn--sm"
              onClick={() => void toggleSidebar()}
              title="收起位置栏（Ctrl+B）"
              aria-label="收起位置栏"
            >
              <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden>
                <path d="M10 3.5L5.5 8L10 12.5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </div>

          {/* 桌面只作为一个位置入口；桌面上的文件在右侧列表看，
              不在这里再列一遍——那是同一份内容出现两次 */}
          <button
            onClick={() => paths && setStack([paths.desktop])}
            tabIndex={collapsed ? -1 : 0}
            title={paths?.desktop}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              width: '100%',
              textAlign: 'left',
              padding: '7px 8px',
              borderRadius: 6,
              fontSize: 12.5,
              fontWeight: 500,
              color: isDesktop ? 'var(--text)' : 'var(--text-2)',
              background: isDesktop ? 'var(--bg-active)' : 'transparent',
            }}
          >
            桌面
            <span style={{ fontSize: 10.5, color: 'var(--text-3)', marginLeft: 'auto' }}>
              {desktopEntries.length}
            </span>
          </button>

          <div style={{ height: 1, background: 'var(--stroke)', margin: '6px 8px' }} />

          {/* 收纳位置：每个是一个「名称 + 来源 + 自己的收纳箱」，右键可撤销/重命名/移除 */}
          {archives.map((loc) => (
            <button
                key={loc.id}
                className={'side-item' + (parent === loc.inbox ? ' active' : '')}
                onClick={() => setStack([loc.inbox])}
                onContextMenu={(e) => {
                  e.preventDefault()
                  setLocMenu({ x: e.clientX, y: e.clientY, loc })
                }}
                title={loc.name + '\n来源：' + loc.source + '\n收纳箱：' + loc.inbox}
              >
                <IconInbox size={14} className="icon icon--sm" />
                <span className="side-item__label">{loc.name}</span>
                <span className="side-item__sub">收纳箱</span>
              </button>
          ))}

          <div style={{ height: 1, background: 'var(--stroke)', margin: '6px 8px' }} />

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '2px 8px 6px',
            }}
          >
            <span style={{ fontSize: 11, color: 'var(--text-3)', letterSpacing: 0.4 }}>其他位置</span>
            <button
              onClick={() => void addLocation()}
              title="浏览并选择要显示的位置"
              tabIndex={collapsed ? -1 : 0}
              style={{
                fontSize: 11,
                color: 'var(--accent)',
                padding: '1px 4px',
                borderRadius: 4,
              }}
            >
              + 添加
            </button>
          </div>

          {locations.length === 0 && (
            <div style={{ fontSize: 10.5, color: 'var(--text-3)', padding: '2px 8px 6px', lineHeight: 1.7 }}>
              还没有添加。点「+ 添加」自己选一个文件夹。
            </div>
          )}

          {locations.map((l) => {
            const active = parent === l.path
            return (
              <div key={l.path} style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                <button
                  onClick={() => setStack([l.path])}
                  title={l.path}
                  tabIndex={collapsed ? -1 : 0}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    textAlign: 'left',
                    padding: '6px 8px',
                    borderRadius: 6,
                    fontSize: 12,
                    color: active ? 'var(--text)' : 'var(--text-2)',
                    background: active ? 'var(--bg-active)' : 'transparent',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {l.path.split('\\').filter(Boolean).slice(-1)[0] || l.path}
                </button>
                <button
                  onClick={() => void removeLocation(l.path)}
                  title="从列表移除（不会删文件）"
                  tabIndex={collapsed ? -1 : 0}
                  style={{
                    fontSize: 11,
                    color: 'var(--text-3)',
                    padding: '2px 5px',
                    borderRadius: 4,
                    flexShrink: 0,
                  }}
                >
                  ×
                </button>
              </div>
            )
          })}
        </div>
      </aside>

      {/* 主区 */}
      <section style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            /*
             * 必须允许换行。之前这里没有 flexWrap，而里面每一项都是 flexShrink:0，
             * 路径那段又是 flex:1 —— 横向缩窄时路径被压成 0，
             * 右侧「刷新 / 预览 / 整理此文件夹」就直接溢出、压在路径文字上（用户截图）。
             * 现在窄了会自动折成第二行，各自有自己的位置。
             */
            flexWrap: 'wrap',
            gap: 8,
            rowGap: 8,
            padding: '8px 14px',
            borderBottom: '1px solid var(--stroke)',
            flexShrink: 0,
          }}
        >
          {collapsed && (
            <button
              className="btn btn--icon"
              onClick={() => void toggleSidebar()}
              title="展开位置栏（Ctrl+B）"
              aria-label="展开位置栏"
            >
              <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden>
                <path d="M6 3.5L10.5 8L6 12.5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          )}

          <button
            className="btn btn--icon"
            onClick={back}
            disabled={stack.length <= 1}
            title="返回上级（Backspace）"
            aria-label="返回上级"
          >
            <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden className="icon">
              <path d="M6.6 3.6L2.4 8l4.2 4.4" />
              <path d="M2.6 8h11" />
            </svg>
          </button>
          <div
            className="mono"
            data-tb="path"
            style={{
              fontSize: 11.5,
              color: 'var(--text-2)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              /*
               * 保底 180px。
               * 之前只有 flex:1，横向缩窄时这段会被压成 1~20px（实测 1px），
               * 于是右侧「刷新 / 预览 / 整理此文件夹」直接压上来 —— 用户截图那个重叠。
               * 给一个最小宽度后，压到 180px 就不再退让，剩下的交给换行。
               */
              flex: '1 1 180px',
              minWidth: 180,
            }}
          >
            {query.trim() ? `搜索：${query.trim()}` : parent ?? '—'}
          </div>

          {/* 排序：默认按修改时间，最近改过的在最上面 */}
          <select
            className="field"
            value={fileSort + (fileSortDesc ? ':desc' : ':asc')}
            onChange={(e) => {
              const [k, dir] = e.target.value.split(':')
              sortTouched.current = true
              setFileSort(k as 'mtime' | 'name' | 'size' | 'type')
              setFileSortDesc(dir === 'desc')
            }}
            aria-label="排序方式"
            title="文件排序方式"
            style={{ fontSize: 11.5, padding: '3px 6px', width: 138, flexShrink: 0 }}
          >
            <option value="mtime:desc">修改时间 新 → 旧</option>
            <option value="mtime:asc">修改时间 旧 → 新</option>
            <option value="name:asc">名称 A → Z</option>
            <option value="name:desc">名称 Z → A</option>
            <option value="size:desc">大小 大 → 小</option>
            <option value="size:asc">大小 小 → 大</option>
            <option value="type:asc">类型</option>
          </select>

          <div
            style={{
              display: 'inline-flex',
              padding: 2,
              gap: 1,
              borderRadius: 7,
              background: 'var(--bg-sub)',
              border: '1px solid var(--stroke)',
            }}
          >
            {VIEWS.map((v) => {
              const active = view === v.id
              return (
                <button
                  key={v.id}
                  onClick={() => void changeView(v.id)}
                  title={v.hint}
                  aria-pressed={active}
                  style={{
                    padding: '3px 9px',
                    borderRadius: 5,
                    fontSize: 11.5,
                    whiteSpace: 'nowrap',
                    color: active ? 'var(--text)' : 'var(--text-2)',
                    background: active ? 'var(--bg-card)' : 'transparent',
                    boxShadow: active ? 'var(--shadow-sm)' : 'none',
                    transition: 'background-color var(--dur-fast) var(--ease)',
                  }}
                >
                  {v.label}
                </button>
              )
            })}
          </div>

          {view === 'icon' && (
            <div
              style={{
                display: 'inline-flex',
                gap: 1,
                padding: 2,
                borderRadius: 7,
                background: 'var(--bg-sub)',
                border: '1px solid var(--stroke)',
                flexShrink: 0,
                whiteSpace: 'nowrap',
              }}
            >
              {(['sm', 'md', 'lg'] as IconSize[]).map((s) => {
                const active = iconSize === s
                const label = s === 'sm' ? '小' : s === 'md' ? '中' : '大'
                return (
                  <button
                    key={s}
                    onClick={() => void changeSize(s)}
                    aria-pressed={active}
                    title={`${label}图标`}
                    style={{
                      padding: '3px 8px',
                      borderRadius: 5,
                      whiteSpace: 'nowrap',
                      fontSize: 11.5,
                      color: active ? 'var(--text)' : 'var(--text-2)',
                      background: active ? 'var(--bg-card)' : 'transparent',
                      boxShadow: active ? 'var(--shadow-sm)' : 'none',
                    }}
                  >
                    {label}
                  </button>
                )
              })}
            </div>
          )}

          <button className="btn" onClick={refresh}>
            刷新
          </button>
          <button
            className="btn"
            onClick={async () => {
              const next = !previewOn
              setPreviewOn(next)
              await window.api.settings.set('previewEnabled', next)
              if (!next) {
                setPreview(null)
                setPreviewItem(null)
              }
            }}
            title="在右侧显示文件预览（图片、PDF、文本、音视频）"
            aria-pressed={previewOn}
            style={previewOn ? { borderColor: 'var(--accent)', color: 'var(--accent)' } : undefined}
          >
            预览
          </button>
          {!isInbox && parent && (
            <button
              className="btn"
              disabled={folderBusy}
              title="把这个文件夹里的东西按类别整理进子文件夹；随时可以一键还原"

              onClick={async () => {
                // 桌面本身已经是内置的「桌面」位置（进默认收纳箱）。
                // 在桌面上再建一个「桌面\收纳箱」既多余又会把文件搬进桌面里的新文件夹，所以直接整理。
                if (paths && parent.toLowerCase() === paths.desktop.toLowerCase()) {
                  setFolderBusy(true)
                  try {
                    const r = await window.api.loc.organize('desktop')
                    const nBlocked = (r as { blocked?: number }).blocked ?? 0
                    const why = ((r as { reasons?: { reason: string; hint: string }[] }).reasons ?? [])[0]
                    onToast(
                      r.moved > 0
                        ? `已把 ${r.moved} 个收进收纳箱（可一键撤销）${
                            nBlocked + r.failed > 0
                              ? `，${nBlocked + r.failed} 个没搬${why ? `（${why.reason}）` : ''}`
                              : ''
                          }`
                        : nBlocked + r.failed > 0
                          ? `${nBlocked + r.failed} 个没能搬走${why ? `：${why.reason}，${why.hint}` : ''}`
                          : '没有可收纳的文件',
                    )
                    await refresh()
                  } finally {
                    setFolderBusy(false)
                  }
                  return
                }
                // 其它文件夹：弹对话框自定义名字与收纳箱位置，建好后立刻整理并显示在左栏
                setNewLocSource(parent)
                setNewLocOpen(true)
              }}
            >
              {'整理此文件夹'}
            
            </button>
          )}
          <span style={{ fontSize: 11.5, color: 'var(--text-3)', whiteSpace: 'nowrap' }}>
            {items.length} 项
          </span>
        </div>

        {isInbox && hiddenShell.length > 0 ? (
          <div
            style={{
              margin: '0 8px 6px',
              padding: '7px 10px',
              borderRadius: 10,
              border: '1px solid var(--line)',
              background: 'var(--surface-2)',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              flexWrap: 'wrap',
              fontSize: 12,
            }}
          >
            <span style={{ color: 'var(--text-2)' }}>
              桌面上这些系统图标被收起来了（它们不是文件，不在这个文件夹里）：
            </span>
            {hiddenShell.map((s) => (
              <button
                key={s.path}
                className="btn btn--sm"
                title="恢复显示到桌面"
                onClick={() => {
                  void window.api.organize.showShell(s.path).then((r) => {
                    if (r.ok) {
                      setHiddenShell((prev) => prev.filter((x) => x.path !== s.path))
                      onToast(`${s.name} 已恢复到桌面`)
                    } else {
                      onToast(r.error ?? '恢复失败')
                    }
                  })
                }}
              >
                {s.name} · 恢复
              </button>
            ))}
          </div>
        ) : null}

        {/* 引导第 4 步指这里：必须挂在常驻容器上。挂到每一行的话，
            文件夹为空时（新装第一次打开，桌面可能没东西）就找不到目标，
            高亮框会直接不见。 */}
        <div className="scroll-area" data-tour="files" style={{ flex: 1, padding: view === 'icon' ? 12 : 8 }}>
          {loading && <Skeleton grid={view === 'icon'} />}

          {!loading && error && (
            <Empty title="读取失败" desc={error} action={{ label: '重试', onClick: refresh }} />
          )}

          {/* 还没确定目录时不要渲染「空文件夹」：那会先闪一下空文案再被列表替换 */}
          {!loading && !error && items.length === 0 && (!!parent || !!query.trim()) && (
            <Empty
              title={query.trim() ? '没有匹配的文件' : '这个文件夹是空的'}
              desc={
                query.trim()
                  ? '换个关键词试试。1–2 个字走模糊匹配，3 个字以上走全文索引，都可以搜。'
                  : '这里没有可见的文件。隐藏文件和系统文件按规定不显示。'
              }
            />
          )}

          {!loading && !error && view === 'icon' && items.length > 0 && (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: `repeat(auto-fill, minmax(${g.min}px, 1fr))`,
                gap: 6,
              }}
            >
              {displayRows.map((d) =>
                d.kind === 'header' ? (
                  // 分组标题：占满一整行（grid-column: 1 / -1），下面接着排该类的图标
                  <div
                    key={d.key}
                    data-cat={d.category}
                    title="右键：为这一类的全部条目建立小窗"
                    onContextMenu={(e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      // 取该分类下的全部条目（groups 里已经按类别分好）
                      const grp = groups.find((x) => x.category === d.category)
                      const items = (grp?.items ?? []).filter((x) => !x.isDir) as FileRow[]
                      setCatMenu({ x: e.clientX, y: e.clientY, category: d.category, label: d.label, items })
                    }}
                    style={{
                      gridColumn: '1 / -1',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '6px 2px 2px',
                      fontSize: 11.5,
                      color: 'var(--text-2)',
                      fontWeight: 600,
                      cursor: 'context-menu',
                    }}
                  >
                    {d.label}
                    <span style={{ color: 'var(--text-3)', fontWeight: 400 }}>{d.count}</span>
                    <div style={{ flex: 1, height: 1, background: 'var(--stroke)' }} />
                  </div>
                ) : (
                  <IconCell
                    key={d.item.path}
                    it={d.item}
                    idx={d.idx}
                    g={g}
                    iconUrl={rowIcons[d.item.path]}
                    selected={selected === d.idx}
                    onClick={() => void handleClick(d.item)}
                    onMenu={(e) => openMenu(e, d.item)}
                    onEnter={() => {
                      setSelected(d.idx)
                      if (!previewPinned) setPreviewItem(d.item)
                    }}
                    onLeave={() => setSelected(-1)}
                  />
                ),
              )}

            </div>
          )}

          {!loading && !error && view !== 'icon' && (
            <div>
              {view === 'list' && groups.length === 0 && (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '26px 1fr 92px 104px',
                    gap: 12,
                    padding: '0 12px 6px',
                    fontSize: 10.5,
                    color: 'var(--text-3)',
                  }}
                >
                  <span />
                  <span>名称</span>
                  <span style={{ textAlign: 'right' }}>大小</span>
                  <span style={{ textAlign: 'right' }}>修改日期</span>
                </div>
              )}
              {groups.length > 0 && (
                <div style={{ padding: '0 12px 8px', fontSize: 11, color: 'var(--text-3)' }}>
                  按类型分栏，共 {items.length} 件 · {groups.length} 类 · 长按栏标题可拖动调整顺序
                </div>
              )}
              {displayRows.map((d) => {
                if (d.kind === 'header') {
                  const isCollapsed = !!collapsedGroups[d.category]
                  const isDragging = dragCat === d.category
                  const isOver = dragOverCat === d.category && dragCat !== null && dragCat !== d.category
                  return (
                    <button
                      key={d.key}
                      data-cat={d.category}
                      title={isCollapsed ? '展开（长按可拖动排序，右键为整类建小窗）' : '收起（长按可拖动排序，右键为整类建小窗）'}
                      onContextMenu={(e) => {
                        // 右键：给这一类的全部条目建小窗（列表视图也要有，之前只有图标视图接了）
                        e.preventDefault()
                        e.stopPropagation()
                        const grp = groups.find((x) => x.category === d.category)
                        const items = (grp?.items ?? []).filter((x) => !x.isDir) as FileRow[]
                        setCatMenu({ x: e.clientX, y: e.clientY, category: d.category, label: d.label, items })
                      }}
                      onMouseDown={beginPress(d.category)}
                      onMouseUp={cancelPress}
                      onMouseLeave={() => {
                        // 没进入拖动就松开鼠标时，清掉计时器
                        if (!dragCat && pressTimer.current) {
                          window.clearTimeout(pressTimer.current)
                          pressTimer.current = null
                        }
                      }}
                      onClick={() => {
                        // 刚刚拖动过就不要顺带把这一栏收起/展开
                        if (justDraggedRef.current) {
                          justDraggedRef.current = false
                          return
                        }
                        toggleGroup(d.category)
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        width: '100%',
                        textAlign: 'left',
                        padding: '8px 12px 6px',
                        marginTop: 4,
                        fontSize: 11.5,
                        fontWeight: 600,
                        color: 'var(--text-2)',
                        borderTop: '1px solid var(--stroke)',
                        cursor: isDragging ? 'grabbing' : 'grab',
                        opacity: isDragging ? 0.5 : 1,
                        background: isOver ? 'var(--bg-sub)' : undefined,
                        outline: isOver ? '1px dashed var(--accent)' : undefined,
                        outlineOffset: isOver ? -1 : undefined,
                        transition: 'background var(--dur-fast) var(--ease)',
                        userSelect: 'none',
                      }}
                    >
                      <svg
                        width="11"
                        height="11"
                        viewBox="0 0 16 16"
                        aria-hidden
                        style={{
                          transform: isCollapsed ? 'rotate(-90deg)' : 'rotate(0deg)',
                          transition: 'transform var(--dur-fast) var(--ease)',
                          flexShrink: 0,
                        }}
                      >
                        <path
                          d="M4 6.5L8 10.5L12 6.5"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.7"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                      <span>{d.label}</span>
                      <span style={{ fontWeight: 400, color: 'var(--text-3)' }}>{d.count}</span>
                    </button>
                  )
                }
                const it = d.item
                const i = d.idx
                const compact = view === 'compact'
                return (
                  <div
                    key={it.path}
                    className="list-row"
                    onClick={() => void handleClick(it)}
                    onContextMenu={(e) => openMenu(e, it)}
                    onMouseEnter={() => {
                    setSelected(i)
                    if (!previewPinned) setPreviewItem(it)
                  }}
                    onMouseLeave={() => setSelected(-1)}
                    title={it.path}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: compact ? '22px 1fr 84px 90px' : '26px 1fr 92px 104px',
                      alignItems: 'center',
                      gap: compact ? 8 : 12,
                      padding: compact ? '4px 12px' : '9px 12px',
                      borderRadius: 8,
                      cursor: 'pointer',
                      border: '1px solid transparent',
                      borderColor: selected === i ? 'var(--stroke)' : 'transparent',
                      background: selected === i ? 'var(--bg-card-hover)' : 'transparent',
                    }}
                  >
                    {it.isDir ? (
                      // 系统图标用专属图形；普通文件夹才用文件夹图形
                      shellKindOf(it.path) ? (
                        <ShellGlyph path={it.path} size={compact ? 18 : 26} />
                      ) : (
                        <FolderGlyph size={compact ? 18 : 26} />
                      )
                    ) : (
                      <FileIcon
                        url={rowIcons[it.path]}
                        ext={it.ext}
                        isDir={false}
                        size={compact ? 18 : 26}
                      />
                    )}
                    <div style={{ minWidth: 0 }}>
                      <div
                        style={{
                          fontSize: compact ? 12 : 13,
                          lineHeight: 1.35,
                          overflow: 'hidden',
                          display: '-webkit-box',
                          WebkitLineClamp: compact ? 1 : 2,
                          WebkitBoxOrient: 'vertical',
                          wordBreak: 'break-all',
                        }}
                      >
                        {it.name}
                      </div>
                      {!compact && (
                        <div
                          className="mono"
                          style={{
                            fontSize: 10.5,
                            color: 'var(--text-3)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            marginTop: 2,
                          }}
                        >
                          {it.parent}
                        </div>
                      )}
                    </div>
                    <span style={{ fontSize: 11, color: 'var(--text-3)', textAlign: 'right' }}>
                      {it.isDir ? '文件夹' : fmtSize(it.size)}
                    </span>
                    <span style={{ fontSize: 11, color: 'var(--text-3)', textAlign: 'right' }}>
                      {fmtDate(it.mtime)}
                    </span>
                  </div>
                )
              })}
            </div>
          )}

          {!loading && !error && items.length > ROW_CAP && (
            <div style={{ padding: '12px 14px', fontSize: 11.5, color: 'var(--text-3)' }}>
              只显示前 {ROW_CAP} 项（共 {items.length} 项）。用顶部搜索框缩小范围会更快。
            </div>
          )}
        </div>
      </section>

      {/* 收纳位置右键菜单 */}
      {locMenu && (
        <div
          role="menu"
          className="menu"
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
          style={{ left: Math.min(locMenu.x, window.innerWidth - 260), top: locMenu.y }}
        >
          <div className="menu-head">
            <div className="menu-title">{locMenu.loc.name}</div>
            <div className="menu-sub" title={locMenu.loc.source}>
              来源 · {locMenu.loc.source}
            </div>
            <div className="menu-sub" title={locMenu.loc.inbox}>
              收纳箱 · {locMenu.loc.inbox}
            </div>
          </div>

          <button
            className="menu-item"
            onClick={async () => {
              const loc = locMenu.loc
              setLocMenu(null)
              const r = await window.api.loc.undo(loc.id)
              onToast(
                r.restored > 0
                  ? '已撤销 ' + r.restored + ' 个'
                  : '这个位置没有可撤销的记录',
              )
            }}
          >
            <IconUndo size={15} />
            撤销这个位置的整理
          </button>

          <button
            className="menu-item"
            onClick={() => {
              const loc = locMenu.loc
              setLocMenu(null)
              void window.api.reveal(loc.inbox)
            }}
          >
            <IconFolder size={15} />
            打开收纳箱
          </button>

          <div className="menu-sep" />

          <button
            className="menu-item"
            onClick={async () => {
              const loc = locMenu.loc
              setLocMenu(null)
              setRenameTarget(loc)
            }}
          >
            <IconPencil size={15} />
            重命名
          </button>

          <button
            className="menu-item menu-item--danger"
            onClick={() => {
              const loc = locMenu.loc
              setLocMenu(null)
              setDelConfirm(loc)
            }}
          >
            <IconTrash size={15} />
            删除收纳箱
                        <span className="menu-item__hint">先还原文件，再删空盒</span>
          </button>

          <button
            className="menu-item"
            onClick={async () => {
              const loc = locMenu.loc
              setLocMenu(null)
              const r = await window.api.loc.remove(loc.id)
              if (!r.ok) onToast(r.error ?? '移除失败')
              else setArchives(await window.api.loc.list())
            }}
          >
            <IconFolder size={15} />
            只从列表移除
            <span className="menu-item__hint">不删文件</span>
          </button>
        </div>
      )}

      {/* 重命名收纳位置 */}
      <PromptDialog
        open={!!renameTarget}
        title="重命名收纳位置"
        desc="只改显示名字，文件夹和文件都不动"
        defaultValue={renameTarget?.name ?? ''}
        onCancel={() => setRenameTarget(null)}
        onConfirm={async (next) => {
          const loc = renameTarget
          setRenameTarget(null)
          if (!loc) return
          await window.api.loc.rename(loc.id, next)
          setArchives(await window.api.loc.list())
          onToast('已改名为「' + next + '」')
        }}
      />

      {/* 删除收纳箱确认：说清会做什么，再动手 */}
      <ConfirmDialog
        open={!!delConfirm}
        title={
          delConfirm?.id === 'desktop'
            ? '清空收纳文件夹？'
            : '删除收纳箱「' + (delConfirm?.name ?? '') + '」'
        }
        danger
        confirmText={delConfirm?.id === 'desktop' ? '全部还原' : '还原并删除'}
        lines={
          delConfirm?.id === 'desktop'
            ? [
                '把之前收纳走的文件全部还原回桌面原位置',
                '再清空空的收纳文件夹（只删空目录，里面有东西就保留）',
                '收纳位置本身保留，之后还能继续用',
                '你的文件不会被删除；只要有一个文件还原失败，整个操作会取消',
              ]
            : [
                '先把收纳箱里还没还原的文件全部还原回原位置',
                '再删掉这个收纳箱文件夹（只删空目录，里面有东西就保留）',
                '最后从侧栏列表移除',
                '你的文件不会被删除；只要有一个文件还原失败，整个删除会取消',
              ]
        }
        onCancel={() => setDelConfirm(null)}
        onConfirm={async () => {
          const loc = delConfirm
          setDelConfirm(null)
          if (!loc) return
          const r = await window.api.loc.delete(loc.id)
          if (!r.ok) {
            onToast(r.error ?? '删除失败')
          } else if (r.removedFolder) {
            onToast('已删除收纳箱「' + loc.name + '」，文件都还原了')
          } else if (r.keptFolder) {
            onToast('已从列表移除；文件夹里还有内容，已原样保留')
          } else {
            onToast('已删除')
          }
          setArchives(await window.api.loc.list())
        }}
      />

      {/* 新建收纳位置对话框 */}
      <NewLocationDialog
        open={newLocOpen}
        source={newLocSource}
        onCancel={() => setNewLocOpen(false)}
        onConfirm={async (name, inbox) => {
          setNewLocOpen(false)
          const r = await window.api.loc.add(name, newLocSource, inbox)
          if (!r.ok) {
            onToast(r.error ?? '创建失败')
            return
          }
          const list = await window.api.loc.list()
          setArchives(list)
          const created = list.find((x) => x.id === r.id)
          if (!created) return
          setFolderBusy(true)
          try {
            const res = await window.api.loc.organize(created.id)
            onToast(
              `已把 ${res.moved} 个文件收进「${created.name}」` +
                (res.failed ? `，${res.failed} 个失败` : ''),
            )
            setStack([created.inbox])
            await refresh()
          } finally {
            setFolderBusy(false)
          }
        }}
      />

      {/* 预览面板：悬停或选中文件时在右侧显示内容 */}
      {previewOn && (
        <aside
          style={{
            width: 340,
            flexShrink: 0,
            borderLeft: '1px solid var(--stroke)',
            display: 'flex',
            flexDirection: 'column',
            minWidth: 0,
          }}
          aria-label="文件预览"
        >
          <div
            style={{
              padding: '8px 12px',
              borderBottom: '1px solid var(--stroke)',
              fontSize: 11.5,
              color: 'var(--text-2)',
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              minWidth: 0,
            }}
            title={previewItem?.path ?? ''}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {previewItem ? previewItem.name : '把鼠标移到文件上即可预览'}
            </span>
            {/* 钉住状态要看得见，否则用户不知道预览为什么不跟着动了 */}
            {previewPinned && (
              <button
                className="btn btn--sm"
                onClick={() => {
                  setPreviewPinned(false)
                  onToast('已取消钉住，预览恢复跟随鼠标')
                }}
                title="预览已钉住，点一下取消"
                style={{ marginLeft: 8, padding: '1px 6px', fontSize: 10.5, flexShrink: 0 }}
              >
                已钉住 ✕
              </button>
            )}
          </div>

          <div style={{ flex: 1, overflow: 'auto', padding: 12, minHeight: 0 }}>
            {!previewItem && (
              <div style={{ fontSize: 12, color: 'var(--text-3)', lineHeight: 1.8 }}>
                支持预览：图片 / PDF / 文本与代码 / 视频 / 音频。
                <br />
                Office 文档暂不支持直接预览，可以点「打开」用系统程序查看。
              </div>
            )}

            {previewItem?.isDir && (
              <div style={{ fontSize: 12, color: 'var(--text-3)', lineHeight: 1.8 }}>
                这是一个文件夹，没有文件预览。双击（或点击）可进入查看内容。
              </div>
            )}

            {previewErr && <div style={{ fontSize: 12, color: 'var(--danger)' }}>{previewErr}</div>}

            {preview?.kind === 'image' && (
              <img
                src={preview.url}
                alt={previewItem?.name ?? ''}
                style={{ maxWidth: '100%', borderRadius: 6, display: 'block' }}
              />
            )}

            {preview?.kind === 'pdf' && (
              <div>
                <embed
                  src={preview.url}
                  type="application/pdf"
                  style={{ width: '100%', height: 420, border: '1px solid var(--stroke)', borderRadius: 6 }}
                />
                <div style={{ fontSize: 10.5, color: 'var(--text-3)', marginTop: 6, lineHeight: 1.6 }}>
                  上面是 PDF 首页。若显示空白，说明系统缺少 PDF 预览支持，可以点「打开」用阅读器查看。
                </div>
              </div>
            )}

            {preview?.kind === 'video' && (
              <video src={preview.url} controls style={{ width: '100%', borderRadius: 6 }} />
            )}

            {preview?.kind === 'audio' && <audio src={preview.url} controls style={{ width: '100%' }} />}

            {preview?.kind === 'text' && (
              <pre
                className="mono"
                style={{
                  fontSize: 11,
                  lineHeight: 1.65,
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-all',
                  margin: 0,
                  color: 'var(--text)',
                }}
              >
                {preview.text}
              </pre>
            )}

            {preview?.kind === 'text' && preview.truncated && (
              <div style={{ fontSize: 10.5, color: 'var(--text-3)', marginTop: 8 }}>
                文件较大，只显示前 200 KB。
              </div>
            )}

            {preview?.kind === 'none' && preview.note && (
              <div style={{ fontSize: 12, color: 'var(--text-2)', lineHeight: 1.8 }}>{preview.note}</div>
            )}

            {preview && (
              <div style={{ marginTop: 10, fontSize: 10.5, color: 'var(--text-3)', lineHeight: 1.7 }}>
                {preview.ext || '无扩展名'} · {fmtSize(preview.size)}
              </div>
            )}
          </div>
        </aside>
      )}

      {/* 右键菜单 */}
      {catMenu && (
        <div
          role="menu"
          className="menu"
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            left: Math.min(catMenu.x, window.innerWidth - 260),
            top: Math.min(catMenu.y, window.innerHeight - 150),
            zIndex: 200,
            minWidth: 236,
            padding: 4,
            borderRadius: 9,
            border: '1px solid var(--stroke)',
            background: 'var(--bg-card)',
            boxShadow: 'var(--shadow-md)',
          }}
        >
          <div style={{ padding: '5px 10px 3px', fontSize: 11, color: 'var(--text-3)' }}>
            {catMenu.label} · {catMenu.items.length} 个
          </div>
          <MenuItem
            label={`把这一类的全部 ${catMenu.items.length} 个汇总成一个小窗`}
            onClick={() => {
              const cat = catMenu.category
              const label = catMenu.label
              setCatMenu(null)
              // 用户要求：汇总成**一个**图标网格小窗，不是一文件一窗口
              void window.api.mini.openCategory(cat, label).then((r) => {
                onToast(r?.ok ? `已把「${label}」汇总成一个小窗` : '打开汇总小窗失败')
              })
            }}
          />
          <MenuItem
            label="关闭这一类的全部小窗"
            onClick={() => {
              const items = catMenu.items
              setCatMenu(null)
              void window.api.mini.unpinMany(items.map((x) => x.path)).then((r) => {
                void refreshPinned()
                onToast(`已关闭 ${r.closed} 个小窗`)
              })
            }}
          />
        </div>
      )}

      {menu && (
        <div
          role="menu"
          className="menu"
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            left: Math.min(menu.x, window.innerWidth - 220),
            top: Math.min(menu.y, window.innerHeight - 190),
            zIndex: 200,
            minWidth: 196,
            padding: 4,
            borderRadius: 9,
            border: '1px solid var(--stroke)',
            background: 'var(--bg-card)',
            boxShadow: 'var(--shadow-md)',
          }}
        >
          <MenuItem
            label="打开"
            onClick={() => {
              const it = menu.item
              setMenu(null)
              void handleClick(it)
            }}
          />
          <MenuItem
            label="在资源管理器中显示"
            onClick={() => {
              const it = menu.item
              setMenu(null)
              void window.api.reveal(it.path)
            }}
          />
          <MenuItem label="复制路径" onClick={() => void copyPath(menu.item.path)} />
          {/* 钉住预览：鼠标再移也不会换文件，适合仔细读一份文档 */}
          <MenuItem
            label={previewPinned ? '取消钉住预览' : '钉住预览（不跟随鼠标）'}
            onClick={() => {
              const it = menu.item
              setMenu(null)
              if (previewPinned) {
                setPreviewPinned(false)
                onToast('已取消钉住，预览恢复跟随鼠标')
              } else {
                setPreviewPinned(true)
                setPreviewItem(it)
                onToast('已钉住：预览不会再跟着鼠标换了')
              }
            }}
          />
          {/* 在收纳箱里看到的东西（文件或文件夹）都能就地还原，不用跑去收纳页翻账本 */}
          {inInboxPath(menu.item.path) && (
            <>
              <div style={{ height: 1, background: 'var(--stroke)', margin: '4px 6px' }} />
              <MenuItem
                label={menu.item.isDir ? '把这个文件夹还原到原位置' : '还原到原位置'}
                onClick={() => {
                  const target = menu.item.path
                  const nm = menu.item.name
                  setMenu(null)
                  void (async () => {
                    const r = await window.api.organize.restoreByPath(target)
                    if (r.ok) {
                      onToast(
                        (r as { error?: string }).error ??
                          `已把「${nm}」放回原位置`,
                      )
                    } else {
                      onToast(r.error ?? '还原失败')
                    }
                    // 刷新当前目录（文件会从收纳箱里消失）
                    void window.api.listDir(currentDesktopRef.current || parent || '').then((res) => {
                      seedIcons(res.icons)
                      setDesktopEntries(res.rows)
                    })
                  })()
                }}
              />
            </>
          )}
          {menu.item.isDir && (
            <>
              <div style={{ height: 1, background: 'var(--stroke)', margin: '4px 6px' }} />
              {pinned.some((p) => p.toLowerCase() === menu.item.path.toLowerCase()) ? (
                <MenuItem label="关闭这个文件夹的小窗" onClick={() => void unpinFolder(menu.item.path)} />
              ) : (
                <MenuItem label="为此文件夹建立小窗" onClick={() => void pinFolder(menu.item.path)} />
              )}
            </>
          )}
          {/* 文件也能做成小窗：把软件快捷方式 / 文档放到桌面随时点开 */}
          {!menu.item.isDir && (
            <>
              <div style={{ height: 1, background: 'var(--stroke)', margin: '4px 6px' }} />
              <MenuItem
                label={isFilePinned(menu.item.path) ? '关闭这个小窗' : '为这个文件建立小窗'}
                onClick={() => {
                  const p = menu.item.path
                  setMenu(null)
                  if (isFilePinned(p)) {
                    // 之前只能建、不能删 —— 用户反馈「删除不掉」，这里补上关闭
                    void window.api.mini.unpinFile(p).then(() => {
                      onToast('已关闭这个小窗')
                      void refreshPinned()
                    })
                  } else {
                    void window.api.mini.pinFile(p).then((r) => {
                      void refreshPinned()
                      onToast(r?.ok ? '已建立小窗，可以拖到屏幕边缘贴靠' : (r?.error ?? '建立小窗失败'))
                    })
                  }
                }}
              />
            </>
          )}
          {!menu.item.isDir && pinned.length > 0 && (
            <>
              <div style={{ height: 1, background: 'var(--stroke)', margin: '4px 6px' }} />
              <MenuItem
                label="关闭所属文件夹的小窗"
                onClick={() => {
                  const parentPath = menu.item.parent
                  void unpinFolder(parentPath)
                }}
              />
            </>
          )}
        </div>
      )}
    </div>
  )
}

function MenuItem({ label, onClick }: { label: string; onClick: () => void }): JSX.Element {
  return (
    <button
      role="menuitem"
      onClick={onClick}
      style={{
        display: 'block',
        width: '100%',
        textAlign: 'left',
        padding: '7px 10px',
        borderRadius: 6,
        fontSize: 12.5,
        color: 'var(--text)',
      }}
      onMouseEnter={(e) => {
        e.currentTarget.style.background = 'var(--bg-active)'
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.background = 'transparent'
      }}
    >
      {label}
    </button>
  )
}

function Skeleton({ grid }: { grid: boolean }): JSX.Element {
  if (grid) {
    return (
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(116px, 1fr))', gap: 6 }}>
        {Array.from({ length: 18 }).map((_, i) => (
          <div
            key={i}
            style={{ height: 108, borderRadius: 8, background: 'var(--bg-sub)', opacity: 0.85 - i * 0.03 }}
          />
        ))}
      </div>
    )
  }
  return (
    <div style={{ padding: 8 }}>
      {Array.from({ length: 8 }).map((_, i) => (
        <div
          key={i}
          style={{
            height: 44,
            marginBottom: 6,
            borderRadius: 8,
            background: 'var(--bg-sub)',
            opacity: 0.8 - i * 0.06,
          }}
        />
      ))}
    </div>
  )
}

/**
 * 图标视图的一个格子。
 * 抽成小组件是为了让「分组标题 + 图标网格」能在同一个 grid 里自然排列：
 * 标题用 grid-column: 1 / -1 占满一行，格子各自占一格。
 */
function IconCell({
  it,
  idx,
  g,
  iconUrl,
  selected,
  onClick,
  onMenu,
  onEnter,
  onLeave,
}: {
  it: FileRow | SearchHit
  idx: number
  g: { glyph: number; min: number }
  iconUrl?: string
  selected: boolean
  onClick: () => void
  onMenu: (e: React.MouseEvent) => void
  onEnter: () => void
  onLeave: () => void
}): JSX.Element {
  return (
    <button
      className="icon-cell"
      onClick={onClick}
      onContextMenu={onMenu}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      title={it.path}
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 6,
        padding: '10px 6px 8px',
        borderRadius: 8,
        border: 0,
        cursor: 'pointer',
        background: selected ? 'var(--bg-active)' : 'transparent',
      }}
    >
      <FileIcon url={iconUrl} ext={it.ext} isDir={it.isDir} size={g.glyph} path={it.path} />
      <span
        style={{
          fontSize: 11,
          lineHeight: 1.4,
          maxWidth: '100%',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          display: '-webkit-box',
          WebkitLineClamp: 2,
          WebkitBoxOrient: 'vertical',
          wordBreak: 'break-all',
          textAlign: 'center',
          color: 'var(--text)',
        }}
      >
        {it.name}
      </span>
    </button>
  )
}

export function Empty({
  title,
  desc,
  action,
}: {
  title: string
  desc: string
  action?: { label: string; onClick: () => void }
}): JSX.Element {
  return (
    <div
      style={{
        height: '100%',
        minHeight: 240,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        padding: 24,
        textAlign: 'center',
      }}
    >
      <div style={{ fontSize: 15, fontWeight: 500 }}>{title}</div>
      <div style={{ fontSize: 12.5, color: 'var(--text-2)', maxWidth: 420, lineHeight: 1.65 }}>{desc}</div>
      {action && (
        <button className="btn" style={{ marginTop: 6 }} onClick={action.onClick}>
          {action.label}
        </button>
      )}
    </div>
  )
}
