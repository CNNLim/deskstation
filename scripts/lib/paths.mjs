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

/** 索引数据库 */
export function dbPath() {
  return join(dataRoot(), 'data', 'index.db')
}
