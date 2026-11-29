/**
 * 首次安装体验测试：用一个全新的临时数据目录，模拟「装到别人电脑上第一分钟」。
 * 完全不碰真实的 C:\Users\<你>\DeskStation。
 */
import { _electron as electron } from 'playwright'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { waitUiReady } from './lib/wait.mjs'
import { desktopPath } from './lib/paths.mjs'

const dataDir = mkdtempSync(join(tmpdir(), 'deskstation-fresh-'))
console.log('[fresh] 临时数据目录:', dataDir)

const launch = async () => {
  const app = await electron.launch({
    args: ['.'],
    cwd: process.cwd(),
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, DESKSTATION_DATA: dataDir },
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}

const waitReady = async (page, maxMs = 600000) => {
  const t0 = Date.now()
  for (;;) {
    const st = await page.evaluate(() => window.api.index.state())
    if (st.phase === 'ready' || st.phase === 'error') return { ms: Date.now() - t0, st }
    if (Date.now() - t0 > maxMs) return { ms: -1, st }
    await page.waitForTimeout(250)
  }
}

// ── 第一次启动（全新机器）──
let { app, page } = await launch()
const t1 = Date.now()
const r1 = await waitReady(page)
const firstMs = Date.now() - t1
const s1 = await page.evaluate(() => window.api.index.stats())
const set1 = await page.evaluate(() => window.api.settings.get())
console.log('[fresh] 首次启动 →', r1.st.phase, '| 耗时', (firstMs / 1000).toFixed(2), 's')
console.log('[fresh] 默认范围:', set1.indexScope, '| 降载:', set1.scanThrottle, '| CPU 核数:', s1.cores)
console.log('[fresh] 入库:', s1.rows.toLocaleString(), '条 | 目录台账:', s1.dirs.toLocaleString(), '层')
await page.screenshot({ path: 'test-results/fresh-first-run.png' })
await app.close()

// ── 第二次启动（同一台机器，立刻再开）──
;({ app, page } = await launch())
const t2 = Date.now()
const r2 = await waitReady(page)
const secondMs = Date.now() - t2
const s2 = await page.evaluate(() => window.api.index.state())
console.log('[fresh] 第二次启动 →', r2.st.phase, '| 就绪耗时', secondMs, 'ms | 总条目', s2.total?.toLocaleString?.() ?? s2.total)
await app.close()

// ── 第三次：往桌面丢一个文件，再启动，走增量 ──
const desktop = desktopPath()
const probe = join(desktop, 'ZZTEST-FRESH-增量.txt')
writeFileSync(probe, 'incremental probe')
;({ app, page } = await launch())
const t3 = Date.now()
const r3 = await waitReady(page)
const thirdMs = Date.now() - t3
const found = await page.evaluate(() => window.api.search('ZZTEST-FRESH').then((r) => r.length))
console.log('[fresh] 增量启动 →', r3.st.phase, '| 耗时', thirdMs, 'ms | 新文件命中', found)
await app.close()

try {
  rmSync(probe, { force: true })
} catch {
  /* ignore */
}

rmSync(dataDir, { recursive: true, force: true })

console.log('\n=== SUMMARY ===')
console.log(
  JSON.stringify(
    {
      firstRunSeconds: +(firstMs / 1000).toFixed(2),
      secondRunMs: secondMs,
      incrementalRunMs: thirdMs,
      defaultScope: set1.indexScope,
      throttle: set1.scanThrottle,
      rows: s1.rows,
      dirs: s1.dirs,
      probeFound: found,
    },
    null,
    2,
  ),
)
