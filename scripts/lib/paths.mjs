/**
 * 测试用的路径来源。
 *
 * 跑批会给每套测试设置 DESKSTATION_DATA（独立数据目录），
 * 所以测试绝对不能再硬编码 %USERPROFILE%\DeskStation —— 否则隔离后
 * 文件被搬到独立目录，断言却去看真实目录，必然失败。
 */
import { join } from 'node:path'

/** 应用实际使用的数据根目录 */
export function dataRoot() {
  return process.env.DESKSTATION_DATA || join(process.env.USERPROFILE, 'DeskStation')
}

/** 收纳箱目录 */
export function inboxPath() {
  return join(dataRoot(), 'inbox')
}

/**
 * 桌面路径。
 *
 * 隔离运行时（DESKSTATION_DATA 有值）应用把桌面当成 <数据根>\Desktop（见 src/main/paths.ts），
 * 所以测试必须跟着走 —— 硬编码 %USERPROFILE%\Desktop 会把测试文件写到用户的真实桌面上。
 * 加这道闸的原因：真实事故，测试曾把用户桌面文件搬进收纳箱。
 */
export function desktopPath() {
  return join(dataRoot(), 'Desktop')
}

/** 索引数据库 */
export function dbPath() {
  return join(dataRoot(), 'data', 'index.db')
}
