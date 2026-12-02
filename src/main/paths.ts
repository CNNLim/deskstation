import path from 'node:path'
import os from 'node:os'

export type AppPaths = {
  home: string
  desktop: string
  /** 所有用户共享的桌面（C:\Users\Public\Desktop），装好的软件快捷方式常在这里 */
  publicDesktop: string
  dataRoot: string
  dataDir: string
  inbox: string
  backupDir: string
  thumbsDir: string
  logsDir: string
  dbPath: string
}

/**
 * 三层分离（工程原则五）：
 *   ① 源码与工程 = 本项目目录（永不删）
 *   ② 程序本体   = %LOCALAPPDATA%\Programs\DeskStation（卸载只删这层）
 *   ③ 用户数据   = %USERPROFILE%\DeskStation（永不删）
 *
 * 本函数只负责算出 ③ 与桌面的真实位置。
 * 不 import electron —— 这样纯 node 环境（vitest）也能直接跑。
 *
 * dataRootOverride 用于测试：让一次运行使用独立数据目录，完全不碰真实索引。
 *
 * 重要：一旦隔离（dataRootOverride 有值），桌面也指向沙盒里的 Desktop 目录。
 * 原因：整理「桌面」这个位置会把文件搬走。如果测试仍指向真实桌面，
 * 一次误调用就会动用户的真实文件（踩过一次，已全部还原并加了这道闸）。
 */
export function appPaths(
  home: string = os.homedir(),
  dataRootOverride?: string,
  /** 系统解析出的真实桌面目录（app.getPath('desktop')）。不传就退回 <home>\Desktop */
  desktopOverride?: string,
  /**
   * 隔离运行时要不要把「桌面」也放进沙盒。默认 true（测试必须安全）。
   * 开发版为了能真实试用整理功能，传 false：数据独立、但看到的是真实桌面。
   */
  isolateDesktop = true,
): AppPaths {
  const dataRoot = dataRootOverride ?? path.join(home, 'DeskStation')
  const dataDir = path.join(dataRoot, 'data')
  // 隔离运行时，桌面 = 沙盒里的 Desktop，绝不碰真实桌面
  // 桌面必须用系统给的路径：桌面可能被 OneDrive 重定向到别的盘，
  // 拼 <home>\Desktop 在那种机器上根本不存在，整个功能会失效。
  const desktop = dataRootOverride && isolateDesktop
    ? path.join(dataRoot, 'Desktop')
    : (desktopOverride ?? path.join(home, 'Desktop'))
  return {
    home,
    desktop,
    // 隔离运行时公共桌面也指向沙盒，绝不碰真实公共桌面
    publicDesktop: dataRootOverride && isolateDesktop
      ? path.join(dataRoot, 'PublicDesktop')
      : path.join(process.env['PUBLIC'] ?? path.join(home, '..', 'Public'), 'Desktop'),
    dataRoot,
    dataDir,
    inbox: path.join(dataRoot, 'inbox'),
    backupDir: path.join(dataRoot, 'backup'),
    thumbsDir: path.join(dataDir, 'thumbs'),
    logsDir: path.join(dataRoot, 'logs'),
    dbPath: path.join(dataDir, 'index.db'),
  }
}
