import { describe, it, expect } from 'vitest'
import { appPaths } from '../paths'

describe('appPaths', () => {
  it('DATA_DIR 落在 DeskStation 下且不在安装目录内', () => {
    const p = appPaths('C:\\Users\\tester')
    expect(p.dataDir.toLowerCase()).toContain('deskstation')
    expect(p.dataDir.toLowerCase()).not.toContain('programs')
  })

  it('用户数据与程序本体物理分离', () => {
    const p = appPaths('C:\\Users\\tester')
    // 数据根必须在家目录下，而不是 AppData\Local\Programs
    expect(p.dataRoot).toBe('C:\\Users\\tester\\DeskStation')
    expect(p.inbox).toBe('C:\\Users\\tester\\DeskStation\\inbox')
    expect(p.dbPath.toLowerCase()).not.toContain('local\\programs')
  })

  it('桌面路径取自 home\Desktop', () => {
    const p = appPaths('C:\\Users\\tester')
    expect(p.desktop).toBe('C:\\Users\\tester\\Desktop')
  })
})
