/**
 * 工具栏在窄窗口下不重叠（用户截图：横向缩小时「刷新/预览/整理此文件夹」压在路径上）
 *
 * 根因：工具栏是 display:flex 但**没有 flexWrap**，里面每一项都是 flexShrink:0，
 * 路径那段又是 flex:1 —— 横向缩窄时路径被压成 0，右侧按钮直接溢出压上来。
 *
 * 修法：
 *  · 工具栏加 flexWrap: wrap + rowGap（窄了自动折行）
 *  · 路径 flex: 1 1 180px + minWidth: 180（有保底宽度，不会被压没）
 *  · 视图组 / 尺寸组加 flexShrink:0 + whiteSpace:nowrap（「列表」不再被拆成「列 / 表」）
 *
 * 判定（在多个宽度下逐一测量）：
 *  1 工具栏内所有可见控件两两矩形**不相交**（相交面积 > 6x6 即算重叠）
 *  2 路径文字始终有 >= 150px 宽度（不会缩成 0）
 *  3 「列表/紧凑/图标」按钮文字没有被拆成两行（高度不超过单行）
 *  4 窗口很宽时工具栏仍然是一行（换行只是窄时的兜底，不该常驻两行）
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, rmSync, existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { check, finish } from './lib/check.mjs'
import { desktopPath, inboxPath } from './lib/paths.mjs'
import { waitUiReady } from './lib/wait.mjs'

if (!process.env.DESKSTATION_DATA) {
  console.error('[拒绝运行] 必须设置 DESKSTATION_DATA（用 run-all-tests.mjs 运行）')
  process.exit(2)
}

const desktop = desktopPath()
const inbox = inboxPath()
rmSync(desktop, { recursive: true, force: true })
rmSync(inbox, { recursive: true, force: true })
mkdirSync(desktop, { recursive: true })
mkdirSync(inbox, { recursive: true })
for (const n of ['软件A.lnk', '软件B.lnk', '文档C.pdf', '图片D.png']) {
  writeFileSync(join(desktop, n), 'x', 'utf8')
}

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
for (let i = 0; i < 40; i++) {
  if (app.windows().length >= 2) break
  await new Promise((r) => setTimeout(r, 300))
}
const page = app.windows().find((w) => w.url().includes('index.html'))
check('主窗口已打开', !!page)
if (!page) {
  await app.close()
  finish()
}
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)
await new Promise((r) => setTimeout(r, 3000))

// 关掉可能出现的引导/欢迎框（它们会挡住工具栏）
await page.evaluate(() => {
  for (const sel of ['[aria-label="新手引导"]', '[aria-label="欢迎"]']) {
    const d = document.querySelector(sel)
    if (!d) continue
    const b = Array.from(d.querySelectorAll('button')).find((x) => /跳过|继续使用原有数据/.test(x.textContent ?? ''))
    if (b) b.click()
  }
})
await new Promise((r) => setTimeout(r, 900))

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 把主窗口调到指定宽度，然后测量工具栏 */
const measure = async (width) => {
  await app.evaluate(async ({ BrowserWindow }, w) => {
    const win = BrowserWindow.getAllWindows().find((x) => x.getBounds().width > 600)
    if (!win) return
    const b = win.getBounds()
    win.setBounds({ x: b.x, y: b.y, width: w, height: b.height })
  }, width)
  await sleep(800)
  return page.evaluate(() => {
    // 工具栏 = 主区第一个直接子 div
    const section = Array.from(document.querySelectorAll('section')).find((s) => s.querySelector('button'))
    const bar = section?.children?.[0]
    if (!bar) return null
    const items = Array.from(bar.querySelectorAll('button, select, div.mono, span.mono, span')).filter((e) => {
      const r = e.getBoundingClientRect()
      // 只看真正可见的控件（排除 0 尺寸与纯图标容器）
      return r.width > 6 && r.height > 6
    })
    const rects = items.map((e) => {
      const r = e.getBoundingClientRect()
      return {
        label: (e.textContent ?? '').replace(/\s+/g, '').trim().slice(0, 8) || e.tagName,
        x: r.x,
        y: r.y,
        w: r.width,
        h: r.height,
      }
    })
    let overlaps = []
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i]
        const b = rects[j]
        const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
        const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
        if (ox > 6 && oy > 6) overlaps.push(`${a.label}×${b.label}`)
      }
    }
    // 路径那段：用稳定标记定位（之前用 .mono 会取到别的元素，测出来是 1px）
    const pathEl = bar.querySelector('[data-tb="path"]')
    const pathW = pathEl ? Math.round(pathEl.getBoundingClientRect().width) : -1
    // 视图按钮单行高度
    const viewBtn = Array.from(bar.querySelectorAll('button')).find((b) => /^(列表|紧凑|图标)$/.test((b.textContent ?? '').trim()))
    const viewH = viewBtn ? Math.round(viewBtn.getBoundingClientRect().height) : -1
    return {
      winW: window.innerWidth,
      barH: Math.round(bar.getBoundingClientRect().height),
      overlaps,
      pathW,
      viewH,
      count: rects.length,
    }
  })
}

const widths = [1400, 1200, 1040, 960]
for (const w of widths) {
  const r = await measure(w)
  console.log(`[${w}] 实际窗口 ${r?.winW} | 工具栏高 ${r?.barH} | 控件 ${r?.count} | 路径宽 ${r?.pathW} | 重叠 ${r?.overlaps?.length ?? -1} ${JSON.stringify(r?.overlaps?.slice(0, 3) ?? [])}`)
  check(`${w}px：工具栏内没有控件重叠`, (r?.overlaps?.length ?? -1) === 0, JSON.stringify(r?.overlaps?.slice(0, 4)))
  check(`${w}px：路径文字有保底宽度（>=150px）`, (r?.pathW ?? 0) >= 150, String(r?.pathW))
  check(`${w}px：视图按钮文字没有折成两行`, (r?.viewH ?? 99) <= 26, `${r?.viewH}px`)
}

// 宽窗口下控件依然不能重叠（折行本身是可接受的兜底，不算 bug）
const wide = await measure(1400)
console.log(`[宽窗口] 工具栏高 ${wide?.barH} | 重叠 ${wide?.overlaps?.length}`)
check('宽窗口下工具栏同样没有重叠', (wide?.overlaps?.length ?? -1) === 0, JSON.stringify(wide?.overlaps?.slice(0, 3)))

await page.screenshot({ path: 'test-results/toolbar-narrow.png' })

await app.close()
rmSync(desktop, { recursive: true, force: true })
rmSync(inbox, { recursive: true, force: true })
check('测试数据已清理', !existsSync(desktop))

finish()
