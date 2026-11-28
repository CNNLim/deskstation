/**
 * 性能探针：量化扫描期间的搜索/列举延迟、页签切换耗时、动画是否生效。
 * 运行：node scripts/e2e-perf.mjs
 */
import { _electron as electron } from 'playwright'
import { mkdirSync } from 'node:fs'
import { waitUiReady } from './lib/wait.mjs'

mkdirSync('test-results', { recursive: true })

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
const page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)

const p95 = (arr) => {
  const s = [...arr].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor(s.length * 0.95))] ?? 0
}
const avg = (arr) => arr.reduce((a, b) => a + b, 0) / (arr.length || 1)

const timeIt = async (fn) => {
  const t0 = Date.now()
  await fn()
  return Date.now() - t0
}

// 1) 索引状态
const idxState = await page.evaluate(() => window.api.index.state())
const count = await page.evaluate(() => window.api.index.count())
console.log('[perf] 索引阶段:', idxState.phase, '| 已入库:', count)

// 2) 搜索延迟（扫描期间）
const queries = ['pdf', '力', '桌面', 'docx', 'xlsx', 'ppt']
const searchTimes = []
const searchHits = {}
for (let round = 0; round < 3; round++) {
  for (const q of queries) {
    const t = await timeIt(async () => {
      const hits = await page.evaluate((qq) => window.api.search(qq), q)
      searchHits[q] = hits.length
    })
    searchTimes.push(t)
  }
}
console.log(
  '[perf] 搜索 %d 次 → 平均 %d ms, p95 %d ms, 最慢 %d ms',
  searchTimes.length,
  Math.round(avg(searchTimes)),
  p95(searchTimes),
  Math.max(...searchTimes),
)
console.log('[perf] 各关键词命中:', JSON.stringify(searchHits))

// 3) 目录列举延迟
const paths = await page.evaluate(() => window.api.paths())
const listTimes = []
for (let i = 0; i < 5; i++) {
  listTimes.push(await timeIt(() => page.evaluate((p) => window.api.listDir(p), paths.desktop)))
}
console.log('[perf] 桌面列举 5 次 → 平均 %d ms', Math.round(avg(listTimes)))

// 4) 页签切换耗时（点击 → 目标页内容挂载）
const tabSwitch = []
for (const label of ['收纳', '设置', '浏览', '收纳', '浏览']) {
  const t = await timeIt(async () => {
    await page.getByRole('button', { name: label, exact: true }).click()
    await page.waitForTimeout(60)
  })
  tabSwitch.push(t)
}
console.log('[perf] 页签切换 → 平均 %d ms', Math.round(avg(tabSwitch)))

// 5) 动画是否真的挂在元素上
const anim = await page.evaluate(() => {
  const el = document.querySelector('.page-enter')
  if (!el) return null
  const cs = getComputedStyle(el)
  return { name: cs.animationName, duration: cs.animationDuration, fill: cs.animationFillMode }
})
console.log('[perf] 页面切换动画:', JSON.stringify(anim))

// 6) 渲染帧率粗测：连续滚动 1 秒数帧
const fps = await page.evaluate(async () => {
  const area = document.querySelector('.scroll-area')
  let frames = 0
  const t0 = performance.now()
  const tick = () => {
    frames++
    if (performance.now() - t0 < 1000) requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  if (area) area.scrollTop = area.scrollTop // 触发布局
  await new Promise((r) => setTimeout(r, 1050))
  return Math.round((frames / (performance.now() - t0)) * 1000)
})
console.log('[perf] 空闲帧率约:', fps, 'fps')

await page.screenshot({ path: 'test-results/perf-final.png' })
await app.close()
