import { Menu, Tray, nativeImage, app } from 'electron'
import iconPath from '../../build/icon.ico?asset'
import { getSetting, setSetting, type Db } from './db'
import { isPanelVisible, togglePanel, pinnedFolders, listPanels, closePanel, showPanel } from './mini'

/**
 * 托盘（设计 §P0-10）
 * 常驻工具没有托盘等于关不掉也找不回来，所以它和小窗一起做。
 */
let tray: Tray | null = null

export type TrayCtx = {
  db: Db
  showMain: () => void
  onOrganizeModeChange: () => void
  onQuit: () => void
  showTodo: () => void
  hideTodo: () => void
}

function buildMenu(ctx: TrayCtx): Menu {
  const mode = getSetting(ctx.db, 'organizeMode') === 'auto' ? 'auto' : 'shadow'
  const folders = pinnedFolders(ctx.db)
  const panelItems = folders.map((f) => {
    const name = f.split('\\').filter(Boolean).slice(-1)[0] || f
    return {
      label: `${isPanelVisible(f) ? '隐藏' : '显示'}：${name}`,
      click: () => {
        togglePanel(f)
        refresh(ctx)
      },
    }
  })

  return Menu.buildFromTemplate([
    { label: '打开主界面', click: () => ctx.showMain() },
    {
      label: isPanelVisible('todo') ? '隐藏待办' : '显示待办',
      click: () => {
        if (isPanelVisible('todo')) ctx.hideTodo()
        else ctx.showTodo()
      },
    },
    {
      label: isPanelVisible('') ? '隐藏小窗' : '显示小窗',
      click: () => {
        togglePanel('')
        refresh(ctx)
      },
    },
    ...(panelItems.length > 0
      ? ([{ label: '文件夹小窗', submenu: panelItems }] as Electron.MenuItemConstructorOptions[])
      : []),
    ...(panelItems.length > 0
      ? ([
          {
            label: '关闭所有文件夹小窗',
            click: () => {
              for (const f of [...folders]) closePanel(f.toLowerCase())
              refresh(ctx)
            },
          },
        ] as Electron.MenuItemConstructorOptions[])
      : []),
    { type: 'separator' },
    {
      label: '收纳模式',
      submenu: [
        {
          label: '影子（只看不动）',
          type: 'radio',
          checked: mode === 'shadow',
          click: () => {
            setSetting(ctx.db, 'organizeMode', 'shadow')
            ctx.onOrganizeModeChange()
            refresh(ctx)
          },
        },
        {
          label: '自动（新文件直接收进收纳箱）',
          type: 'radio',
          checked: mode === 'auto',
          click: () => {
            setSetting(ctx.db, 'organizeMode', 'auto')
            ctx.onOrganizeModeChange()
            refresh(ctx)
          },
        },
      ],
    },
    { type: 'separator' },
    { label: '退出桌面工作站', click: () => ctx.onQuit() },
  ])
}

function refresh(ctx: TrayCtx): void {
  if (!tray) return
  tray.setContextMenu(buildMenu(ctx))
}

export function createTray(ctx: TrayCtx): void {
  if (tray) return
  let img = nativeImage.createFromPath(iconPath)
  if (img.isEmpty()) {
    // 兜底：1×1 透明也要有个图标，否则 Windows 托盘不显示
    img = nativeImage.createEmpty()
  }
  tray = new Tray(img)
  tray.setToolTip('桌面工作站')
  tray.on('click', () => ctx.showMain())
  tray.setContextMenu(buildMenu(ctx))
}

export function refreshTray(ctx: TrayCtx): void {
  refresh(ctx)
}

export function hasTray(): boolean {
  return !!tray && !tray.isDestroyed()
}

/**
 * 托盘自检：图标是否真的加载成功。
 * 托盘图标为空时 Windows 右下角什么都不显示——这是用户会直接感知到的故障，
 * 所以把它暴露出来，便于自查与支持排查。
 */
export function trayInfo(): {
  exists: boolean
  iconEmpty: boolean
  iconSize: { width: number; height: number }
  tooltip: string
} {
  const exists = hasTray()
  const iconPathResolved = iconPath
  let img = nativeImage.createEmpty()
  try {
    img = nativeImage.createFromPath(iconPathResolved)
  } catch {
    /* 读不到就是空 */
  }
  return {
    exists,
    iconEmpty: img.isEmpty(),
    iconSize: img.getSize(),
    tooltip: '桌面工作站',
  }
}

export function destroyTray(): void {
  tray?.destroy()
  tray = null
  void app
}
