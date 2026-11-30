/**
 * 顶栏搜索框居中
 *
 * 用户反馈（附截图，红框标出）：「而且我们主界面这搜索框为什么不居中呢！你好好调整这里」
 *
 * 原因：搜索框原来排在「桌面工作站 + 三个页签」后面的 flex 流里，
 * 左边内容把它整体推到了偏左的位置（窗口 1280 宽时，框中心在 433，而窗口中心是 640）。
 * 改成相对顶栏绝对定位 + translateX(-50%)，左右内容多宽都不影响它居中。
 *
 * 判定：
 *  1 搜索框水平中心与窗口中心重合（容差 2px）
 *  2 不与左侧页签重叠
 *  3 不与右侧状态胶囊重叠
 *  4 窗口缩到最小宽度（960）时仍然居中且不重叠
 *  5 输入文字后位置不变（不会被内容挤走）
 *  6 窗口拉宽到 1600 时仍然居中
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
await page.waitForTimeout(1200)

/** 量一次布局 */
const measure = () =>
  page.evaluate(() => {
    const inp = document.querySelector('input[placeholder*="搜文件"]')
    const nav = document.querySelector('header nav')
    const header = document.querySelector('header')
    // 状态胶囊是顶栏里最后一个 div 子节点（前面是弹簧）
    const kids = Array.from(header?.children ?? [])
    const pill = kids[kids.length - 1]
    const r = inp?.getBoundingClientRect()
    const nr = nav?.getBoundingClientRect()
    const pr = pill?.getBoundingClientRect()
    return {
      win: window.innerWidth,
      center: r ? Math.round(r.x + r.width / 2) : null,
      winCenter: Math.round(window.innerWidth / 2),
      left: r ? Math.round(r.left) : null,
      right: r ? Math.round(r.right) : null,
      navRight: nr ? Math.round(nr.right) : null,
      pillLeft: pr ? Math.round(pr.left) : null,
    }
  })

const setSize = async (w, h) => {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      const win = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('index.html'))
      if (win) win.setSize(size.w, size.h)
    },
    { w, h },
  )
  await page.waitForTimeout(900)
}

// 1/2/3) 默认尺寸
const m1 = await measure()
console.log('[1] 默认尺寸:', JSON.stringify(m1))
check('搜索框水平居中（容差 2px）', Math.abs(m1.center - m1.winCenter) <= 2, `框中心 ${m1.center} vs 窗口中心 ${m1.winCenter}`)
check('不与左侧页签重叠', m1.left > m1.navRight, `框左 ${m1.left} vs 页签右 ${m1.navRight}`)
check('不与右侧状态胶囊重叠', m1.pillLeft == null || m1.right < m1.pillLeft, `框右 ${m1.right} vs 胶囊左 ${m1.pillLeft}`)

// 4) 最小宽度
await setSize(960, 700)
const m2 = await measure()
console.log('[4] 最小宽度 960:', JSON.stringify(m2))
check('最小宽度下仍居中（容差 2px）', Math.abs(m2.center - m2.winCenter) <= 2, `框中心 ${m2.center} vs ${m2.winCenter}`)
check('最小宽度下不与页签重叠', m2.left > m2.navRight, `框左 ${m2.left} vs 页签右 ${m2.navRight}`)
check('最小宽度下不与胶囊重叠', m2.pillLeft == null || m2.right < m2.pillLeft, `框右 ${m2.right} vs 胶囊左 ${m2.pillLeft}`)

// 6) 拉宽
await setSize(1600, 820)
const m3 = await measure()
console.log('[6] 宽 1600:', JSON.stringify(m3))
check('窗口拉宽后仍居中（容差 2px）', Math.abs(m3.center - m3.winCenter) <= 2, `框中心 ${m3.center} vs ${m3.winCenter}`)

// 5) 输入文字后位置不变
await setSize(1280, 820)
const before = await measure()
await page.locator('input[placeholder*="搜文件"]').fill('一个很长很长的搜索关键词用来测试布局不会被挤走')
await page.waitForTimeout(700)
const after = await measure()
console.log('[5] 输入前后:', JSON.stringify(before), '→', JSON.stringify(after))
check(
  '输入文字后位置不变',
  Math.abs(after.center - before.center) <= 1,
  `${before.center} → ${after.center}`,
)
check('输入文字后仍居中', Math.abs(after.center - after.winCenter) <= 2, `${after.center} vs ${after.winCenter}`)

await app.close()
rmSync(desktop, { recursive: true, force: true })
check('测试数据已清理', !existsSync(desktop))

finish()
