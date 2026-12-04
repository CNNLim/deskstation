/**
 * 位置栏收起/展开验证：
 *  - 宽度 210 → 0 → 210
 *  - 动画是过渡而不是瞬间跳变（中途采样宽度应介于两者之间）
 *  - Ctrl+B 生效
 *  - 重启后记住
 */
import { _electron as electron } from 'playwright'
import { check, finish } from './lib/check.mjs'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { dbPath } from './lib/paths.mjs'
import { waitUiReady } from './lib/wait.mjs'

// 前置：把侧栏状态归一为「展开」。
// 本套测试断言的是 210 → 0 → 210 这条路径，必须从展开态出发；
// 上一次运行留下的 collapsed=true 会让它一开始就是收起的，导致断言全部错位。
try {
  const db = new DatabaseSync(dbPath())
  db.prepare(
    "INSERT INTO settings(key,value) VALUES('sidebarCollapsed','0') ON CONFLICT(key) DO UPDATE SET value='0'",
  ).run()
  db.close()
  console.log('[setup] 侧栏状态已归一为展开')
} catch (e) {
  console.log('[setup] 归一侧栏状态失败:', String(e).slice(0, 70))
}

const launch = async () => {
  const app = await electron.launch({
    args: ['.'],
    cwd: process.cwd(),
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await waitUiReady(page)
  return { app, page }
}

const asideWidth = (page) =>
  page.evaluate(() => {
    const a = document.querySelector('aside')
    if (!a) return -1
    return Math.round(a.getBoundingClientRect().width)
  })

const trans = (page) =>
  page.evaluate(() => {
    const a = document.querySelector('aside')
    return a ? getComputedStyle(a).transition : ''
  })

let { app, page } = await launch()
const errors = []
page.on('pageerror', (e) => errors.push(String(e)))

const w0 = await asideWidth(page)
const t0 = await trans(page)
console.log('[sidebar] 初始宽度:', w0, '| transition:', t0)

const toggle = page.getByRole('button', { name: /位置栏/ })
console.log('[sidebar] 找到切换按钮:', (await toggle.count()) > 0)

// 点一下收起，动画途中连续采样。
// 不能固定等 70ms 再采一次：机器忙时那次采样可能刚好落在动画开始前（拿到满宽）
// 或结束后（拿到 0），于是误判「没有动画」。这里顺着动画连续采样，抓任意中间值。
await toggle.click()
let mid = 0
const samples = []
for (let k = 0; k < 60; k++) {
  const w = await asideWidth(page)
  samples.push(w)
  if (w > 0 && w < w0 - 2 && !mid) mid = w
  if (w === 0 && k > 6) break
  await page.waitForTimeout(12)
}
console.log('[sidebar] 采样序列:', JSON.stringify(samples.slice(0, 24)))
await page.waitForTimeout(300)
const w1 = await asideWidth(page)
console.log('[sidebar] 中间态:', mid, '| 收好后:', w1)
console.log('[sidebar] 是过渡动画吗（中途应 0<宽度<满宽）:', mid > 0 && mid < w0)

await page.screenshot({ path: 'test-results/sidebar-collapsed.png' })

// 再展开
await toggle.click()
await page.waitForTimeout(500)
const w2 = await asideWidth(page)
console.log('[sidebar] 展开后:', w2)
await page.screenshot({ path: 'test-results/sidebar-expanded.png' })

// Ctrl+B
await page.keyboard.press('Control+b')
await page.waitForTimeout(500)
const w3 = await asideWidth(page)
console.log('[sidebar] Ctrl+B 之后:', w3)

// 让它停在收起状态，测持久化
if (w3 > 0) {
  await toggle.click()
  await page.waitForTimeout(400)
}
const beforeRestart = await page.evaluate(() => window.api.settings.get())
console.log('[sidebar] 重启前设置 sidebarCollapsed =', beforeRestart.sidebarCollapsed)
console.log('[sidebar] 页面错误:', errors.length)
await app.close()

;({ app, page } = await launch())
const after = await page.evaluate(() => window.api.settings.get())
const wAfter = await asideWidth(page)
console.log('[sidebar] 重启后 sidebarCollapsed =', after.sidebarCollapsed, '| 宽度 =', wAfter)
await app.close()

console.log('\n=== SUMMARY ===')
console.log(
  JSON.stringify(
    {
      initialWidth: w0,
      midAnimationWidth: mid,
      collapsedWidth: w1,
      expandedWidth: w2,
      afterCtrlB: w3,
      transitionProp: t0.split(' ').slice(0, 6).join(' '),
      persisted: after.sidebarCollapsed,
      widthAfterRestart: wAfter,
      errors: errors.length,
    },
    null,
    2,
  ),
)

console.log('\n=== 判定 ===')
check('初始宽度为展开态（>=200）', w0 >= 200, `${w0}px`)
check('动画过程中宽度处于中间态', mid > w1 && mid < w0, `mid=${mid}, ${w1}..${w0}`)
check('收起后宽度为 0', w1 === 0, `${w1}px`)
check('再展开回到原宽度', w2 === w0, `${w2} vs ${w0}`)
check('Ctrl+B 能收起', w3 === 0, `${w3}px`)
check('宽度过渡属性存在', /width/.test(t0), t0)
check('收起状态被持久化', after.sidebarCollapsed === true, String(after.sidebarCollapsed))
check('重启后仍为收起', wAfter === 0, `${wAfter}px`)
check('渲染错误 0', errors.length === 0, `${errors.length} 个`)
finish()