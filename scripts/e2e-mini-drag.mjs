/**
 * 小窗拖动的两个真 bug（用户报的，而且「我的机器不出现、别人机器出现」）
 *
 * ① 拖完松手，窗口还跟着鼠标跑
 *    dragRef 只在 shell 的 onPointerUp 里清。窗口在拖动中不断移动，
 *    Windows 上 pointer capture 有可能丢 → pointerup 送不到 →
 *    dragRef 永远非空 → 之后每个 pointermove 都继续移动窗口。
 *
 * ② 拖动会自动扩大
 *    · 起拖锚点是异步取的，就绪前若有 pointermove，按初值算出位置≈(0,0)，
 *      窗口先瞬移再被纠正
 *    · 悬停监视在拖动中看到光标落在贴边细条上 → 展开 → applyDock 用存储高度
 *      setBounds → 看起来就是「拖一下就变大」
 *
 * 修法（本测试要锁住的行为）：
 *  · pointermove 里 e.buttons === 0 就结束拖动（不依赖 pointerup）
 *  · 锚点就绪前不移动
 *  · 起拖调 mini.dragStart 冻结主进程自动几何；松手调 mini.dragEnd 解冻
 *  · 捕获丢失 / 失焦 / 全局 pointerup 都要能结束拖动
 *
 * 判定：
 *  1 拖动过程中窗口尺寸完全不变（这是「自动扩大」的直接判据）
 *  2 松手之后再移动鼠标，窗口位置完全不变（这是「跟随鼠标」的直接判据）
 *  3 模拟「pointerup 丢失」：只发 pointermove 且 buttons=0，也必须停止跟随
 *  4 模拟「lostpointercapture」：必须停止跟随
 *  5 锚点未就绪时的 pointermove 不得让窗口瞬移到左上角
 *  6 拖动确实能移动窗口（功能没被修坏）
 *  7 拖动中贴边面板不会被悬停逻辑撑大（尺寸不变）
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
writeFileSync(join(desktop, '一个文件.txt'), 'x', 'utf8')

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
check('主窗口与小窗都在', !!page && !!mini)
if (!page || !mini) {
  await app.close()
  finish()
}
await page.waitForLoadState('domcontentloaded')
await mini.waitForLoadState('domcontentloaded')
await waitUiReady(page)
await new Promise((r) => setTimeout(r, 3000))

const bounds = () => mini.evaluate(() => window.api.mini.pos(''))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 用合成 PointerEvent 驱动小窗的拖动（真实鼠标在锁屏/多屏下不稳定） */
const synth = (type, opts) =>
  mini.evaluate(
    ({ type, opts }) => {
      const el = document.querySelector('.mini-shell')
      if (!el) return false
      const ev = new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        pointerType: 'mouse',
        isPrimary: true,
        ...opts,
      })
      el.dispatchEvent(ev)
      return true
    },
    { type, opts },
  )

// 先放到屏幕中下部，确保不贴边（避免吸附逻辑干扰）
await mini.evaluate(async () => {
  await window.api.mini.setDockEdge('', 'none')
  await window.api.mini.setAutoHide('', false)
  await window.api.mini.moveTo('', 1400, 500)
})
await sleep(1200)
const start = await bounds()
console.log('[起点]', JSON.stringify(start))

// ══════════════════ 1) 拖动中尺寸不变 ══════════════════
await synth('pointerdown', { button: 0, buttons: 1, screenX: start.x + 120, screenY: start.y + 12, clientX: 120, clientY: 12 })
await sleep(400) // 等锚点就绪

const sizes = []
for (let k = 1; k <= 8; k++) {
  await synth('pointermove', {
    button: -1,
    buttons: 1,
    screenX: start.x + 120 + k * 6,
    screenY: start.y + 12 + k * 3,
    clientX: 120 + k * 6,
    clientY: 12 + k * 3,
  })
  await sleep(70)
  const b = await bounds()
  sizes.push(`${b.width}x${b.height}`)
}
const uniqSizes = [...new Set(sizes)]
console.log('[1] 拖动过程中的尺寸:', JSON.stringify(uniqSizes))
check(
  '拖动过程中窗口尺寸完全不变（不会「自动扩大」）',
  uniqSizes.length === 1 && uniqSizes[0] === `${start.width}x${start.height}`,
  `${uniqSizes.join(' / ')}（起点 ${start.width}x${start.height}）`,
)

const midDrag = await bounds()
console.log('[6] 拖动后位置:', JSON.stringify(midDrag))
check(
  '拖动确实能移动窗口（功能没被修坏）',
  midDrag.x !== start.x || midDrag.y !== start.y,
  `${start.x},${start.y} → ${midDrag.x},${midDrag.y}`,
)

// ══════════════════ 2) 松手后不再跟随鼠标 ══════════════════
await synth('pointerup', { button: 0, buttons: 0, screenX: midDrag.x + 168, screenY: midDrag.y + 36, clientX: 168, clientY: 36 })
await sleep(900)
const afterUp = await bounds()
// 松手之后继续「移动鼠标」（buttons=0）
for (let k = 1; k <= 6; k++) {
  await synth('pointermove', {
    button: -1,
    buttons: 0,
    screenX: afterUp.x + 200 + k * 25,
    screenY: afterUp.y + 100 + k * 20,
    clientX: 200 + k * 25,
    clientY: 100 + k * 20,
  })
  await sleep(60)
}
await sleep(600)
const afterMove = await bounds()
console.log('[2] 松手后:', JSON.stringify(afterUp), '→ 移动鼠标后:', JSON.stringify(afterMove))
check(
  '松手之后移动鼠标，窗口位置完全不变（不再跟随鼠标）',
  afterMove.x === afterUp.x && afterMove.y === afterUp.y,
  `${afterUp.x},${afterUp.y} → ${afterMove.x},${afterMove.y}`,
)

// ══════════════════ 3) pointerup 丢失也要停 ══════════════════
const b3 = await bounds()
await synth('pointerdown', { button: 0, buttons: 1, screenX: b3.x + 100, screenY: b3.y + 10, clientX: 100, clientY: 10 })
await sleep(350)
for (let k = 1; k <= 4; k++) {
  await synth('pointermove', {
    button: -1,
    buttons: 1,
    screenX: b3.x + 100 + k * 8,
    screenY: b3.y + 10 + k * 4,
    clientX: 100 + k * 8,
    clientY: 10 + k * 4,
  })
  await sleep(70)
}
const dragged3 = await bounds()
// 关键：不发 pointerup，直接发 buttons=0 的 pointermove（模拟捕获丢失、up 丢了）
await synth('pointermove', {
  button: -1,
  buttons: 0,
  screenX: dragged3.x + 300,
  screenY: dragged3.y + 200,
  clientX: 300,
  clientY: 200,
})
await sleep(700)
const settled3 = await bounds()
// 再继续动鼠标，必须不动
for (let k = 1; k <= 5; k++) {
  await synth('pointermove', {
    button: -1,
    buttons: 0,
    screenX: settled3.x + 400 + k * 30,
    screenY: settled3.y + 300 + k * 25,
    clientX: 400 + k * 30,
    clientY: 300 + k * 25,
  })
  await sleep(60)
}
await sleep(500)
const final3 = await bounds()
console.log('[3] pointerup 丢失场景:', JSON.stringify(settled3), '→', JSON.stringify(final3))
check(
  'pointerup 丢失时（只靠 buttons=0）也能停止跟随',
  final3.x === settled3.x && final3.y === settled3.y,
  `${settled3.x},${settled3.y} → ${final3.x},${final3.y}`,
)

// ══════════════════ 4) lostpointercapture ══════════════════
const b4 = await bounds()
await synth('pointerdown', { button: 0, buttons: 1, screenX: b4.x + 100, screenY: b4.y + 10, clientX: 100, clientY: 10 })
await sleep(350)
await synth('pointermove', {
  button: -1,
  buttons: 1,
  screenX: b4.x + 130,
  screenY: b4.y + 20,
  clientX: 130,
  clientY: 20,
})
await sleep(200)
const dragged4 = await bounds()
// 触发捕获丢失（不发 pointerup）
await mini.evaluate(() => {
  const el = document.querySelector('.mini-shell')
  el?.dispatchEvent(new PointerEvent('lostpointercapture', { bubbles: true, pointerId: 1 }))
})
await sleep(600)
const afterLost = await bounds()
for (let k = 1; k <= 5; k++) {
  await synth('pointermove', {
    button: -1,
    buttons: 0,
    screenX: afterLost.x + 500 + k * 30,
    screenY: afterLost.y + 400 + k * 25,
    clientX: 500 + k * 30,
    clientY: 400 + k * 25,
  })
  await sleep(60)
}
await sleep(500)
const final4 = await bounds()
console.log('[4] 捕获丢失:', JSON.stringify(afterLost), '→', JSON.stringify(final4))
check(
  '捕获丢失后也停止跟随',
  final4.x === afterLost.x && final4.y === afterLost.y,
  `${afterLost.x},${afterLost.y} → ${final4.x},${final4.y}`,
)

// ══════════════════ 5) 锚点未就绪不得瞬移 ══════════════════
const b5 = await bounds()
// pointerdown 之后**立刻**发 pointermove（不给 pos() 返回的机会）
await synth('pointerdown', { button: 0, buttons: 1, screenX: b5.x + 110, screenY: b5.y + 10, clientX: 110, clientY: 10 })
await synth('pointermove', {
  button: -1,
  buttons: 1,
  screenX: b5.x + 130,
  screenY: b5.y + 18,
  clientX: 130,
  clientY: 18,
})
await sleep(120)
const quick = await bounds()
console.log('[5] 立刻移动后的位置:', JSON.stringify(quick), '（起点', b5.x, b5.y, '）')
check(
  '锚点未就绪时窗口不会瞬移到左上角',
  quick.x > 200 && quick.y > 100,
  `${quick.x},${quick.y}`,
)
await synth('pointerup', { button: 0, buttons: 0, screenX: quick.x + 130, screenY: quick.y + 18, clientX: 130, clientY: 18 })
await sleep(600)

// ══════════════════ 7) 贴边面板拖动中不被撑大 ══════════════════
// 先贴顶并开启自动收起（展开态），再拖动，尺寸必须不变
await mini.evaluate(async () => {
  await window.api.mini.setDockEdge('', 'top')
  await window.api.mini.setAutoHide('', true)
  await window.api.mini.setPinOpen('', true) // 钉住：保持展开，便于观察
})
await sleep(1500)
const docked = await bounds()
console.log('[7] 贴顶展开态:', JSON.stringify(docked))
await synth('pointerdown', {
  button: 0,
  buttons: 1,
  screenX: docked.x + 120,
  screenY: docked.y + 12,
  clientX: 120,
  clientY: 12,
})
await sleep(400)
const dockSizes = []
for (let k = 1; k <= 6; k++) {
  await synth('pointermove', {
    button: -1,
    buttons: 1,
    screenX: docked.x + 120,
    screenY: docked.y + 12 + k * 8,
    clientX: 120,
    clientY: 12 + k * 8,
  })
  await sleep(80)
  const b = await bounds()
  dockSizes.push(`${b.width}x${b.height}`)
}
const uniqDock = [...new Set(dockSizes)]
console.log('[7] 贴边拖动中的尺寸:', JSON.stringify(uniqDock))
check(
  '贴边（自动收起）面板拖动时尺寸也不变（悬停不会把它撑大）',
  uniqDock.length === 1,
  uniqDock.join(' / '),
)
await synth('pointerup', { button: 0, buttons: 0, screenX: docked.x + 120, screenY: docked.y + 60, clientX: 120, clientY: 60 })
await sleep(800)

// 收尾：恢复成不贴靠，避免影响后面的用例
await mini.evaluate(async () => {
  await window.api.mini.setPinOpen('', false)
  await window.api.mini.setAutoHide('', false)
  await window.api.mini.setDockEdge('', 'none')
})
await sleep(500)

await app.close()
rmSync(desktop, { recursive: true, force: true })
rmSync(inbox, { recursive: true, force: true })
check('测试数据已清理', !existsSync(desktop))

finish()
