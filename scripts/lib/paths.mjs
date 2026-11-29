/**
 * 测试用的路径来源。
 *
 * 铁律：测试脚本只能在隔离数据目录里跑。
 *
 * 事故复盘（两次）：inboxPath() 在没有 DESKSTATION_DATA 时会 fallback 到
 * %USERPROFILE%\DeskStation，于是单独运行某套测试时，测试文件被写进用户真实的
 * 收纳箱、还顺手整理了用户真实的桌面。现在改成：拿不到隔离目录就直接抛错，
 * 绝不允许静默退回真实目录。
 */
import { join } from 'node:path'

/**
 * 断言处于隔离模式，返回隔离数据根目录。
 * 没有 DESKSTATION_DATA 就抛错终止 —— 宁可不测，也不能动用户数据。
 */
export function dataRoot(what = '该测试') {
  const dir = process.env.DESKSTATION_DATA
  if (!dir) {
    throw new Error(
      `\n[安全问题] ${what} 必须在隔离模式下运行。\n` +
        '请用 npm run test:e2e（scripts/run-all-tests.mjs）执行，或手动设置 DESKSTATION_DATA。\n' +
        '绝不能指向真实的 %USERPROFILE%\\DeskStation —— 会动到用户的真实文件。\n',
    )
  }
  return dir
}

/** 收纳箱目录 */
export function inboxPath(what) {
  return join(dataRoot(what), 'inbox')
}

/**
 * 桌面路径。
 * 隔离运行时应用把桌面当成 <数据根>\Desktop（见 src/main/paths.ts），测试必须跟着走。
 */
export function desktopPath(what) {
  return join(dataRoot(what), 'Desktop')
}

/** 索引数据库 */
export function dbPath(what) {
  return join(dataRoot(what), 'data', 'index.db')
}
