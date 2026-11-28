import { Menu, Tray, nativeImage, app } from 'electron'
import iconPath from '../../build/icon.ico?asset'
import { getSetting, setSetting, type Db } from './db'
import { isMiniVisible, toggleMini } from './mini'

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
}

function buildMenu(ctx: TrayCtx): Menu {
  const mode = getSetting(ctx.db, 'organizeMode') === 'auto' ? 'auto' : 'shadow'
  return Menu.buildFromTemplate([
    { label: '打开主界面', click: () => ctx.showMain() },
    {
      label: isMiniVisible() ? '隐藏小窗' : '显示小窗',
      click: () => {
        toggleMini()
        refresh(ctx)
      },
    },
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

export function destroyTray(): void {
  tray?.destroy()
  tray = null
  void app
}
