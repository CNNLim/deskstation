import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb, getSetting, setSetting } from '../db'
import { applyVersionReset } from '../first-run'

const dirs: string[] = []

function freshDb() {
  const dir = mkdtempSync(join(tmpdir(), 'ds-reset-'))
  dirs.push(dir)
  return openDb(join(dir, 'desk.db'))
}

afterEach(() => {
  for (const d of dirs.splice(0)) {
    try {
      rmSync(d, { recursive: true, force: true })
    } catch {
      /* 清理失败不影响断言 */
    }
  }
})

describe('applyVersionReset：装了新版本就按新机处理', () => {
  it('首次运行判为新装，外观恢复出厂、引导重播、并重新问一次数据去留', () => {
    const db = freshDb()
    setSetting(db, 'theme', 'dark')
    setSetting(db, 'miniEnabled', '1')
    setSetting(db, 'tourDone', '1')
    setSetting(db, 'miniTodo', '[]')
    setSetting(db, 'freshAskedAt', '2026-01-01')
    setSetting(db, 'freshStartedAt', '2026-01-02')

    expect(applyVersionReset(db, '0.1.86')).toBe(true)
    expect(getSetting(db, 'theme')).toBe('light')
    expect(getSetting(db, 'miniEnabled')).toBe('0')
    expect(getSetting(db, 'tourDone')).toBeNull()
    expect(getSetting(db, 'miniTodo')).toBeNull()
    // 用户要求：每次重装都要重新问他「沿用习惯」还是「全新开始」
    expect(getSetting(db, 'freshAskedAt')).toBeNull()
    // 上一次的「全新开始」标记必须清掉，否则 App 的 hasLegacy && !freshStarted 会短路欢迎框
    expect(getSetting(db, 'freshStartedAt')).toBeNull()
    expect(getSetting(db, 'lastRunVersion')).toBe('0.1.86')
  })

  it('同一版本再启动不再重置（否则每次开都弹引导）', () => {
    const db = freshDb()
    applyVersionReset(db, '0.1.86')
    setSetting(db, 'theme', 'dark')
    expect(applyVersionReset(db, '0.1.86')).toBe(false)
    expect(getSetting(db, 'theme')).toBe('dark')
  })

  it('测试开关只记账、不动任何界面状态', () => {
    const db = freshDb()
    setSetting(db, 'theme', 'dark')
    setSetting(db, 'tourDone', '1')
    setSetting(db, 'freshAskedAt', '2026-01-01')
    expect(applyVersionReset(db, '0.1.86', { skipOnboarding: true })).toBe(false)
    expect(getSetting(db, 'theme')).toBe('dark')
    expect(getSetting(db, 'tourDone')).toBe('1')
    expect(getSetting(db, 'freshAskedAt')).toBe('2026-01-01')
    expect(getSetting(db, 'lastRunVersion')).toBe('0.1.86')
  })
})
