import type {
  FileRow,
  IndexState,
  MoveRecord,
  OrganizeCandidate,
  SearchHit,
  AppSettings,
} from '../shared/types'

/** 检查更新的结果（与主进程 src/main/updater.ts 的 UpdateCheck 一致） */
export type UpdateCheck =
  | {
      status: 'available'
      current: string
      latest: string
      notes: string
      file: string | null
      url: string | null
      source: string
      checkedAt: number
      dir: string
    }
  | { status: 'latest'; current: string; latest: string; source: string; checkedAt: number; dir: string }
  | { status: 'error'; current: string; source: string; message: string; checkedAt: number; dir: string }

export type Api = {
  /** 启动快照：同步取得，让首帧就用对的主题与视图，避免二次重排 */
  boot: {
    theme: 'light' | 'dark'
    viewMode: 'list' | 'compact' | 'icon'
    iconSize: 'sm' | 'md' | 'lg'
    sidebarCollapsed: boolean
    reduceMotion: boolean
  }
  paths: () => Promise<{ desktop: string; publicDesktop: string; dataDir: string; inbox: string }>
  refreshIcons: (dir?: string) => Promise<{ ok: boolean; error?: string }>
  dbSize: () => Promise<{ bytes: number }>

  index: {
    state: () => Promise<IndexState>
    start: (mode?: 'auto' | 'incremental' | 'full') => Promise<IndexState>
    pause: () => Promise<IndexState>
    reset: () => Promise<{ ok: boolean; state: IndexState }>
    count: () => Promise<number>
    stats: () => Promise<{
      rows: number
      fts: number
      dirs: number
      lastScanMs: number
      lastScanMode: string
      cores: number
    }>
    onProgress: (cb: (s: IndexState) => void) => () => void
  }
  fs: {
    onChange: (cb: (s: { dir: string }) => void) => () => void
  }
  search: (q: string) => Promise<SearchHit[]>
  listDir: (parent: string) => Promise<{ rows: FileRow[]; icons: Record<string, string> }>
  recent: () => Promise<FileRow[]>
  open: (p: string) => Promise<{ ok: boolean; error?: string }>
  reveal: (p: string) => Promise<{ ok: boolean }>
  pickFolder: () => Promise<string | null>
  preview: (p: string) => Promise<{
    ok: boolean
    error?: string
    info?: {
      kind: 'image' | 'pdf' | 'text' | 'video' | 'audio' | 'none'
      url?: string
      text?: string
      truncated?: boolean
      size: number
      mtime: number
      ext: string
      note?: string
    }
  }>
  icons: (paths: string[], size: 'normal' | 'large') => Promise<Record<string, string>>
  apps: {
    list: () => Promise<{ apps: FileRow[]; icons: Record<string, string> }>
  }

  organize: {
    candidates: () => Promise<OrganizeCandidate[]>
    apply: (only?: string[]) => Promise<{
      moved: number
      failed: number
      skipped: number
      blocked?: number
      reasons?: { reason: string; hint: string; count: number }[]
      details: { path: string; ok: boolean; dst?: string; error?: string }[]
    }>
    list: () => Promise<MoveRecord[]>
    /** 已被收纳（= 从桌面隐藏）的系统图标：它们不是文件，不在收纳箱目录里 */
    hiddenShell: () => Promise<{ path: string; name: string }[]>
    /** 把某个系统图标恢复显示到桌面 */
    showShell: (path: string) => Promise<{ ok: boolean; error?: string }>
    undo: (id: number) => Promise<{ ok: boolean; error?: string }>
    restoreByPath: (path: string) => Promise<{
      ok: boolean
      error?: string
      name?: string
      restoredTo?: string
    }>
    folderCandidates: (dir: string) => Promise<
      { path: string; name: string; ext: string; size: number; mtime: number; decision: 'move' | 'skip'; reason: string }[]
    >
    folderApply: (dir: string, only?: string[]) => Promise<{
      ok: boolean
      error?: string
      moved: number
      failed: number
      skipped: number
      blocked?: number
      reasons?: { reason: string; hint: string; count: number }[]
      details: { path: string; ok: boolean; dst?: string; error?: string }[]
    }>
    getRules: () => Promise<{
      organizeFolders: boolean
      organizeShortcuts: boolean
      organizePrograms: boolean
      excludeNames: string[]
      excludeExts: string[]
      maxSizeMB: number
    }>
    setRules: (rules: unknown) => Promise<{ ok: boolean }>
    undoAll: () => Promise<{
      ok: boolean
      restored: number
      failed: number
      skipped: { name: string; reason: string }[]
    }>
    onAuto: (cb: (s: { moved: number }) => void) => () => void
  }
  loc: {
    list: () => Promise<{ id: string; name: string; source: string; inbox: string }[]>
    add: (name: string, source: string, inbox?: string) => Promise<{ ok: boolean; id?: string; inbox?: string; error?: string }>
    rename: (id: string, name: string) => Promise<{ ok: boolean }>
    remove: (id: string) => Promise<{ ok: boolean; error?: string }>
    delete: (id: string) => Promise<{
      ok: boolean
      error?: string
      restored?: number
      failed?: number
      removedFolder?: boolean
      keptFolder?: string | null
      owned?: boolean
    }>
    onChanged: (cb: () => void) => () => void
    candidates: (id: string) => Promise<
      { path: string; name: string; ext: string; size: number; mtime: number; isDir: boolean; decision: 'move' | 'skip'; reason: string }[]
    >
    organize: (id: string, only?: string[]) => Promise<{
      ok: boolean
      moved: number
      failed: number
      skipped: number
      inbox: string
      details: { path: string; ok: boolean; dst?: string; error?: string }[]
    }>
    undo: (id: string) => Promise<{ ok: boolean; restored: number; failed: number; skipped: { name: string; reason: string }[] }>
    pending: (id: string) => Promise<number>
    moves: (id: string) => Promise<MoveRecord[]>
    prefs: (id: string) => Promise<{ disabledCategories: string[]; excluded: string[] }>
    setPrefs: (
      id: string,
      p: { disabledCategories: string[]; excluded: string[] },
    ) => Promise<{ ok: boolean; disabledCategories: string[]; excluded: string[] }>
  }

  areas: {
    list: () => Promise<{
      areas: { path: string; name: string; isDesktop: boolean }[]
      inbox: string
    }>
    add: (dir: string) => Promise<{ ok: boolean; error?: string }>
    remove: (dir: string) => Promise<{ ok: boolean }>
    candidates: (dir: string) => Promise<
      { path: string; name: string; ext: string; size: number; mtime: number; decision: 'move' | 'skip'; reason: string }[]
    >
    apply: (dir: string, only?: string[]) => Promise<{
      ok: boolean
      moved: number
      failed: number
      skipped: number
      blocked?: number
      reasons?: { reason: string; hint: string; count: number }[]
      details: { path: string; ok: boolean; dst?: string; error?: string }[]
    }>
  }

  inbox: {
    list: () => Promise<{ list: { id: string; name: string; path: string }[]; activeId: string }>
    add: (name: string, dir: string) => Promise<{ ok: boolean; id?: string; error?: string }>
    rename: (id: string, name: string) => Promise<{ ok: boolean }>
    remove: (id: string) => Promise<{ ok: boolean; error?: string }>
    setActive: (id: string) => Promise<{ ok: boolean; error?: string }>
    backupToDesktop: () => Promise<{ ok: boolean; path?: string; error?: string }>
  }

  settings: {
    get: () => Promise<AppSettings>
    set: (k: string, v: unknown) => Promise<{ ok: boolean }>
    reset: () => Promise<{ ok: boolean; settings: AppSettings }>
  }

  openExternal: (url: string) => Promise<{ ok: boolean }>
  copyText: (text: string) => Promise<{ ok: boolean }>

  uninstall: {
    info: () => Promise<{ packaged: boolean; exeDir: string; uninstaller: string | null }>
    run: () => Promise<{ ok: boolean; error?: string }>
  }

  version: () => Promise<{ version: string; isPackaged: boolean }>
  trayInfo: () => Promise<{
    exists: boolean
    iconEmpty: boolean
    iconSize: { width: number; height: number }
    tooltip: string
  }>

  app: {
    firstRun: () => Promise<{
      hasLegacy: boolean
      freshStarted: boolean
      skipOnboarding?: boolean
      lastBackup: string
      stats: { moves: number; pending: number; files: number; inboxFiles: number; dataBytes: number; lastActive: string }
    }>
    startFresh: () => Promise<{ ok: boolean; backup?: string; error?: string }>
    keepLegacy: () => Promise<{ ok: boolean; stats: unknown }>
  }

  todo: {
    list: () => Promise<
      { id: number; text: string; priority: 0 | 1 | 2; due: string; doneAt: number | null; createdAt: number }[]
    >
    add: (text: string, priority: number, due: string) => Promise<unknown>
    done: (id: number, done: boolean) => Promise<boolean>
    priority: (id: number, p: number) => Promise<boolean>
    text: (id: number, t: string) => Promise<boolean>
    remove: (id: number) => Promise<boolean>
    open: () => Promise<{ ok: boolean; error?: string }>
    enabled: () => Promise<boolean>
    setEnabled: (on: boolean) => Promise<boolean>
  }

  mini: {
    data: (key?: string) => Promise<{
      mode: 'default' | 'folder'
      recent?: FileRow[]
      apps?: FileRow[]
      folder?: string
      files?: FileRow[]
      icons?: Record<string, string>
      todayMoved: number
      userSized?: boolean
    }>
    hide: (key?: string) => Promise<{ ok: boolean }>
    onTop: (key?: string) => Promise<boolean>
    setOnTop: (key: string, on: boolean) => Promise<boolean>
    pinOpen: (key?: string) => Promise<boolean>
    moveTo: (key: string, x: number, y: number) => Promise<boolean>
    pos: (key?: string) => Promise<{ x: number; y: number; width: number; height: number } | null>
    snapEdge: (key?: string) => Promise<{ edge: string }>
    dragStart: (key?: string) => Promise<boolean>
    dragEnd: (key?: string) => Promise<boolean>
    resizeTo: (
      key: string,
      rect: { x: number; y: number; width: number; height: number },
    ) => Promise<{ ok: boolean; rect?: { x: number; y: number; width: number; height: number } }>
    setPinOpen: (key: string, on: boolean) => Promise<boolean>
    pinFile: (file: string) => Promise<{ ok: boolean; error?: string }>
    pinMany: (files: string[]) => Promise<{ opened: number; capped: boolean }>
    /** 弹系统选择框，把选中的软件快捷方式钉到小窗 */
    pickAndPin: () => Promise<{
      ok: boolean
      canceled?: boolean
      added?: number
      error?: string
    }>
    openCategory: (category: string, label: string) => Promise<{ ok: boolean }>
    unpinMany: (files: string[]) => Promise<{ closed: number }>
    unpinFile: (file: string) => Promise<{ ok: boolean }>
    files: () => Promise<string[]>
    dock: (key?: string) => Promise<{
      dock: boolean
      edge: string
      autoHide: boolean
      /** 主进程算好的展开状态：界面照做，不要自己推导 */
      expanded: boolean
      pinned: boolean
    }>
    setDock: (key: string, on: boolean) => Promise<boolean>
    setDockEdge: (key: string, edge: 'top' | 'bottom' | 'left' | 'right' | 'none') => Promise<boolean>
    onDockState: (cb: (s: { edge: string; autoHide: boolean; expanded: boolean; pinned?: boolean }) => void) => () => void
    onPinChanged: (cb: (s: { key: string; pinned: boolean }) => void) => () => void
    setAutoHide: (key: string, on: boolean) => Promise<boolean>
    setExpanded: (key: string, expanded: boolean) => Promise<boolean>
    show: (key?: string) => Promise<{ ok: boolean }>
    fit: (key: string, h: number) => Promise<{ ok: boolean; height?: number }>
    openInMain: (p?: string) => Promise<{ ok: boolean }>
    pin: (folder: string) => Promise<{ ok: boolean; error?: string }>
    unpin: (folder: string) => Promise<{ ok: boolean }>
    pinned: () => Promise<string[]>
    resetPos: (key: string) => Promise<{ ok: boolean }>
    fitContent: (key: string) => Promise<{ ok: boolean }>
    close: (key: string) => Promise<{ ok: boolean }>
    reveal: (p: string) => Promise<{ ok: boolean }>
  }

  nav: {
    onGoto: (cb: (s: { path: string }) => void) => () => void
  }
  theme: {
    set: (v: string) => Promise<{ ok: boolean }>
    resolved: () => Promise<'light' | 'dark'>
    onChange: (cb: (s: { resolved: 'light' | 'dark' }) => void) => () => void
  }

  /** 官网 */
  site: {
    open: () => Promise<{ ok: boolean; mode: 'url' | 'local'; target?: string; error?: string }>
    info: () => Promise<{ url: string }>
    setUrl: (url: string) => Promise<{ ok: boolean; error?: string }>
  }

  /** 真正退出（主界面关掉只是收进托盘） */
  quit: () => Promise<boolean>

  /**
   * 检查更新。
   * 更新源优先级：设置里的 updateUrl → 数据目录下 updates 文件夹的 latest.json → 该目录里的安装包文件名。
   */
  update: {
    info: () => Promise<{ current: string; dir: string; url: string; last: UpdateCheck | null }>
    check: (force?: boolean) => Promise<UpdateCheck>
    download: (url: string, version: string) => Promise<{ ok: boolean; file?: string; error?: string }>
    install: (file: string) => Promise<{ ok: boolean; error?: string }>
    openDir: () => Promise<{ ok: boolean; error?: string }>
    setUrl: (url: string) => Promise<{ ok: boolean; error?: string }>
  }
}

declare global {
  interface Window {
    api: Api
  }
}

export {}

/** 收纳位置：名称 + 来源文件夹 + 自己的收纳箱 */
export type ArchiveLocation = { id: string; name: string; source: string; inbox: string }
