/**
 * 扫描性能实测：全量 vs 增量。
 * 运行：node scripts/e2e-scan.mjs
 */
import { _electron as electron } from 'playwright'
import { waitUiReady } from './lib/wait.mjs'

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
const page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)

const waitReady = async (maxMs = 900000) => {
  const t0 = Date.now()
  for (;;) {
    const st = await page.evaluate(() => window.api.index.state())
    if (st.phase === 'ready' || st.phase === 'error') return { ms: Date.now() - t0, st }
    if (Date.now() - t0 > maxMs) return { ms: -1, st }
    await page.waitForTimeout(500)
  }
}

// 等启动时的 auto 扫描落定
const first = await waitReady()
console.log('[scan] 启动阶段:', first.st.phase, '| 耗时', first.ms, 'ms')

const s0 = await page.evaluate(() => window.api.index.stats())
console.log('[scan] 当前: 行数', s0.rows, '| 目录台账', s0.dirs, '| FTS', s0.fts)

// 全量重建，作为基准
console.log('[scan] 开始全量重建…')
const tf = Date.now()
await page.evaluate(() => window.api.index.start('full'))
const full = await waitReady()
console.log('[scan] 全量重建耗时:', (Date.now() - tf) / 1000, 's | 状态', full.st.phase)

// 全量刚做完，台账是最新的 → 立刻做增量应该极快
console.log('[scan] 开始增量刷新…')
const ti = Date.now()
await page.evaluate(() => window.api.index.start('incremental'))
const inc = await waitReady()
const incMs = Date.now() - ti
console.log('[scan] 增量刷新耗时:', incMs, 'ms | 状态', inc.st.phase)

const s1 = await page.evaluate(() => window.api.index.stats())
console.log('[scan] 结束: 行数', s1.rows, '| 目录台账', s1.dirs, '| FTS', s1.fts)

console.log('\n=== SUMMARY ===')
console.log(JSON.stringify({ fullMs: Date.now() - tf - incMs, incrementalMs: incMs, rows: s1.rows, dirs: s1.dirs, fts: s1.fts }, null, 2))

await app.close()
