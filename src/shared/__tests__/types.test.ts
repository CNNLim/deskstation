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
} from '../types'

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

describe('profileForCores（弱机器不卡的具体保障）', () => {
  it('2 核：最轻档，并发 1、批量 300、停顿 40ms', () => {
    expect(profileForCores(2, true)).toEqual({ concurrency: 1, batchSize: 300, yieldMs: 40 })
  })

  it('4 核：并发 2、批量 600、停顿 20ms', () => {
    expect(profileForCores(4, true)).toEqual({ concurrency: 2, batchSize: 600, yieldMs: 20 })
  })

  it('核数越少，并发越小、停顿越长', () => {
    const a = profileForCores(2, true)
    const b = profileForCores(4, true)
    const c = profileForCores(8, true)
    const d = profileForCores(16, true)
    expect(a.concurrency).toBeLessThanOrEqual(b.concurrency)
    expect(b.concurrency).toBeLessThanOrEqual(c.concurrency)
    expect(c.concurrency).toBeLessThanOrEqual(d.concurrency)
    expect(a.yieldMs).toBeGreaterThan(b.yieldMs)
    expect(b.yieldMs).toBeGreaterThan(c.yieldMs)
  })

  it('强机器封顶并发 4，不无限加', () => {
    expect(profileForCores(64, true).concurrency).toBe(4)
  })

  it('关闭降载时全速：不停顿', () => {
    expect(profileForCores(2, false)).toEqual({ concurrency: 4, batchSize: 2000, yieldMs: 0 })
  })

  it('核数非法时回退到保守值', () => {
    expect(profileForCores(0, true)).toEqual(profileForCores(4, true))
    expect(profileForCores(NaN, true)).toEqual(profileForCores(4, true))
  })
})

describe('normalizeScope（旧版本设置迁移）', () => {
  it('新值原样通过', () => {
    expect(normalizeScope('common')).toEqual({ scope: 'common' })
    expect(normalizeScope('full')).toEqual({ scope: 'full' })
    expect(normalizeScope('custom')).toEqual({ scope: 'custom' })
  })

  it('旧默认值 C:\\ 迁移为新默认「常用目录」，不再默认整盘', () => {
    expect(normalizeScope('C:\\')).toEqual({ scope: 'common' })
    expect(normalizeScope('c:')).toEqual({ scope: 'common' })
  })

  it('其他历史路径当作自定义路径保留下来，不丢用户设置', () => {
    expect(normalizeScope('D:\\工作')).toEqual({ scope: 'custom', customPaths: 'D:\\工作' })
    expect(normalizeScope('C:\\File;D:\\lab')).toEqual({
      scope: 'custom',
      customPaths: 'C:\\File;D:\\lab',
    })
  })

  it('空值走默认', () => {
    expect(normalizeScope(null)).toEqual({ scope: 'common' })
    expect(normalizeScope('')).toEqual({ scope: 'common' })
  })
})

describe('收纳分类', () => {
  it('办公文档：PDF / Word / Excel / PPT 都归到 office', () => {
    expect(docCategory('.pdf')).toBe('office')
    expect(docCategory('.docx')).toBe('office')
    expect(docCategory('.xlsx')).toBe('office')
    expect(docCategory('.pptx')).toBe('office')
    expect(docCategory('.csv')).toBe('office')
  })

  it('图片 / 压缩包 / 未知类型', () => {
    expect(docCategory('.png')).toBe('image')
    expect(docCategory('.zip')).toBe('archive')
    expect(docCategory('.weird')).toBe('other')
  })

  it('普通快捷方式算软件', () => {
    expect(docCategory('.lnk', 'DeskStation.lnk', 'C:\\App\\DeskStation.exe')).toBe('app')
    expect(docCategory('.exe')).toBe('app')
  })

  it('名字或目标像游戏的算游戏', () => {
    expect(docCategory('.lnk', 'Steam.lnk', 'C:\\Program Files\\Steam\\steam.exe')).toBe('game')
    expect(docCategory('.lnk', '原神.lnk', '')).toBe('game')
    expect(docCategory('.lnk', 'xxx.lnk', 'D:\\Games\\foo\\foo.exe')).toBe('game')
  })

  it('分组顺序固定，空组不返回', () => {
    const items = [
      { ext: '.zip', isDir: false, name: 'a.zip' },
      { ext: '.pdf', isDir: false, name: 'b.pdf' },
      { ext: '.lnk', isDir: false, name: 'c.lnk', target: 'C:\\x.exe' },
      { ext: '.lnk', isDir: false, name: 'Steam.lnk', target: '' },
      { ext: '', isDir: true, name: 'dir' },
    ]
    const groups = groupByCategory(items)
    expect(groups.map((g) => g.category)).toEqual(['office', 'app', 'game', 'archive', 'other'])
    expect(groups[0]!.items).toHaveLength(1)
    expect(groups.find((g) => g.category === 'game')!.items[0]!.name).toBe('Steam.lnk')
  })
})

describe('左栏自定义位置（序列化 / 反序列化）', () => {
  it('可往返', () => {
    const list = [
      { label: '下载', path: 'C:\\Users\\u\\Downloads' },
      { label: '文献库', path: 'C:\\File' },
    ]
    expect(parseLocations(serializeLocations(list))).toEqual(list)
  })

  it('空值返回空数组，不抛错', () => {
    expect(parseLocations('')).toEqual([])
    expect(parseLocations(null)).toEqual([])
    expect(parseLocations(undefined)).toEqual([])
  })

  it('坏 JSON 不抛错，返回空数组（否则左栏会整块崩）', () => {
    expect(parseLocations('{不是数组')).toEqual([])
    expect(parseLocations('{"a":1}')).toEqual([])
  })

  it('丢掉没有 path 的脏数据，label 缺失时用 path 顶上', () => {
    const raw = JSON.stringify([{ path: 'C:\\a' }, { label: 'x' }, { path: '' }, null])
    expect(parseLocations(raw)).toEqual([{ label: 'C:\\a', path: 'C:\\a' }])
  })
})
