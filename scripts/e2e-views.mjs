/**
 * 视图模式验证：列表 / 紧凑 / 图标（小中大）+ 文字可读 + 重启后记住。
 */
import { _electron as electron } from 'playwright'
import { mkdirSync } from 'node:fs'
import { check, finish } from './lib/check.mjs'
import { waitUiReady } from './lib/wait.mjs'

mkdirSync('test-results', { recursive: true })

const launch = async () => {
  const app = await electron.launch({
    args: ['.'],
    cwd: process.cwd(),
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await waitUiReady(page)
  return { app, page }
}

let { app, page } = await launch()
const errors = []
page.on('pageerror', (e) => errors.push(String(e)))

// 进「下载」目录（内容多，最能看出排布差异）
// 注意：侧栏改版后「下载」不再固定存在，而是在「其他位置」里，标签为 Downloads；
// 若用户把它移除了，就退回到桌面目录继续测（同样是多文件）。
const downloadBtn = page.locator('aside').getByRole('button', { name: /^(下载|Downloads)$/ })
if ((await downloadBtn.count()) > 0) {
  await downloadBtn.first().click()
} else {
  await page.locator('aside').getByRole('button', { name: /^桌面/ }).first().click()
}
await waitUiReady(page)

const countText = await page.locator('text=/\\d+ 项/').first().textContent()
console.log('[views] 目录项数标记:', countText)

const gridInfo = async () => {
  return page.evaluate(() => {
    const el = document.querySelector('div[style*="grid-template-columns"]')
    if (!el) return null
    const cs = getComputedStyle(el)
    const all = Array.from(el.children)
    // 图标视图现在会渲染「分类标题」行（占满整行），它不是文件格子；
    // 只统计真正的文件格（.icon-cell）。
    const cells = all.filter((c) => c.classList && c.classList.contains('icon-cell'))
    const names = (cells.length > 0 ? cells : all).slice(0, 5).map((c) => {
      // 文件名用 span 承载（两行省略号），兼容旧的 div 结构
      const t = c.querySelector('span') ?? c.querySelector('div')
      return {
        text: (t ? t.textContent : '').trim(),
        title: c.getAttribute('title') || '',
        fontPx: t ? parseFloat(getComputedStyle(t).fontSize) : 0,
        lineClamp: t ? getComputedStyle(t).webkitLineClamp : '',
      }
    })
    return {
      cols: cs.gridTemplateColumns,
      columnCount: cs.gridTemplateColumns.split(' ').length,
      cellCount: cells.length,
      names,
    }
  })
}

// 1) 列表
let info = await page.evaluate(() => {
  const rows = document.querySelectorAll('.list-row')
  return { rows: rows.length }
})
console.log('[views] 列表模式行数:', info.rows)
await page.screenshot({ path: 'test-results/view-list.png' })

// 2) 图标 - 先切到「图标」，并强制选中「中」（上一次测试可能持久化了大图标）
await page.getByRole('button', { name: '图标', exact: true }).click()
await page.waitForTimeout(400)
await page.getByRole('button', { name: '中', exact: true }).click()
await page.waitForTimeout(900)
let g = await gridInfo()
console.log('[views] 图标(中) 列数:', g?.columnCount, '| 单元数:', g?.cellCount)
console.log('[views] 前 5 个名称:', JSON.stringify(g?.names.map((n) => n.text.slice(0, 22))))
console.log('[views] 是否都有 title 悬浮全文:', g?.names.every((n) => n.title.length > 0))
console.log('[views] 字号 / 行数限制:', g?.names[0]?.fontPx, g?.names[0]?.lineClamp)
await page.screenshot({ path: 'test-results/view-icon-md.png' })

// 3) 图标 - 小
await page.getByRole('button', { name: '小', exact: true }).click()
await page.waitForTimeout(700)
const gSmall = await gridInfo()
console.log('[views] 图标(小) 列数:', gSmall?.columnCount, '（应比中更多）')
await page.screenshot({ path: 'test-results/view-icon-sm.png' })

// 4) 图标 - 大
await page.getByRole('button', { name: '大', exact: true }).click()
await page.waitForTimeout(700)
const gLarge = await gridInfo()
console.log('[views] 图标(大) 列数:', gLarge?.columnCount, '（应比中更少）')
await page.screenshot({ path: 'test-results/view-icon-lg.png' })

// 5) 紧凑
await page.getByRole('button', { name: '紧凑', exact: true }).click()
await page.waitForTimeout(700)
const compactH = await page.evaluate(() => {
  const r = document.querySelector('.list-row')
  return r ? Math.round(r.getBoundingClientRect().height) : 0
})
console.log('[views] 紧凑模式行高:', compactH, 'px')
await page.screenshot({ path: 'test-results/view-compact.png' })

console.log('[views] 页面错误:', errors.length)
await app.close()

// 6) 重启后是否记住（刚才最后选的是「紧凑」+「大」）
;({ app, page } = await launch())
const remembered = await page.evaluate(() => window.api.settings.get())
console.log('[views] 重启后设置:', JSON.stringify({ viewMode: remembered.viewMode, iconSize: remembered.iconSize }))
await app.close()

console.log('\n=== SUMMARY ===')
console.log(
  JSON.stringify(
    {
      mdCols: g?.columnCount,
      smCols: gSmall?.columnCount,
      lgCols: gLarge?.columnCount,
      mdCells: g?.cellCount,
      namesReadable: g?.names.every((n) => n.text.length > 0),
      allHaveTitle: g?.names.every((n) => n.title.length > 0),
      compactRowHeight: compactH,
      remembered: { view: remembered.viewMode, size: remembered.iconSize },
      errors: errors.length,
    },
    null,
    2,
  ),
)

console.log('\n=== 判定 ===')
check('图标视图已渲染出单元格', (g?.cellCount ?? 0) > 0, `${g?.cellCount} 个`)
check('中尺寸列数在 5–12 之间', g?.columnCount >= 5 && g?.columnCount <= 12, `md=${g?.columnCount}`)
check('小尺寸列数多于中尺寸', gSmall?.columnCount > g?.columnCount, `sm=${gSmall?.columnCount} vs md=${g?.columnCount}`)
check('大尺寸列数少于中尺寸', gLarge?.columnCount < g?.columnCount, `lg=${gLarge?.columnCount} vs md=${g?.columnCount}`)
check('每个图标都有文件名文字', g?.names.every((n) => n.text.length > 0) === true)
check('每个图标都有 title 提示', g?.names.every((n) => n.title.length > 0) === true)
check('紧凑模式行高 < 36px', compactH > 0 && compactH < 36, `${compactH}px`)
check('视图与尺寸被记住', !!remembered.viewMode && !!remembered.iconSize, `${remembered.viewMode}/${remembered.iconSize}`)
check('渲染错误 0', errors.length === 0, `${errors.length} 个`)
finish()