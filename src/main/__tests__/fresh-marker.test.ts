import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb, getSetting, setSetting } from '../db'
import {
  applyPendingFresh,
  applyVersionReset,
  captureLaunchState,
  detectFirstRun,
  freshMarkerPath,
  markKeptLegacy,
  requestFresh,
} from '../first-run'
import { appPaths } from '../paths'

const dirs: string[] = []

function tmpHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ds-fresh-'))
  dirs.push(dir)
  return dir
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

describe('全新开始之后不再重复弹欢迎框', () => {
  it('选过全新开始 → 重启后 hasLegacy=false，引导才轮得到', () => {
    const home = tmpHome()
    const paths = appPaths(home, undefined, join(home, 'Desktop'), false)

    // 模拟「这台机器以前用过」：数据目录里已有库和收纳箱
    mkdirSync(paths.dataDir, { recursive: true })
    mkdirSync(paths.inbox, { recursive: true })
    mkdirSync(paths.logsDir, { recursive: true })
    const old = openDb(paths.dbPath)
    setSetting(old, 'freshStartedAt', '2026-01-01')
    writeFileSync(join(paths.dataDir, 'keep.txt'), 'x', 'utf8')
    writeFileSync(join(paths.inbox, 'a.txt'), 'x', 'utf8')
    old.close()

    // 用户在欢迎框里点了「以全新状态开始」
    expect(requestFresh(paths).ok).toBe(true)
    expect(applyPendingFresh(paths).applied).toBe(true)
    // 标记文件留在 dataRoot，不会被 startFresh 挪走
    expect(existsSync(freshMarkerPath(paths))).toBe(true)

    // 重启：快照 → 开新库 → 判断
    captureLaunchState(paths)
    const db = openDb(paths.dbPath)
    const st = detectFirstRun(db, paths)
    expect(st.hasLegacy).toBe(false)
    expect(st.freshStarted).toBe(false)
    db.close()
  })
})

describe('沿用上次使用习惯之后不再播引导', () => {
  it('markKeptLegacy 同时写 tourDone=1', () => {
    const home = tmpHome()
    const paths = appPaths(home, undefined, join(home, 'Desktop'), false)
    mkdirSync(paths.dataDir, { recursive: true })
    const db = openDb(paths.dbPath)
    expect(getSetting(db, 'tourDone')).toBeNull()
    markKeptLegacy(db)
    expect(getSetting(db, 'tourDone')).toBe('1')
    expect(getSetting(db, 'freshAskedAt')).not.toBeNull()
    db.close()
  })
})

describe('重新安装要重新问一遍', () => {
  it('applyVersionReset 会删掉上次留下的「全新状态」标记', () => {
    const home = tmpHome()
    const paths = appPaths(home, undefined, join(home, 'Desktop'), false)
    mkdirSync(paths.dataDir, { recursive: true })
    writeFileSync(freshMarkerPath(paths), '2026-01-01', 'utf8')
    const db = openDb(paths.dbPath)
    expect(applyVersionReset(db, '9.9.9', { paths })).toBe(true)
    expect(existsSync(freshMarkerPath(paths))).toBe(false)
    db.close()
  })
})
