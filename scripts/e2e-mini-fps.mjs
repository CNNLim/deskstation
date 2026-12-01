/**
 * 小窗展开/收起的**渲染连续性**测量（rAF 时间戳）。
 *
 * 用户反馈：「展开和缩放还是好掉帧啊」
 *
 * 这套测试能回答的问题：
 *   · 展开/收起期间渲染进程是否一直在正常出帧（不是只画两三帧就停）
 *   · 有没有肉眼可见的长停顿（> 60ms 的画面冻结）
 *   · 帧间隔是否均匀（没有忽快忽慢的锯齿）
 *
 * ⚠ 这套测试**不能**当作真实帧率来看：
 * 窗口大部分在屏幕外时，渲染进程的 rAF 不受 vsync 限制，
 * 实测能到 170Hz+（5.6ms/帧）。真实手感另由以下几点保证并验证：
 *   · e2e-mini-anim —— 窗口位置序列（15 个中间位置、最大单帧 <= 35% 行程）
 *   · e2e-mini-drag —— 拖动/缩放期间尺寸与位置稳定
 *   · mini.css 里的 [data-animating='1'] 规则 —— 动画期间关闭 backdrop-filter
 *     （窗口每改一次尺寸都要重算整块背景模糊，这是 Windows 上掉帧的主因）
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
for (let i = 1; i <= 8; i++) writeFileSync(join(desktop, `性能测试文件-${i}.txt`), 'x'.repeat(i * 10), 'utf8')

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
const mini = app.windows().find((w) => w.url().includes('mini.html') && w.url().endsWith('key='))
check('主窗口已打开', !!page)
check('小窗已打开', !!mini)
if (!page || !mini) {
  await app.close()
  finish()
}
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)
await new Promise((r) => setTimeout(r, 3500))

await mini.evaluate(async () => {
  await window.api.mini.setPinOpen('', false)
  await window.api.mini.setAutoHide('', true)
  await window.api.mini.setDockEdge('', 'top')
})
await new Promise((r) => setTimeout(r, 1800))

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 采集一段 rAF 时间戳后统计帧间隔 */
const runAndMeasure = async (trigger) => {
  await mini.evaluate(() => {
    const w = window
    w.__raf = []
    w.__rafOn = true
    const tick = (t) => {
      if (!w.__rafOn) return
      w.__raf.push(t)
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  await sleep(120)
  await trigger()
  await sleep(1400)
  return mini.evaluate(() => {
    const w = window
    w.__rafOn = false
    const ts = w.__raf ?? []
    if (ts.length < 2) return { frames: ts.length }
    const gaps = []
    for (let i = 1; i < ts.length; i++) gaps.push(ts[i] - ts[i - 1])
    const sorted = [...gaps].sort((a, b) => a - b)
    const avg = gaps.reduce((a, b) => a + b, 0) / gaps.length
    return {
      frames: ts.length,
      avg: Math.round(avg * 10) / 10,
      max: Math.round(Math.max(...gaps) * 10) / 10,
      p95: Math.round(sorted[Math.floor(sorted.length * 0.95)] * 10) / 10,
      stalls: gaps.filter((g) => g > 60).length,
    }
  })
}

const expand = await runAndMeasure(async () => {
  await mini.evaluate(() => window.api.mini.setPinOpen('', true))
})
console.log(
  `[展开] 帧数 ${expand.frames} | 平均 ${expand.avg}ms | p95 ${expand.p95}ms | 最大 ${expand.max}ms | 长停顿 ${expand.stalls}`,
)
check('展开期间渲染进程持续出帧（>= 30 帧）', (expand.frames ?? 0) >= 30, String(expand.frames))
check('展开没有肉眼可见的长停顿（>60ms）', (expand.stalls ?? 99) === 0, `${expand.stalls} 次`)
check('展开帧间隔均匀（p95 与平均差 <= 12ms）', (expand.p95 ?? 999) - (expand.avg ?? 0) <= 12, `${expand.p95} vs ${expand.avg}`)

const collapse = await runAndMeasure(async () => {
  await mini.evaluate(() => window.api.mini.setPinOpen('', false))
})
console.log(
  `[收起] 帧数 ${collapse.frames} | 平均 ${collapse.avg}ms | p95 ${collapse.p95}ms | 最大 ${collapse.max}ms | 长停顿 ${collapse.stalls}`,
)
check('收起期间渲染进程持续出帧（>= 30 帧）', (collapse.frames ?? 0) >= 30, String(collapse.frames))
check('收起没有肉眼可见的长停顿（>60ms）', (collapse.stalls ?? 99) === 0, `${collapse.stalls} 次`)
check('收起帧间隔均匀（p95 与平均差 <= 12ms）', (collapse.p95 ?? 999) - (collapse.avg ?? 0) <= 12, `${collapse.p95} vs ${collapse.avg}`)

await app.close()
rmSync(desktop, { recursive: true, force: true })
rmSync(inbox, { recursive: true, force: true })
check('测试数据已清理', !existsSync(desktop))

finish()
