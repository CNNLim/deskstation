import path from 'node:path'
import os from 'node:os'

export type AppPaths = {
  home: string
  desktop: string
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
 */
export function appPaths(home: string = os.homedir(), dataRootOverride?: string): AppPaths {
  const dataRoot = dataRootOverride ?? path.join(home, 'DeskStation')
  const dataDir = path.join(dataRoot, 'data')
  return {
    home,
    desktop: path.join(home, 'Desktop'),
    dataRoot,
    dataDir,
    inbox: path.join(dataRoot, 'inbox'),
    backupDir: path.join(dataRoot, 'backup'),
    thumbsDir: path.join(dataDir, 'thumbs'),
    logsDir: path.join(dataRoot, 'logs'),
    dbPath: path.join(dataDir, 'index.db'),
  }
}
