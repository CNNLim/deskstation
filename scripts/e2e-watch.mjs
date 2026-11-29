/**
 * 实时监测验证：桌面丢文件 → 合并成一个事件 → 索引更新。
 * 同时确认批量创建 20 个文件不会引发 20 次刷新（去抖生效）。
 */
import { _electron as electron } from 'playwright'
import { writeFileSync, unlinkSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { waitUiReady } from './lib/wait.mjs'
import { desktopPath } from './lib/paths.mjs'

const desktop = desktopPath()
const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
const page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)

// 在渲染进程里数事件
await page.evaluate(() => {
  window.__fsEvents = 0
  window.api.fs.onChange(() => {
    window.__fsEvents++
  })
})

const names = Array.from({ length: 20 }, (_, i) => `ZZTEST-WATCH-${i}.txt`)
console.log('[watch] 连续创建 20 个文件…')
const t0 = Date.now()
for (const n of names) writeFileSync(join(desktop, n), `watch test ${n}`)

// 等去抖 + 处理
await page.waitForTimeout(6000)

const events = await page.evaluate(() => window.__fsEvents)
console.log('[watch] 收到 fs:changed 事件数:', events, '（去抖后应为个位数）')
console.log('[watch] 从创建到可查用时:', Date.now() - t0, 'ms（含脚本固定 6s 等待）')

// 索引里能不能查到
const hits = await page.evaluate(() => window.api.search('ZZTEST-WATCH').then((r) => r.length))
console.log('[watch] 搜索 ZZTEST-WATCH 命中:', hits)

// 删掉之后会不会从索引消失
for (const n of names) {
  const p = join(desktop, n)
  if (existsSync(p)) unlinkSync(p)
}
await page.waitForTimeout(6000)
const after = await page.evaluate(() => window.api.search('ZZTEST-WATCH').then((r) => r.length))
const events2 = await page.evaluate(() => window.__fsEvents)
console.log('[watch] 删除后命中:', after, '| 累计事件:', events2)

// 主进程 CPU 粗测（空闲 2 秒）
const cpu = await page.evaluate(async () => {
  const t0 = performance.now()
  await new Promise((r) => setTimeout(r, 2000))
  return performance.now() - t0
})
console.log('[watch] 渲染进程空闲计时偏差:', Math.round(cpu - 2000), 'ms（越接近 0 越不卡）')

await app.close()
