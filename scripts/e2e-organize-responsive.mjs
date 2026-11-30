/**
 * 收纳页顶栏的响应式布局
 *
 * 用户反馈（附截图，红框标出整条工具栏）：
 *   「缩小界面这里显示好满，好难看啊，你好好调整优化这个页面」
 *
 * 原来是一条 flex 单行，把标题、计数、方向提示、排序、
 * 全选/全不选/反选/刷新、整理按钮全挤在一起。
 * 窗口一窄就全糊：标题被拆成两行、计数换行、
 * 提示截成「勾选 → 整…」、纯图标按钮被压成一条竖线。
 *
 * 改法：
 *  - 顶栏允许换行（flexWrap + rowGap），左边只放「标题 + 计数」
 *  - 操作区整体右对齐，窄了就整块掉到第二行，而不是把每个按钮压扁
 *  - 去掉冗余的「勾选 → 整理」提示（主按钮已经写着「整理勾选的 N 个」）
 *  - .btn--icon 加 flex-shrink: 0，纯图标按钮不再被压扁（全局修复）
 *
 * 判定（1280 / 1100 / 960 三种宽度）：
 *  1 标题始终单行（高度 < 22px，不会被拆成两行）
 *  2 没有按钮超出顶栏右边界
 *  3 没有按钮被压扁（宽度 >= 20px）
 *  4 按钮不互相重叠
 *  5 顶栏高度在窄窗口下变大（说明是换行而不是硬挤）
 *  6 「整理勾选的」主按钮始终可见可点
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, rmSync, existsSync, writeFileSync } from 'node:fs'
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
// 造几个不同类别的文件，让收纳页有内容
for (const n of ['报告.docx', '照片.jpg', '安装包.exe', '音乐.mp3', '数据.xlsx', '说明.txt']) {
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
await page.waitForTimeout(1500)

// 切到收纳页
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('button')).find((x) => (x.textContent ?? '').trim() === '收纳')
  b?.click()
})
await page.waitForTimeout(2000)

const setSize = async (w, h) => {
  await app.evaluate(
    ({ BrowserWindow }, s) => {
      const win = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('index.html'))
      if (win) win.setSize(s.w, s.h)
    },
    { w, h },
  )
  await page.waitForTimeout(1000)
}

const measure = () =>
  page.evaluate(() => {
    const hs = Array.from(document.querySelectorAll('header')).filter((e) => (e.textContent ?? '').includes('里现在有什么'))
    const h = hs[0]
    if (!h) return null
    const r = h.getBoundingClientRect()
    const btns = Array.from(h.querySelectorAll('button'))
    const rects = btns.map((b) => {
      const br = b.getBoundingClientRect()
      return { x: Math.round(br.x), y: Math.round(br.y), w: Math.round(br.width), h: Math.round(br.height) }
    })
    const title = h.querySelector('strong')
    const overflow = rects.filter((b) => b.x + b.w > Math.round(r.right) + 1).length
    const squashed = rects.filter((b) => b.w > 0 && b.w < 20).length
    // 两两重叠检查
    let overlap = 0
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i]
        const b = rects[j]
        if (a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y) overlap++
      }
    }
    const primary = btns.find((b) => (b.textContent ?? '').includes('整理勾选的'))
    return {
      win: window.innerWidth,
      headerH: Math.round(r.height),
      titleH: Math.round(title?.getBoundingClientRect().height ?? 0),
      btnCount: rects.length,
      overflow,
      squashed,
      overlap,
      hasPrimary: !!primary,
      primaryVisible: primary
        ? (() => {
            const pr = primary.getBoundingClientRect()
            return pr.width > 40 && pr.x + pr.width <= Math.round(r.right) + 1
          })()
        : false,
    }
  })

const sizes = [
  { w: 1280, h: 820 },
  { w: 1100, h: 740 },
  { w: 960, h: 660 },
]
const results = []
for (const s of sizes) {
  await setSize(s.w, s.h)
  const m = await measure()
  results.push(m)
  console.log(`[${s.w}]`, JSON.stringify(m))
  check(`[${s.w}] 顶栏量到了`, !!m)
  if (!m) continue
  check(`[${s.w}] 标题单行（没被拆两行）`, m.titleH > 0 && m.titleH < 22, `titleH=${m.titleH}`)
  check(`[${s.w}] 没有按钮超出右边界`, m.overflow === 0, `overflow=${m.overflow}`)
  check(`[${s.w}] 没有按钮被压扁`, m.squashed === 0, `squashed=${m.squashed}`)
  check(`[${s.w}] 按钮不互相重叠`, m.overlap === 0, `overlap=${m.overlap}`)
  check(`[${s.w}] 整理主按钮在且可见`, m.hasPrimary && m.primaryVisible, JSON.stringify({ has: m.hasPrimary, vis: m.primaryVisible }))
}

// 5) 窄窗口下顶栏变高（换行而不是硬挤）
check(
  '窄窗口下顶栏变高（说明是换行，不是硬挤）',
  results[2].headerH > results[0].headerH,
  `${results[0].headerH} → ${results[2].headerH}`,
)

// 点一下全选，确认窄窗口下按钮真的能点
await page.evaluate(() => {
  const hs = Array.from(document.querySelectorAll('header')).filter((e) => (e.textContent ?? '').includes('里现在有什么'))
  const btn = Array.from(hs[0]?.querySelectorAll('button') ?? []).find((b) => (b.textContent ?? '').trim() === '全选')
  if (btn) btn.click()
})
await page.waitForTimeout(900)
const picked = await page.evaluate(() => {
  const hs = Array.from(document.querySelectorAll('header')).filter((e) => (e.textContent ?? '').includes('里现在有什么'))
  return (hs[0]?.textContent ?? '').replace(/\s+/g, ' ')
})
console.log('[点击后]', picked.slice(0, 90))
check('窄窗口下「全选」按钮真的能点', /已勾选 [1-9]/.test(picked), picked.slice(0, 90))

await app.close()
rmSync(desktop, { recursive: true, force: true })
check('测试数据已清理', !existsSync(desktop))

finish()
