import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb, getSetting, setSetting } from '../db'
import { applyVersionReset, consumeReinstallMarker, reinstallMarkerPath } from '../first-run'
import type { AppPaths } from '../paths'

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

describe('安装器标记：同一个版本重装也要再问一次', () => {
  it('force=true 时即使版本号没变也重置', () => {
    const db = freshDb()
    // 先按同一版本正常跑过一次
    applyVersionReset(db, '0.1.87')
    setSetting(db, 'theme', 'dark')
    setSetting(db, 'tourDone', '1')

    // 用户又拿同一个安装包装了一遍 → 安装器写了标记 → force
    expect(applyVersionReset(db, '0.1.87', { force: true })).toBe(true)
    expect(getSetting(db, 'theme')).toBe('light')
    expect(getSetting(db, 'tourDone')).toBeNull()
  })

  it('标记读一次就删，不会每次启动都弹框', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ds-marker-'))
    dirs.push(dir)
    const paths = { dataRoot: dir } as AppPaths
    mkdirSync(dir, { recursive: true })
    writeFileSync(reinstallMarkerPath(paths), 'installed by installer', 'utf8')

    expect(existsSync(reinstallMarkerPath(paths))).toBe(true)
    expect(consumeReinstallMarker(paths)).toBe(true)
    expect(existsSync(reinstallMarkerPath(paths))).toBe(false)
    expect(consumeReinstallMarker(paths)).toBe(false)
  })
})
