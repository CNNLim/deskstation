import { describe, it, expect } from 'vitest'
import { decideOrganize, pickSearchMode, toFtsQuery } from '../types'

const ctx = {
  baseline: new Set<string>(['c:\\users\\u\\desktop\\旧文件.docx']),
  inboxDir: 'C:\\Users\\u\\DeskStation\\inbox',
  maxSize: 2 * 1024 * 1024 * 1024,
}

const base = { path: 'C:\\Users\\u\\Desktop\\a.pdf', name: 'a.pdf', ext: '.pdf', size: 1024, isDir: false }

describe('decideOrganize', () => {
  it('普通桌面文件可以搬', () => {
    expect(decideOrganize(base, ctx).decision).toBe('move')
  })

  it('基线文件永久冻结（大小写不敏感）', () => {
    const f = {
      path: 'C:\\Users\\u\\Desktop\\旧文件.docx',
      name: '旧文件.docx',
      ext: '.docx',
      size: 10,
      isDir: false,
    }
    expect(decideOrganize(f, ctx).decision).toBe('skip')
    expect(decideOrganize(f, ctx).reason).toContain('基线')
  })

  it('文件夹不动', () => {
    const f = { path: 'C:\\Users\\u\\Desktop\\夹子', name: '夹子', ext: '', size: 0, isDir: true }
    expect(decideOrganize(f, ctx).decision).toBe('skip')
  })

  it.each(['.lnk', '.url', '.exe', '.msi', '.bat'])('%s 不搬', (ext) => {
    const f = { path: `C:\\Users\\u\\Desktop\\x${ext}`, name: `x${ext}`, ext, size: 100, isDir: false }
    expect(decideOrganize(f, ctx).decision).toBe('skip')
  })

  it('超过 2 GB 不搬', () => {
    const f = { ...base, size: 3 * 1024 * 1024 * 1024 }
    expect(decideOrganize(f, ctx).decision).toBe('skip')
  })

  it('已在收纳箱里的不重复搬', () => {
    const f = {
      path: 'C:\\Users\\u\\DeskStation\\inbox\\a.pdf',
      name: 'a.pdf',
      ext: '.pdf',
      size: 1,
      isDir: false,
    }
    expect(decideOrganize(f, ctx).decision).toBe('skip')
  })
})

describe('pickSearchMode', () => {
  it('1-2 个字符走 like（trigram 命中不了）', () => {
    expect(pickSearchMode('力')).toBe('like')
    expect(pickSearchMode('力学')).toBe('like')
  })
  it('3 个字符以上走 fts', () => {
    expect(pickSearchMode('力学学')).toBe('fts')
    expect(pickSearchMode('tem')).toBe('fts')
  })
  it('中文按字符计，不按字节', () => {
    expect(pickSearchMode('原位力学')).toBe('fts')
  })
})

describe('toFtsQuery', () => {
  it('整体包成短语，引号翻倍', () => {
    expect(toFtsQuery('abc')).toBe('"abc"')
    expect(toFtsQuery('a"b')).toBe('"a""b"')
  })
  it('去首尾空白', () => {
    expect(toFtsQuery('  tem  ')).toBe('"tem"')
  })
})
