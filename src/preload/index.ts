import { contextBridge, ipcRenderer } from 'electron'

/**
 * 渲染进程唯一的通道。键必须与主进程 ipc.ts 的 handler 一一对应。
 */
const api = {
  // 同步读启动快照：让界面首帧就用对主题/视图，避免「先按默认画一遍再跳」
  boot: ipcRenderer.sendSync('boot:snapshot') as {
    theme: 'light' | 'dark'
    viewMode: 'list' | 'compact' | 'icon'
    iconSize: 'sm' | 'md' | 'lg'
    sidebarCollapsed: boolean
    reduceMotion: boolean
    fileSort?: 'mtime' | 'name' | 'size' | 'type'
    fileSortDesc?: boolean
  },

  paths: () => ipcRenderer.invoke('app:paths'),
  refreshIcons: (dir?: string) => ipcRenderer.invoke('app:refreshIcons', dir ?? ''),

  dbSize: () => ipcRenderer.invoke('db:size'),

  index: {
    state: () => ipcRenderer.invoke('index:state'),
    start: (mode?: 'auto' | 'incremental' | 'full') => ipcRenderer.invoke('index:start', mode),
    pause: () => ipcRenderer.invoke('index:pause'),
    reset: () => ipcRenderer.invoke('index:reset'),
    count: () => ipcRenderer.invoke('index:count'),
    stats: () => ipcRenderer.invoke('index:stats'),
    onProgress: (cb: (s: unknown) => void) => {
      const h = (_e: unknown, s: unknown): void => cb(s)
      ipcRenderer.on('index:progress', h)
      return () => ipcRenderer.removeListener('index:progress', h)
    },
  },

  fs: {
    onChange: (cb: (s: { dir: string }) => void) => {
      const h = (_e: unknown, s: { dir: string }): void => cb(s)
      ipcRenderer.on('fs:changed', h)
      return () => ipcRenderer.removeListener('fs:changed', h)
    },
  },

  search: (q: string) => ipcRenderer.invoke('search:query', q),
  listDir: (parent: string) => ipcRenderer.invoke('file:list', parent),  recent: () => ipcRenderer.invoke('file:recent'),
  open: (p: string) => ipcRenderer.invoke('file:open', p),
  reveal: (p: string) => ipcRenderer.invoke('file:reveal', p),
  pickFolder: () => ipcRenderer.invoke('dialog:pickFolder'),
  preview: (p: string) => ipcRenderer.invoke('file:preview', p),
  icons: (paths: string[], size: 'normal' | 'large') => ipcRenderer.invoke('file:icons', paths, size),

  apps: {
    list: () => ipcRenderer.invoke('apps:list'),
  },

  organize: {
    candidates: () => ipcRenderer.invoke('organize:candidates'),
    apply: (only?: string[]) => ipcRenderer.invoke('organize:apply', only),
    list: () => ipcRenderer.invoke('organize:list'),
    hiddenShell: () => ipcRenderer.invoke('organize:hiddenShell'),
    showShell: (path: string) => ipcRenderer.invoke('organize:showShell', path),
    undo: (id: number) => ipcRenderer.invoke('organize:undo', id),
    restoreByPath: (path: string) => ipcRenderer.invoke('organize:restoreByPath', path),
    undoAll: () => ipcRenderer.invoke('organize:undoAll'),
    folderCandidates: (dir: string) => ipcRenderer.invoke('organize:folderCandidates', dir),
    folderApply: (dir: string, only?: string[]) => ipcRenderer.invoke('organize:folderApply', dir, only),
    getRules: () => ipcRenderer.invoke('organize:getRules'),
    setRules: (rules: unknown) => ipcRenderer.invoke('organize:setRules', rules),
    onAuto: (cb: (s: { moved: number }) => void) => {
      const h = (_e: unknown, s: { moved: number }): void => cb(s)
      ipcRenderer.on('organize:auto', h)
      return () => ipcRenderer.removeListener('organize:auto', h)
    },
  },

  loc: {
    prefs: (id: string) => ipcRenderer.invoke('loc:prefs', id),
    setPrefs: (id: string, p: { disabledCategories: string[]; excluded: string[] }) =>
      ipcRenderer.invoke('loc:setPrefs', id, p),
    list: () => ipcRenderer.invoke('loc:list'),
    add: (name: string, source: string, inbox?: string) => ipcRenderer.invoke('loc:add', name, source, inbox),
    rename: (id: string, name: string) => ipcRenderer.invoke('loc:rename', id, name),
    remove: (id: string) => ipcRenderer.invoke('loc:remove', id),
    delete: (id: string) => ipcRenderer.invoke('loc:delete', id),
    onChanged: (cb: () => void) => {
      const h = (): void => cb()
      ipcRenderer.on('loc:changed', h)
      return () => ipcRenderer.removeListener('loc:changed', h)
    },
    candidates: (id: string) => ipcRenderer.invoke('loc:candidates', id),
    organize: (id: string, only?: string[]) => ipcRenderer.invoke('loc:organize', id, only),
    undo: (id: string) => ipcRenderer.invoke('loc:undo', id),
    pending: (id: string) => ipcRenderer.invoke('loc:pending', id),
    moves: (id: string) => ipcRenderer.invoke('loc:moves', id),
  },

  areas: {
    list: () => ipcRenderer.invoke('areas:list'),
    add: (dir: string) => ipcRenderer.invoke('areas:add', dir),
    remove: (dir: string) => ipcRenderer.invoke('areas:remove', dir),
    candidates: (dir: string) => ipcRenderer.invoke('organize:areaCandidates', dir),
    apply: (dir: string, only?: string[]) => ipcRenderer.invoke('organize:applyArea', dir, only),
  },

  inbox: {
    list: () => ipcRenderer.invoke('inbox:list'),
    add: (name: string, dir: string) => ipcRenderer.invoke('inbox:add', name, dir),
    rename: (id: string, name: string) => ipcRenderer.invoke('inbox:rename', id, name),
    remove: (id: string) => ipcRenderer.invoke('inbox:remove', id),
    setActive: (id: string) => ipcRenderer.invoke('inbox:setActive', id),
    backupToDesktop: () => ipcRenderer.invoke('inbox:backupToDesktop'),
  },

  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    set: (k: string, v: unknown) => ipcRenderer.invoke('settings:set', k, v),
    reset: () => ipcRenderer.invoke('settings:reset'),
  },

  openExternal: (url: string) => ipcRenderer.invoke('shell:openExternal', url),
  copyText: (text: string) => ipcRenderer.invoke('clipboard:write', text),

  uninstall: {
    info: () => ipcRenderer.invoke('app:uninstallInfo'),
    run: () => ipcRenderer.invoke('app:runUninstaller'),
  },

  version: () => ipcRenderer.invoke('app:version'),
  trayInfo: () => ipcRenderer.invoke('app:trayInfo'),

  /** 首启 / 重装检测（是否已有旧数据、以全新状态开始） */
  app: {
    firstRun: () => ipcRenderer.invoke('app:firstRun'),
    startFresh: () => ipcRenderer.invoke('app:startFresh'),
    keepLegacy: () => ipcRenderer.invoke('app:keepLegacy'),
  },

  todo: {
    list: () => ipcRenderer.invoke('todo:list'),
    add: (text: string, priority: number, due: string) => ipcRenderer.invoke('todo:add', text, priority, due),
    done: (id: number, done: boolean) => ipcRenderer.invoke('todo:done', id, done),
    priority: (id: number, p: number) => ipcRenderer.invoke('todo:priority', id, p),
    text: (id: number, t: string) => ipcRenderer.invoke('todo:text', id, t),
    remove: (id: number) => ipcRenderer.invoke('todo:remove', id),
    open: () => ipcRenderer.invoke('todo:open'),
    enabled: () => ipcRenderer.invoke('todo:enabled'),
    setEnabled: (on: boolean) => ipcRenderer.invoke('todo:setEnabled', on),
  },

  mini: {
    data: (key?: string) => ipcRenderer.invoke('mini:data', key ?? ''),
    hide: (key?: string) => ipcRenderer.invoke('mini:hide', key ?? ''),
    onTop: (key?: string) => ipcRenderer.invoke('mini:onTop', key ?? ''),
    setOnTop: (key: string, on: boolean) => ipcRenderer.invoke('mini:setOnTop', key, on),
    pinOpen: (key?: string) => ipcRenderer.invoke('mini:pinOpen', key ?? ''),
    moveTo: (key: string, x: number, y: number) => ipcRenderer.invoke('mini:moveTo', key, x, y),
    pos: (key?: string) => ipcRenderer.invoke('mini:pos', key ?? ''),
    snapEdge: (key?: string) => ipcRenderer.invoke('mini:snapEdge', key ?? ''),
    dragStart: (key?: string) => ipcRenderer.invoke('mini:dragStart', key ?? ''),
    dragEnd: (key?: string) => ipcRenderer.invoke('mini:dragEnd', key ?? ''),
    resizeTo: (key: string, rect: { x: number; y: number; width: number; height: number }) =>
      ipcRenderer.invoke('mini:resizeTo', key, rect),
    setPinOpen: (key: string, on: boolean) => ipcRenderer.invoke('mini:setPinOpen', key, on),
    pinFile: (file: string) => ipcRenderer.invoke('mini:pinFile', file),
    pinMany: (files: string[]) => ipcRenderer.invoke('mini:pinMany', files),
  /** 弹选择框并把选中的软件快捷方式钉到小窗 */
  pickAndPin: () => ipcRenderer.invoke('mini:pickAndPin'),
    openCategory: (category: string, label: string) =>
      ipcRenderer.invoke('mini:openCategory', category, label),
    unpinMany: (files: string[]) => ipcRenderer.invoke('mini:unpinMany', files),
    unpinFile: (file: string) => ipcRenderer.invoke('mini:unpinFile', file),
    files: () => ipcRenderer.invoke('mini:files'),
    dock: (key?: string) => ipcRenderer.invoke('mini:dock', key ?? ''),
    setDock: (key: string, on: boolean) => ipcRenderer.invoke('mini:setDock', key, on),
    setDockEdge: (key: string, edge: string) => ipcRenderer.invoke('mini:setDockEdge', key, edge),
    onDockState: (cb: (s: { edge: string; autoHide: boolean; expanded: boolean }) => void) => {
      const h = (_e: unknown, s: { edge: string; autoHide: boolean; expanded: boolean }): void => cb(s)
      ipcRenderer.on('mini:dockState', h)
      return () => ipcRenderer.removeListener('mini:dockState', h)
    },
    /** 「钉住」被主进程改了（比如开收纳会自动取消钉住）→ 界面跟上，避免两个勾同时亮 */
    onPinChanged: (cb: (s: { key: string; pinned: boolean }) => void) => {
      const h = (_e: unknown, s: { key: string; pinned: boolean }): void => cb(s)
      ipcRenderer.on('mini:pinChanged', h)
      return () => ipcRenderer.removeListener('mini:pinChanged', h)
    },
    setAutoHide: (key: string, on: boolean) => ipcRenderer.invoke('mini:setAutoHide', key, on),
    setExpanded: (key: string, expanded: boolean) =>
      ipcRenderer.invoke('mini:setExpanded', key, expanded),
    show: (key?: string) => ipcRenderer.invoke('mini:show', key ?? ''),
    fit: (key: string, h: number) => ipcRenderer.invoke('mini:fit', key, h),
    openInMain: (p?: string) => ipcRenderer.invoke('mini:openMain', p),
    pin: (folder: string) => ipcRenderer.invoke('mini:pin', folder),
    unpin: (folder: string) => ipcRenderer.invoke('mini:unpin', folder),
    pinned: () => ipcRenderer.invoke('mini:pinned'),
    resetPos: (key: string) => ipcRenderer.invoke('mini:resetPos', key),
    fitContent: (key: string) => ipcRenderer.invoke('mini:fitContent', key),
    close: (key: string) => ipcRenderer.invoke('mini:close', key),
    reveal: (p: string) => ipcRenderer.invoke('mini:reveal', p),
  },

  nav: {
    onGoto: (cb: (s: { path: string }) => void) => {
      const h = (_e: unknown, s: { path: string }): void => cb(s)
      ipcRenderer.on('nav:goto', h)
      return () => ipcRenderer.removeListener('nav:goto', h)
    },
  },

  theme: {
    set: (v: string) => ipcRenderer.invoke('theme:set', v),
    resolved: () => ipcRenderer.invoke('theme:resolved'),
    onChange: (cb: (s: { resolved: string }) => void) => {
      const h = (_e: unknown, s: { resolved: string }): void => cb(s)
      ipcRenderer.on('theme:changed', h)
      return () => ipcRenderer.removeListener('theme:changed', h)
    },
  },

  /** 官网：没有配置地址时打开安装包自带的静态站 */
  site: {
    open: () => ipcRenderer.invoke('site:open'),
    info: () => ipcRenderer.invoke('site:info'),
    setUrl: (url: string) => ipcRenderer.invoke('site:setUrl', url),
  },

  /** 退出应用（主界面关掉只是收进托盘，真退出走这里） */
  quit: () => ipcRenderer.invoke('app:quit'),

  /**
   * 检查更新。
   * 更新源优先级：设置里的 updateUrl → 数据目录下的 updates 文件夹 → 里面的安装包文件名。
   */
  update: {
    info: () => ipcRenderer.invoke('update:info'),
    check: (force?: boolean) => ipcRenderer.invoke('update:check', force !== false),
    download: (url: string, version: string) => ipcRenderer.invoke('update:download', url, version),
    install: (file: string) => ipcRenderer.invoke('update:install', file),
    openDir: () => ipcRenderer.invoke('update:openDir'),
    setUrl: (url: string) => ipcRenderer.invoke('update:setUrl', url),
  },
}

contextBridge.exposeInMainWorld('api', api)

export type DeskStationApi = typeof api
