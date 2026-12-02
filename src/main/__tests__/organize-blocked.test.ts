import { describe, it, expect, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as realFs from 'node:fs/promises'

// 真实占用来自 Word/微信这类程序（它们打开文件时不共享删除权限）。
// Node 自己的句柄默认共享删除，所以这里用 mock 复现 EBUSY。
vi.mock('node:fs/promises', async () => {
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  return {
    ...actual,
    rename: async (a: string, b: string) => {
      if (String(a).includes('locked.docx')) {
        const e = new Error('EBUSY: resource busy or locked') as NodeJS.ErrnoException
        e.code = 'EBUSY'
        throw e
      }
      return actual.rename(a, b)
    },
    copyFile: async (a: string, b: string) => {
      if (String(a).includes('locked.docx')) {
        const e = new Error('EBUSY: resource busy or locked') as NodeJS.ErrnoException
        e.code = 'EBUSY'
        throw e
      }
      return actual.copyFile(a, b)
    },
  }
})

const { openDb } = await import('../db')
const { applyOrganizeTo } = await import('../organize')
const { DEFAULT_RULES } = await import('../../shared/types')

describe('organize 探针', () => {
  it('文件夹能搬走、被占用文件算「跳过」而不是「失败」', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ds-org-'))
    const desktop = join(root, 'Desktop')
    const inbox = join(root, 'inbox')
    mkdirSync(desktop, { recursive: true })
    const folder = join(desktop, '我的项目')
    mkdirSync(folder)
    writeFileSync(join(folder, 'a.txt'), 'x')
    writeFileSync(join(desktop, 'report.pdf'), 'pdf')
    writeFileSync(join(desktop, 'locked.docx'), 'data')

    const db = openDb(join(root, 'desk.db'))
    const res = await applyOrganizeTo(db, desktop, {
      mode: 'inbox',
      inboxDir: inbox,
      rules: DEFAULT_RULES,
      userInitiated: true,
    })
    console.log('结果', JSON.stringify({ moved: res.moved, failed: res.failed, blocked: res.blocked, reasons: res.reasons }))

    expect(res.moved).toBe(2)
    expect(res.failed).toBe(0)
    expect(res.blocked).toBe(1)
    expect(res.reasons?.[0]?.reason).toBe('正在被使用')
    expect(existsSync(join(inbox, '我的项目', 'a.txt'))).toBe(true)
    expect(existsSync(join(desktop, 'locked.docx'))).toBe(true)
    void realFs
  })
})
