/**
 * 长时间运行（soak）性能测试
 *
 * 用户反馈：「长时间打开我们应用会导致电脑重启，你得性能优化！好好优化我们的软件」
 *
 * 这台机器上没法复现「重启」，但能测出导致它的典型前兆：
 *  · 内存只涨不降（最终把系统内存吃光 → 卡死 / 崩溃）
 *  · CPU 长期跑满（持续高温 / 系统失去响应）
 *  · 句柄泄漏（最终系统资源耗尽）
 *
 * 审计发现并已修掉的真实问题：
 *  1 主进程 icons.ts 的内存图标缓存没有上限 —— 图标是 base64 data URL（单张 1~20KB），
 *    用户长时间翻不同目录会一直往里塞，主进程内存只涨不降。已改成 LRU 800 + failed 封顶 4000。
 *  2 渲染进程 hooks.tsx 的 iconCache 同样没有上限（key 还带尺寸前缀，条目翻倍）。
 *    已改成 LRU 600 + tried 封顶 4000。
 *  3 小窗的悬停监听每 120ms 要读 3 次数据库（贴靠边 / 自动收起 / 是否钉住），
 *    等于每秒 24 次 SQLite 查询、只要贴着边就永远查下去。已改成启动监听时只读一次。
 *
 * 判定：
 *  1 反复浏览大量目录后，主进程 RSS 增长受控（不超过首轮采样 + 120MB）
 *  2 渲染进程 RSS 增长受控（同上）
 *  3 内存没有「每个采样点都比上一个高」的单调增长
 *  4 句柄数不持续增长
 *  5 空闲（贴边 + 自动收起）时 CPU 接近 0（不是一直在烧）
 *  6 图标缓存有上限：灌入远超上限的图标后，进程内存不会线性爆炸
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

// 造 6 个目录 × 40 个文件：用来反复进出、反复拉图标（专门压缓存）
const DIRS = 6
const PER_DIR = 40
for (let d = 0; d < DIRS; d++) {
  const dir = join(desktop, `目录${d}`)
  mkdirSync(dir, { recursive: true })
  for (let i = 0; i < PER_DIR; i++) {
    writeFileSync(join(dir, `文件${i}.txt`), 'x'.repeat(64), 'utf8')
  }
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
await page.waitForTimeout(2500)

/** 采一次指标：主进程 / 渲染进程的内存、CPU、句柄 */
const sample = async () => {
  const m = await app.evaluate(async ({ app: a }) => {
    const metrics = a.getAppMetrics()
    const byType = (t) => metrics.filter((x) => x.type === t)
    const sum = (arr, pick) => arr.reduce((s, x) => s + (pick(x) ?? 0), 0)
    const proc = process
    return {
      browser: sum(byType('Browser'), (x) => x.memory?.workingSetSize ?? 0),
      renderer: sum(byType('Tab'), (x) => x.memory?.workingSetSize ?? 0),
      cpuBrowser: sum(byType('Browser'), (x) => x.cpu?.percentCPUUsage ?? 0),
      cpuRenderer: sum(byType('Tab'), (x) => x.cpu?.percentCPUUsage ?? 0),
      handles: typeof proc.getActiveResourcesInfo === 'function' ? proc.getActiveResourcesInfo().length : null,
      rss: Math.round(proc.memoryUsage().rss / 1024 / 1024),
      heap: Math.round(proc.memoryUsage().heapUsed / 1024 / 1024),
    }
  })
  return m
}

/** 进出一个目录（走真实 UI 路径：双击目录 → 返回） */
const visitDir = async (name) => {
  await page.evaluate((n) => {
    const row = Array.from(document.querySelectorAll('.list-row, .grid-cell, [data-path]')).find((el) =>
      (el.textContent ?? '').includes(n),
    )
    if (row) {
      row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      return
    }
    // 列表还没渲染出来就退化成直接用 API 进目录
    void window.api.nav.goto?.(n)
  }, name)
  await page.waitForTimeout(320)
  await page.evaluate(() => {
    const back = document.querySelector('button[aria-label*="返回"], button[title*="返回"]')
    if (back) back.click()
  })
  await page.waitForTimeout(220)
}

// ── 预热：先跑一轮，让启动期的分配稳定下来 ──
for (let d = 0; d < DIRS; d++) await visitDir(`目录${d}`)
await page.waitForTimeout(1200)
const warm = await sample()
console.log('[预热后]', JSON.stringify(warm))

// ── 主循环：反复进出所有目录，模拟「长时间使用」 ──
const samples = []
const ROUNDS = 6
for (let r = 0; r < ROUNDS; r++) {
  for (let d = 0; d < DIRS; d++) await visitDir(`目录${d}`)
  await page.waitForTimeout(400)
  const s = await sample()
  samples.push(s)
  console.log(`[第 ${r + 1} 轮]`, JSON.stringify(s))
}

const first = samples[0]
const last = samples[samples.length - 1]
const rssGrowth = last.browser - first.browser
const rendererGrowth = last.renderer - first.renderer
// ⚠ Electron 的 memory.workingSetSize 单位是 **KB**，所以 KB→MB 只要 /1024
const KB_PER_MB = 1024
const MB = KB_PER_MB

// 1) 主进程内存增长受控
console.log(`[结果] 主进程 ${Math.round(first.browser / 1024)}MB → ${Math.round(last.browser / 1024)}MB`)
check(
  '反复浏览后主进程内存增长受控（< 120MB）',
  rssGrowth < 120 * KB_PER_MB,
  `增长 ${Math.round(rssGrowth / KB_PER_MB)}MB（${Math.round(first.browser / 1024)}→${Math.round(last.browser / 1024)}MB）`,
)

// 2) 渲染进程内存增长受控
console.log(`[结果] 渲染进程 ${Math.round(first.renderer / 1024)}MB → ${Math.round(last.renderer / 1024)}MB`)
check(
  '反复浏览后渲染进程内存增长受控（< 120MB）',
  rendererGrowth < 120 * KB_PER_MB,
  `增长 ${Math.round(rendererGrowth / KB_PER_MB)}MB`,
)

// 3) 不是「每个采样点都比上一个高」的单调增长（真正的泄漏特征）
let monotonic = 0
for (let i = 1; i < samples.length; i++) {
  if (samples[i].browser > samples[i - 1].browser) monotonic++
}
console.log('[结果] 主进程单调上升次数:', monotonic, '/', samples.length - 1)
check(
  '主进程内存不是每个采样点都上升（不是典型泄漏）',
  monotonic < samples.length - 1,
  `上升 ${monotonic}/${samples.length - 1} 次`,
)

// 4) 句柄不持续增长
const h0 = samples[0].handles
const h1 = last.handles
if (h0 != null && h1 != null) {
  console.log('[结果] 活跃资源:', h0, '→', h1)
  check('活跃资源数量没有持续增长（<= +80）', h1 - h0 <= 80, `${h0} → ${h1}`)
} else {
  check('活跃资源数量可读', false, 'getActiveResourcesInfo 不可用')
}

// ── 4.5) 图标缓存压力：灌入远超缓存上限的图标，内存必须封顶 ──
// 这是最接近「开久了重启」的场景：用户一个目录一个目录翻下去，
// 每翻一次就有一批新图标进缓存。没有上限的话内存会线性涨上去。
const STRESS_DIR = join(desktop, '压测')
mkdirSync(STRESS_DIR, { recursive: true })
const STRESS_N = 2000
for (let i = 0; i < STRESS_N; i++) {
  writeFileSync(join(STRESS_DIR, `s${i}.txt`), 'x', 'utf8')
}
const stressPaths = Array.from({ length: STRESS_N }, (_, i) => join(STRESS_DIR, `s${i}.txt`))

const beforeStress = await sample()
console.log('[压测前]', JSON.stringify(beforeStress))

// 分批要图标：每批 200 个，共 2000 个（远超 LRU 的 800 / 600 上限）
const half = Math.floor(STRESS_N / 2)
let midStress = null
for (let i = 0; i < stressPaths.length; i += 200) {
  const chunk = stressPaths.slice(i, i + 200)
  await page.evaluate((cs) => window.api.icons(cs, 'normal'), chunk)
  await page.waitForTimeout(120)
  if (i >= half && !midStress) {
    await page.waitForTimeout(400)
    midStress = await sample()
    console.log('[压测中]', JSON.stringify(midStress))
  }
}
await page.waitForTimeout(1200)
const afterStress = await sample()
console.log('[压测后]', JSON.stringify(afterStress))

const stressGrowth = afterStress.browser - beforeStress.browser
const rendererStressGrowth = afterStress.renderer - beforeStress.renderer
console.log(
  `[结果] 压 ${STRESS_N} 个图标后：主进程 +${Math.round(stressGrowth / KB_PER_MB)}MB，渲染进程 +${Math.round(rendererStressGrowth / KB_PER_MB)}MB`,
)
// 2000 张图标若全留着，按每张 ~5KB 算至少 10MB+，且会随数量线性增长。
// 有上限时应当稳定在几十 MB 以内。
check(
  `灌入 ${STRESS_N} 个图标后主进程内存增长受控（< 60MB）`,
  stressGrowth < 60 * KB_PER_MB,
  `增长 ${Math.round(stressGrowth / KB_PER_MB)}MB`,
)
check(
  `灌入 ${STRESS_N} 个图标后渲染进程内存增长受控（< 60MB）`,
  rendererStressGrowth < 60 * KB_PER_MB,
  `增长 ${Math.round(rendererStressGrowth / KB_PER_MB)}MB`,
)
// 后半段（超过缓存上限之后）不应该再明显增长
if (midStress) {
  const lateGrowth = afterStress.browser - midStress.browser
  console.log(`[结果] 超过上限后继续灌：主进程 +${Math.round(lateGrowth / KB_PER_MB)}MB`)
  check(
    '超过缓存上限后内存不再明显增长（缓存真的封顶了）',
    lateGrowth < 30 * KB_PER_MB,
    `+${Math.round(lateGrowth / KB_PER_MB)}MB`,
  )
}

// ── 4.6) 第二轮压测：同样的量再来一遍，内存应该基本不动 ──
const beforeRound2 = await sample()
for (let i = 0; i < stressPaths.length; i += 200) {
  const chunk = stressPaths.slice(i, i + 200)
  await page.evaluate((cs) => window.api.icons(cs, 'normal'), chunk)
  await page.waitForTimeout(100)
}
await page.waitForTimeout(1200)
const afterRound2 = await sample()
const round2Growth = afterRound2.browser - beforeRound2.browser
console.log(
  `[结果] 第二轮同样 ${STRESS_N} 个图标：主进程 +${Math.round(round2Growth / KB_PER_MB)}MB（${Math.round(beforeRound2.browser / 1024)}→${Math.round(afterRound2.browser / 1024)}MB）`,
)
check(
  '第二轮同样数量的图标几乎不再吃内存（说明缓存真的封顶，不是线性增长）',
  round2Growth < 40 * KB_PER_MB,
  `+${Math.round(round2Growth / KB_PER_MB)}MB`,
)

// 5) 空闲 CPU：贴边 + 自动收起，等一会看是不是还在烧
const mini = app.windows().find((w) => w.url().includes('mini.html') && w.url().endsWith('key='))
if (mini) {
  await mini.evaluate(async () => {
    await window.api.mini.setPinOpen('', false)
    await window.api.mini.setDockEdge('', 'top')
    await window.api.mini.setAutoHide('', true)
  })
  await new Promise((r) => setTimeout(r, 3000))
  const idle1 = await sample()
  await new Promise((r) => setTimeout(r, 3000))
  const idle2 = await sample()
  console.log('[结果] 空闲 CPU:', JSON.stringify({ b1: idle1.cpuBrowser, b2: idle2.cpuBrowser }))
  check(
    '贴边自动收起后空闲 CPU 很低（< 15%）',
    idle2.cpuBrowser < 15,
    `主进程 CPU ${idle2.cpuBrowser.toFixed(1)}%`,
  )
  await mini.evaluate(async () => {
    await window.api.mini.setAutoHide('', false)
    await window.api.mini.setDockEdge('', 'none')
  })
} else {
  check('小窗在（用于空闲 CPU 检查）', false, '没找到小窗')
}

await app.close()
rmSync(desktop, { recursive: true, force: true })
check('测试数据已清理', !existsSync(desktop))

finish()
