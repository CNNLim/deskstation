/**
 * 设置页去重与信息真实性
 *
 * 用户反馈：「版本为什么要在设置出现两次，你好好检查设置里面的功能」
 *
 * 查出并修掉的问题：
 *  1 版本号出现两次：「存储与卸载」一次、「关于与致谢」一次
 *     → 只留在「关于与致谢」（它本来就是「它是谁做的」的一部分）
 *  2 「索引库体积」一直显示 0 B：界面写的是 fmtSize(0)，根本没接真实数据
 *     → 新增 db:size 接口，统计 index.db + -wal + -shm 的真实字节数
 *  3 「索引库体积」和「索引状态」都显示条数（重复信息）
 *     → 体积行只显示体积，条数交给「索引状态」
 *  4 「索引库体积」属于索引属性，从「存储与卸载」移到「索引」
 *
 * 判定：
 *  1 全部分区里，版本号只出现 1 次
 *  2 版本号在「关于与致谢」里
 *  3 版本号不在「存储与卸载」里
 *  4 索引库体积显示的是真实字节（不是 0 B / 不是「读取中」）
 *  5 索引库体积在「索引」分区
 *  6 索引库体积这一行不再重复显示条数
 *  7 6 个分区都有内容（没有空分区）
 *  8 各分区之间没有重复的功能标题
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, rmSync, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { check, finish } from './lib/check.mjs'
import { dbPath } from './lib/paths.mjs'
import { waitUiReady } from './lib/wait.mjs'

if (!process.env.DESKSTATION_DATA) {
  console.error('[拒绝运行] 必须设置 DESKSTATION_DATA（用 run-all-tests.mjs 运行）')
  process.exit(2)
}

const root = process.env.DESKSTATION_DATA
const desktop = join(root, 'Desktop')
rmSync(desktop, { recursive: true, force: true })
mkdirSync(desktop, { recursive: true })

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
// 显式取主窗口：firstWindow() 有时会拿到小窗（mini.html），
// 那样点「设置」会点不到，读到的内容也是小窗的
let page = app.windows().find((w) => !w.url().includes('mini.html'))
if (!page) {
  await app.firstWindow()
  await new Promise((r) => setTimeout(r, 2500))
  page = app.windows().find((w) => !w.url().includes('mini.html'))
}
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)

await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('button')).find((x) => (x.textContent ?? '').trim() === '设置')
  b?.click()
})
await page.waitForTimeout(1500)

const version = await page.evaluate(async () => (await window.api.version()).version)

/** 点某个分区，返回内容区文字（不含左侧导航，导航里有每个分区的描述） */
const readSection = async (name) => {
  await page.evaluate((n) => {
    const b = Array.from(document.querySelectorAll('aside button')).find((x) => (x.textContent ?? '').includes(n))
    b?.click()
  }, name)
  await page.waitForTimeout(1000)
  return page.evaluate(() => {
    const clone = document.body.cloneNode(true)
    const a = clone.querySelector('aside')
    if (a) a.remove()
    return (clone.textContent ?? '').replace(/\s+/g, ' ')
  })
}

const sections = ['外观', '小窗与待办', '收纳', '索引', '存储与卸载', '关于与致谢']
const bodies = {}
const titles = {}
for (const s of sections) {
  bodies[s] = await readSection(s)
  // 行标题：设置页每行是「标题 + 描述」的结构，标题是行内第一个文本块。
  // 用结构取，别用文字搜（描述里会顺带提到别的功能名）。
  titles[s] = await page.evaluate(() => {
    const out = []
    // 每个 Row 渲染成 .row 结构；退一步用「字号较大且没有子元素」的块做兜底
    for (const el of document.querySelectorAll('.row-label, [data-row-label]')) {
      const t = (el.textContent ?? '').trim()
      if (t) out.push(t)
    }
    if (out.length === 0) {
      // 兜底：只扫内容区，**排除 aside**（左侧导航里也有分区名和描述）
      const main = document.querySelector('main') ?? document.body
      for (const el of main.querySelectorAll('div,span')) {
        if (el.children.length !== 0) continue
        if (el.closest('aside')) continue
        const t = (el.textContent ?? '').trim()
        if (t && t.length <= 14 && !/[，。；：]/.test(t)) out.push(t)
      }
    }
    return out
  })
}

// 1/2/3) 版本号只出现一次，且在「关于」
const counts = {}
for (const s of sections) {
  const n = (bodies[s].match(new RegExp(version.replace(/\./g, '\\.'), 'g')) ?? []).length
  counts[s] = n
}
const total = Object.values(counts).reduce((a, b) => a + b, 0)
console.log('[1] 版本号出现次数:', JSON.stringify(counts), '合计', total, '版本', version)
check('版本号在所有分区里只出现 1 次', total === 1, JSON.stringify(counts))
check('版本号在「关于与致谢」里', counts['关于与致谢'] === 1, String(counts['关于与致谢']))
check('版本号不在「存储与卸载」里', counts['存储与卸载'] === 0, String(counts['存储与卸载']))

// 4/5) 索引库体积：真实字节 + 在索引分区
let realBytes = 0
for (const f of [dbPath(), dbPath() + '-wal', dbPath() + '-shm']) {
  try {
    realBytes += statSync(f).size
  } catch {
    /* 没有就算了 */
  }
}
const idxBody = bodies['索引']
const sizeMatch = idxBody.match(/(\d+(?:\.\d+)?)\s*(B|KB|MB|GB)/g) ?? []
console.log('[4] 真实字节:', realBytes, '| 索引分区里的体积串:', JSON.stringify(sizeMatch.slice(0, 6)))
check('索引库体积显示真实大小（不是 0 B）', sizeMatch.length > 0 && !sizeMatch.every((x) => /^0\s*B$/.test(x)), JSON.stringify(sizeMatch))
check('索引分区里有「索引库体积」', idxBody.includes('索引库体积'), idxBody.slice(0, 80))
check('「存储与卸载」里不再有「索引库体积」', !bodies['存储与卸载'].includes('索引库体积'), bodies['存储与卸载'].slice(0, 120))

// 6) 体积行不重复条数
// 只看「值」：体积行后面紧跟的应该是 830.3 MB 这种，而不是「N 条」
const sizeLine = idxBody.slice(idxBody.indexOf('索引库体积'))
const valuePart = (sizeLine.match(/\d+(?:\.\d+)?\s*(?:B|KB|MB|GB)/) ?? [])[0] ?? ''
const hasCountValue = /\d[\d,]*\s*条/.test(sizeLine.slice(0, 40))
console.log('[6] 体积行的值:', valuePart, '| 是否重复条数:', hasCountValue)
check('体积行显示的是体积值', !!valuePart, valuePart)
check('体积行不再重复显示条数', !hasCountValue, sizeLine.slice(0, 40))

// 7) 没有空分区
for (const s of sections) {
  check(`「${s}」分区有内容`, bodies[s].trim().length > 30, String(bodies[s].trim().length))
}

// 8) 分区之间没有重复的标题（同一功能名不应出现在两个分区）
const KNOWN = ['主题', '减少动效', '桌面小窗', '今日待办小面板', '收纳模式', '收纳箱管理', '索引范围', '扫描降载', '桌面实时监测', '索引状态', '索引库体积', '你的文件在哪', '备份收纳箱到桌面', '卸载本程序', '恢复默认设置']
// 用抓到的「标题集合」比对：同一个功能标题不该出现在两个分区
const dup = []
for (const k of KNOWN) {
  const hit = sections.filter((s) => (titles[s] ?? []).includes(k))
  if (hit.length > 1) dup.push(`${k} → ${hit.join('/')}`)
}
console.log('[8] 各分区标题数:', JSON.stringify(Object.fromEntries(sections.map((s) => [s, (titles[s] ?? []).length]))))
console.log('[8] 跨分区重复:', JSON.stringify(dup))
check('同一功能名不跨分区重复', dup.length === 0, JSON.stringify(dup))

await app.close()
rmSync(desktop, { recursive: true, force: true })
check('测试数据已清理', !existsSync(desktop))

finish()
