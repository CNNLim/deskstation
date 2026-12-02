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
  it('首次运行判为新装，外观恢复出厂、引导重播', () => {
    const db = freshDb()
    setSetting(db, 'theme', 'dark')
    setSetting(db, 'miniEnabled', '1')
    setSetting(db, 'tourDone', '1')
    setSetting(db, 'freshAskedAt', '2026-01-01')

    expect(applyVersionReset(db, '0.1.85')).toBe(true)
    expect(getSetting(db, 'theme')).toBe('light')
    expect(getSetting(db, 'miniEnabled')).toBe('0')
    expect(getSetting(db, 'tourDone')).toBeNull()
    // 数据去向的答复要保留：升级时不能再弹「保留还是全新开始」
    expect(getSetting(db, 'freshAskedAt')).toBe('2026-01-01')
    expect(getSetting(db, 'lastRunVersion')).toBe('0.1.85')
  })

  it('同一版本再启动不再重置（否则每次开都弹引导）', () => {
    const db = freshDb()
    applyVersionReset(db, '0.1.85')
    setSetting(db, 'theme', 'dark')
    expect(applyVersionReset(db, '0.1.85')).toBe(false)
    expect(getSetting(db, 'theme')).toBe('dark')
  })

  it('测试开关只记账、不动任何界面状态', () => {
    const db = freshDb()
    setSetting(db, 'theme', 'dark')
    setSetting(db, 'tourDone', '1')
    expect(applyVersionReset(db, '0.1.85', { skipOnboarding: true })).toBe(false)
    expect(getSetting(db, 'theme')).toBe('dark')
    expect(getSetting(db, 'tourDone')).toBe('1')
    expect(getSetting(db, 'lastRunVersion')).toBe('0.1.85')
  })
})
