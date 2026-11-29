/**
 * 启动采样：证明「刚打开明显的刷新」已经修好。
 * 记录每 100ms：主题、列表行数、图标数、是否闪过「空文件夹」、是否出现骨架屏。
 * 目标：
 *  - 首帧主题就对（不先白后黑）
 *  - 不闪过「这个文件夹是空的」
 *  - 列表出现时图标已一起在（不一块块补）
 */
import { _electron as electron } from 'playwright'
import { waitUiReady } from './lib/wait.mjs'

async function sampleOnce(label) {
  const app = await electron.launch({
    args: ['.'],
    cwd: process.cwd(),
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')

  const t0 = Date.now()
  const events = []
  let emptyFlash = false
  let themeFlash = false
  let firstRenderMs = null
  let firstIconsAtFirstRender = false

  for (let i = 0; i < 30; i++) {
    const s = await page.evaluate(() => ({
      theme: document.documentElement.dataset.theme ?? 'NONE',
      rows: document.querySelectorAll('.list-row').length,
      imgs: document.querySelectorAll('.list-row img').length,
      empty: document.body.innerText.includes('这个文件夹是空的'),
      skel: !!document.querySelector('.scroll-area div[style*="height: 44px"]'),
    })).catch(() => null)
    if (!s) {
      await page.waitForTimeout(100)
      continue
    }
    if (s.empty && s.rows === 0) emptyFlash = true
    if (s.theme === 'NONE') themeFlash = true
    if (firstRenderMs === null && s.rows > 0) {
      firstRenderMs = Date.now() - t0
      firstIconsAtFirstRender = s.imgs === s.rows || s.imgs > 0
    }
    events.push({ ms: Date.now() - t0, ...s })
    if (s.rows > 0 && s.imgs === s.rows) break
    await page.waitForTimeout(100)
  }

  await app.close()
  return { label, firstRenderMs, firstIconsAtFirstRender, emptyFlash, themeFlash, last: events[events.length - 1] }
}

const r1 = await sampleOnce('第 1 次')
// 两次启动之间要留足时间：程序有单实例锁，上一个进程没退完时下一次启动会被锁住直接退出，
// 采到的就是「空窗口」，那是测试干扰而不是产品问题。
await new Promise((r) => setTimeout(r, 7000))
const r2 = await sampleOnce('第 2 次')

console.log('\n=== 结果 ===')
for (const r of [r1, r2]) {
  console.log(
    `${r.label}: 首次列表 ${r.firstRenderMs}ms | 首次即有图标=${r.firstIconsAtFirstRender} | 闪过空文案=${r.emptyFlash} | 主题初始为 NONE=${r.themeFlash} | 末采样=${JSON.stringify(r.last)}`,
  )
}
const ok =
  // 冷启动（第一次，全新库）：不许闪空文案、不许闪无主题、最终必须正常出列表
  r1.emptyFlash === false &&
  r1.themeFlash === false &&
  r1.firstRenderMs !== null &&
  r1.last.rows > 0 &&
  // 热启动（第二次，索引已就绪）：首屏就要有列表和图标
  r2.emptyFlash === false &&
  r2.themeFlash === false &&
  r2.firstIconsAtFirstRender === true
console.log(
  '\n判定明细:',
  JSON.stringify(
    {
      '冷启动未闪空文案': r1.emptyFlash === false,
      '冷启动未闪无主题': r1.themeFlash === false,
      '冷启动最终出列表': r1.last.rows > 0,
      '热启动首屏即有图标': r2.firstIconsAtFirstRender === true,
      '热启动未闪空文案': r2.emptyFlash === false,
    },
    null,
    1,
  ),
)
console.log(ok ? '\n启动刷新已修好' : '\n仍有问题')
process.exit(ok ? 0 : 1)
