import { describe, it, expect } from 'vitest'
import {
  decideOrganize,
  pickSearchMode,
  toFtsQuery,
  profileForCores,
  normalizeScope,
  parseLocations,
  serializeLocations,
  docCategory,
  groupByCategory,
  DEFAULT_RULES,
  parseRules,
  serializeRules,
} from '../types'
import type { DecideCtx } from '../types'

const DEFAULT_CTX: DecideCtx = {
  inboxDir: 'C:\\Users\\u\\DeskStation\\inbox',
  rules: DEFAULT_RULES,
  selfNames: ['桌面工作站', 'DeskStation'],
}

const base = { path: 'C:\\Users\\u\\Desktop\\a.pdf', name: 'a.pdf', ext: '.pdf', size: 1024, isDir: false }

describe('decideOrganize（新规格：默认什么都能整理）', () => {
  it('普通文件可以搬', () => {
    expect(decideOrganize(base, DEFAULT_CTX).decision).toBe('move')
  })

  it('【新规格】文件夹默认也整理（旧版一律跳过，导致新电脑什么都整理不了）', () => {
    const f = { path: 'C:\\Users\\u\\Desktop\\项目资料', name: '项目资料', ext: '', size: 0, isDir: true }
    const r = decideOrganize(f, DEFAULT_CTX)
    expect(r.decision).toBe('move')
    expect(r.reason).toContain('文件夹')
  })

  it('【新规格】快捷方式默认也整理', () => {
    for (const ext of ['.lnk', '.url']) {
      const f = { path: `C:\\Users\\u\\Desktop\\x${ext}`, name: `x${ext}`, ext, size: 100, isDir: false }
      expect(decideOrganize(f, DEFAULT_CTX).decision).toBe('move')
    }
  })

  it('【新规格】程序文件默认也整理', () => {
    for (const ext of ['.exe', '.msi']) {
      const f = { path: `C:\\Users\\u\\Desktop\\x${ext}`, name: `x${ext}`, ext, size: 100, isDir: false }
      expect(decideOrganize(f, DEFAULT_CTX).decision).toBe('move')
    }
  })

  it('【新规格】装机时已在桌面的文件不再被永久冻结', () => {
    const f = {
      path: 'C:\\Users\\u\\Desktop\\旧文件.docx',
      name: '旧文件.docx',
      ext: '.docx',
      size: 10,
      isDir: false,
    }
    const r = decideOrganize(f, DEFAULT_CTX)
    expect(r.decision).toBe('move')
    expect(r.reason).not.toContain('冻结')
  })

  it('已在收纳箱里的不重复搬', () => {
    const f = {
      path: 'C:\\Users\\u\\DeskStation\\inbox\\a.pdf',
      name: 'a.pdf',
      ext: '.pdf',
      size: 1,
      isDir: false,
    }
    expect(decideOrganize(f, DEFAULT_CTX).decision).toBe('skip')
    expect(decideOrganize(f, DEFAULT_CTX).reason).toContain('收纳箱')
  })

  it('本程序自己的文件永不收纳', () => {
    for (const name of ['桌面工作站.lnk', '桌面工作站-安装包-0.1.0.exe', 'DeskStation.exe']) {
      const ext = name.slice(name.lastIndexOf('.'))
      const f = { path: `C:\\Users\\u\\Desktop\\${name}`, name, ext, size: 10, isDir: false }
      expect(decideOrganize(f, DEFAULT_CTX).decision).toBe('skip')
    }
  })

  it('系统文件不碰', () => {
    for (const name of ['desktop.ini', 'Thumbs.db', '.ds_store']) {
      const f = { path: `C:\\Users\\u\\Desktop\\${name}`, name, ext: '', size: 1, isDir: false }
      expect(decideOrganize(f, DEFAULT_CTX).decision).toBe('skip')
    }
  })

  it('规则关掉文件夹后，文件夹才跳过', () => {
    const ctx = { ...DEFAULT_CTX, rules: { ...DEFAULT_RULES, organizeFolders: false } }
    const f = { path: 'C:\\Users\\u\\Desktop\\夹子', name: '夹子', ext: '', size: 0, isDir: true }
    const r = decideOrganize(f, ctx)
    expect(r.decision).toBe('skip')
    expect(r.reason).toContain('文件夹')
  })

  it('规则关掉快捷方式后，.lnk 才跳过', () => {
    const ctx = { ...DEFAULT_CTX, rules: { ...DEFAULT_RULES, organizeShortcuts: false } }
    const f = { path: 'C:\\Users\\u\\Desktop\\x.lnk', name: 'x.lnk', ext: '.lnk', size: 1, isDir: false }
    expect(decideOrganize(f, ctx).decision).toBe('skip')
  })

  it('按文件名关键词排除', () => {
    const ctx = { ...DEFAULT_CTX, rules: { ...DEFAULT_RULES, excludeNames: ['项目'] } }
    const f = {
      path: 'C:\\Users\\u\\Desktop\\项目计划.docx',
      name: '项目计划.docx',
      ext: '.docx',
      size: 1,
      isDir: false,
    }
    const r = decideOrganize(f, ctx)
    expect(r.decision).toBe('skip')
    expect(r.reason).toContain('项目')
  })

  it('按扩展名排除（带不带点都行）', () => {
    const ctx = { ...DEFAULT_CTX, rules: { ...DEFAULT_RULES, excludeExts: ['log', '.bak'] } }
    const a = { path: 'C:\\Users\\u\\Desktop\\x.log', name: 'x.log', ext: '.log', size: 1, isDir: false }
    const b = { path: 'C:\\Users\\u\\Desktop\\y.bak', name: 'y.bak', ext: '.bak', size: 1, isDir: false }
    expect(decideOrganize(a, ctx).decision).toBe('skip')
    expect(decideOrganize(b, ctx).decision).toBe('skip')
    expect(decideOrganize(base, ctx).decision).toBe('move')
  })

  it('超过规则里的大小上限才跳过；上限为 0 表示不限', () => {
    const big = { ...base, size: 3 * 1024 * 1024 * 1024 }
    expect(decideOrganize(big, DEFAULT_CTX).decision).toBe('move')
    const limited = { ...DEFAULT_CTX, rules: { ...DEFAULT_RULES, maxSizeMB: 100 } }
    expect(decideOrganize(big, limited).decision).toBe('skip')
    const small = { ...base, size: 10 * 1024 * 1024 }
    expect(decideOrganize(small, limited).decision).toBe('move')
  })
})

describe('parseRules / serializeRules', () => {
  it('空值返回默认（全都能整理）', () => {
    const r = parseRules(null)
    expect(r.organizeFolders).toBe(true)
    expect(r.organizeShortcuts).toBe(true)
    expect(r.organizePrograms).toBe(true)
  })

  it('坏 JSON 回落到默认，不抛错', () => {
    expect(parseRules('{oops').organizeFolders).toBe(true)
  })

  it('往返序列化保持一致', () => {
    const r = {
      ...DEFAULT_RULES,
      organizeFolders: false,
      excludeNames: ['x'],
      excludeExts: ['.log'],
      maxSizeMB: 512,
    }
    expect(parseRules(serializeRules(r))).toEqual(r)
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
    expect(toFtsQuery('  x  ')).toBe('"x"')
  })
})

describe('profileForCores', () => {
  it('低核数走保守配置', () => {
    expect(profileForCores(2, true).concurrency).toBeLessThanOrEqual(2)
  })
  it('高核数并发更高', () => {
    expect(profileForCores(16, true).concurrency).toBeGreaterThan(profileForCores(2, true).concurrency)
  })
  it('核数为 0 或负数时不崩', () => {
    expect(profileForCores(0, true).concurrency).toBeGreaterThanOrEqual(1)
  })
  it('关掉自动降载时用固定值', () => {
    expect(profileForCores(2, false).concurrency).toBe(4)
  })
})

describe('normalizeScope', () => {
  it('识别常见取值', () => {
    expect(normalizeScope('common').scope).toBe('common')
    expect(normalizeScope('full').scope).toBe('full')
    expect(normalizeScope('custom').scope).toBe('custom')
  })
  it('未知值当作自定义路径（历史值都可能是路径）', () => {
    const r = normalizeScope('乱写')
    expect(r.scope).toBe('custom')
    expect(r.customPaths).toBe('乱写')
  })
  it('空值回落 common', () => {
    expect(normalizeScope(null).scope).toBe('common')
  })
  it('单个盘符根回落 common（不再默认整盘）', () => {
    expect(normalizeScope('D:\\').scope).toBe('common')
  })
})

describe('parseLocations / serializeLocations', () => {
  it('往返一致', () => {
    const list = [
      { label: '工作', path: 'D:\\工作' },
      { label: '照片', path: 'E:\\照片' },
    ]
    expect(parseLocations(serializeLocations(list))).toEqual(list)
  })
  it('坏数据返回空数组', () => {
    expect(parseLocations('{bad')).toEqual([])
    expect(parseLocations(null)).toEqual([])
  })
})

describe('docCategory / groupByCategory', () => {
  it('办公文档认 pdf/docx/xlsx/pptx', () => {
    expect(docCategory('.pdf')).toBe('office')
    expect(docCategory('.docx')).toBe('office')
    expect(docCategory('.xlsx')).toBe('office')
    expect(docCategory('.pptx')).toBe('office')
  })
  it('快捷方式归软件，名字像游戏归游戏', () => {
    expect(docCategory('.lnk', '微信.lnk')).toBe('app')
    expect(docCategory('.lnk', 'Steam.lnk')).toBe('game')
  })
  it('图片、压缩包、其它', () => {
    expect(docCategory('.png')).toBe('image')
    expect(docCategory('.zip')).toBe('archive')
    expect(docCategory('.xyz')).toBe('other')
  })
  it('分组按固定顺序且不丢项', () => {
    const items = [
      { name: 'a.pdf', ext: '.pdf', path: 'a' },
      { name: 'b.png', ext: '.png', path: 'b' },
      { name: 'c.zip', ext: '.zip', path: 'c' },
    ] as never
    const groups = groupByCategory(items)
    expect(groups.reduce((n, g) => n + g.items.length, 0)).toBe(3)
    expect(groups[0]?.category).toBe('office')
  })
})
