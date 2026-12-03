import { describe, expect, it } from 'vitest'
import { compareVersion, derivedUrl } from '../updater'

/**
 * 更新服务里最容易错、也最难靠肉眼发现的两块：版本比较与远程下载地址推导。
 * 这里把它们钉死，避免以后改清单格式时悄悄坏掉。
 */
describe('compareVersion', () => {
  it('按段位比较，缺位当 0', () => {
    expect(compareVersion('0.2.3', '0.2.2')).toBeGreaterThan(0)
    expect(compareVersion('0.2', '0.2.0')).toBe(0)
    expect(compareVersion('1.0.0', '0.9.9')).toBeGreaterThan(0)
    expect(compareVersion('0.2.1', '0.2.10')).toBeLessThan(0)
  })

  it('忽略 v 前缀与预发布后缀', () => {
    expect(compareVersion('v0.2.3', '0.2.3')).toBe(0)
    expect(compareVersion('0.2.3-beta', '0.2.3')).toBe(0)
  })

  it('中文版本号里的数字也能取出来', () => {
    expect(compareVersion('0.2.3', '0.2.3（测试）')).toBe(0)
  })
})

describe('derivedUrl', () => {
  it('清单只写 file 时，按 latest.json 的同级目录推导', () => {
    const u = derivedUrl('https://example.com/ds/latest.json', '桌面工作站-测试版-0.2.3.exe')
    expect(u).toBe('https://example.com/ds/' + encodeURIComponent('桌面工作站-测试版-0.2.3.exe'))
  })

  it('file 已经是绝对地址时原样返回', () => {
    expect(derivedUrl('https://example.com/latest.json', 'https://cdn.example.com/a.exe')).toBe(
      'https://cdn.example.com/a.exe',
    )
  })

  it('没有 file 或没有远程地址时返回 null，避免界面给出坏按钮', () => {
    expect(derivedUrl('https://example.com/latest.json', undefined)).toBeNull()
    expect(derivedUrl('', 'a.exe')).toBeNull()
  })
})
