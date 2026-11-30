/**
 * 设置页分组合理性
 *
 * 用户反馈：「感觉小窗的功能放索引有点奇怪，你得好好想一想这些分类问题！
 *            更加合理的排布我们设置的功能选项」
 *
 * 之前的问题：
 *  - 「桌面小窗」挂在外观下面（它是窗口功能，不是主题）
 *  - 「今日待办小面板」挂在收纳下面（它跟搬文件没关系）
 *  - 「备份收纳箱到桌面」挂在收纳下面（它属于存储/留底）
 *
 * 现在的分组（按「你看到什么 → 桌面上有什么 → 它怎么处理文件 → 它怎么扫盘 → 文件在哪」）：
 *  外观 / 小窗与待办 / 收纳 / 索引 / 存储与卸载 / 关于与致谢
 *
 * 判定：
 *  1 导航里有 6 个分区，顺序正确
 *  2 「小窗与待办」分区里同时有「桌面小窗」和「今日待办小面板」
 *  3 「桌面小窗」不再出现在外观分区
 *  4 「今日待办小面板」不再出现在收纳分区
 *  5 「修复桌面图标显示」仍在收纳（它确实是整理之后的问题）
 *  6 「备份收纳箱到桌面」已移到存储与卸载
 *  7 每个分区点进去都有内容（没有空分区）
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { check, finish } from './lib/check.mjs'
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
const page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)

// 进设置
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('button')).find((x) => (x.textContent ?? '').trim() === '设置')
  b?.click()
})
await page.waitForTimeout(1500)

const navLabels = await page.evaluate(() =>
  Array.from(document.querySelectorAll('aside button'))
    .map((b) => (b.textContent ?? '').replace(/\s+/g, ' ').trim())
    .filter((t) => t.length > 0 && !t.startsWith('浏览') && !t.startsWith('收纳') === false ? true : true)
    .filter((t) => /^(外观|小窗与待办|收纳|索引|存储与卸载|关于与致谢)/.test(t)),
)
console.log('[1] 导航:', JSON.stringify(navLabels))
const order = ['外观', '小窗与待办', '收纳', '索引', '存储与卸载', '关于与致谢']
check('导航有 6 个分区', navLabels.length === 6, JSON.stringify(navLabels))
check(
  '分区顺序合理（外观→小窗→收纳→索引→存储→关于）',
  order.every((name, i) => (navLabels[i] ?? '').startsWith(name)),
  JSON.stringify(navLabels),
)

/** 点某个分区，返回该页正文 */
const openSection = async (name) => {
  await page.evaluate((n) => {
    const b = Array.from(document.querySelectorAll('aside button')).find((x) => (x.textContent ?? '').includes(n))
    b?.click()
  }, name)
  await page.waitForTimeout(1000)
  return page.evaluate(() => {
    // 只读右侧内容区（aside 是左侧导航，里面有每个分区的描述文字）
    const aside = document.querySelector('aside')
    const clone = document.body.cloneNode(true)
    const a = clone.querySelector('aside')
    if (a) a.remove()
    void aside
    return (clone.textContent ?? '').replace(/\s+/g, ' ')
  })
}

const panelsBody = await openSection('小窗与待办')
console.log('[2] 小窗与待办:', panelsBody.slice(0, 200))
check('「小窗与待办」里有桌面小窗', panelsBody.includes('桌面小窗'), panelsBody.slice(0, 120))
check('「小窗与待办」里有今日待办小面板', panelsBody.includes('今日待办小面板'), panelsBody.slice(0, 120))

const appearanceBody = await openSection('外观')
check('外观里不再有「桌面小窗」', !appearanceBody.includes('桌面小窗'), appearanceBody.slice(0, 160))
check('外观里有主题', appearanceBody.includes('主题'), appearanceBody.slice(0, 120))

const organizeBody = await openSection('收纳')
check('收纳里不再有「今日待办小面板」', !organizeBody.includes('今日待办小面板'), organizeBody.slice(0, 160))
check('收纳里仍有「修复桌面图标显示」', organizeBody.includes('修复桌面图标显示'), organizeBody.slice(0, 200))
check('收纳里不再有「备份收纳箱到桌面」', !organizeBody.includes('备份收纳箱到桌面'), organizeBody.slice(0, 200))

const storageBody = await openSection('存储与卸载')
check('「备份收纳箱到桌面」移到了存储与卸载', storageBody.includes('备份收纳箱到桌面'), storageBody.slice(0, 200))

const indexBody = await openSection('索引')
check('索引里是扫盘相关（索引范围）', indexBody.includes('索引范围'), indexBody.slice(0, 160))
check('索引里不再有小窗功能', !indexBody.includes('桌面小窗') && !indexBody.includes('今日待办'), indexBody.slice(0, 200))

const aboutBody = await openSection('关于与致谢')
check('关于与致谢有内容', aboutBody.length > 50, String(aboutBody.length))

await app.close()
rmSync(desktop, { recursive: true, force: true })
check('测试数据已清理', !existsSync(desktop))

finish()
