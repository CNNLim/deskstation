/**
 * 逐查询延迟分解：看清楚慢的是长词还是短词。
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

const idx = await page.evaluate(() => window.api.index.state())
const count = await page.evaluate(() => window.api.index.count())
console.log('索引:', idx.phase, '| 行数:', count)

const cases = ['力', '桌面', '桌面管理', 'pdf', 'docx', 'zzzz不存在']
const out = {}
for (const q of cases) {
  const times = []
  let hits = 0
  for (let i = 0; i < 5; i++) {
    const t0 = Date.now()
    hits = await page.evaluate((qq) => window.api.search(qq).then((r) => r.length), q)
    times.push(Date.now() - t0)
  }
  times.sort((a, b) => a - b)
  out[q] = { 平均: Math.round(times.reduce((a, b) => a + b, 0) / times.length), 最快: times[0], 最慢: times[times.length - 1], 命中: hits }
}
console.log('\n关键词          平均  最快  最慢  命中')
for (const [q, v] of Object.entries(out)) {
  console.log(`${q.padEnd(14)} ${String(v.平均).padStart(4)} ${String(v.最快).padStart(5)} ${String(v.最慢).padStart(5)} ${String(v.命中).padStart(5)}`)
}

await app.close()
