/**
 * 探针 3：验证「小窗不会被缩放」。
 *
 * 1) 拖动小窗 → 窗口 bounds 的宽高必须一动不动
 * 2) Ctrl+滚轮 / Ctrl+= → 页面不能被放大（clientWidth 不变）
 *
 * 用法：node scripts/probe-mini-zoom.mjs [端口]
 */
import { chromium } from 'playwright'

const port = Number(process.argv[2] ?? 9455)
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
const ctx = browser.contexts()[0]
const mini = ctx.pages().find((p) => p.url().includes('mini.html'))
if (!mini) {
  console.log('没有找到小窗页面')
  process.exit(3)
}
const key = ''
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const bounds = () => mini.evaluate((k) => window.api.mini.pos(k), key)
const metrics = () =>
  mini.evaluate(() => ({
    clientW: document.documentElement.clientWidth,
    bodyW: Math.round(document.body.getBoundingClientRect().width),
    scale: Number(visualViewport.scale.toFixed(3)),
  }))

const cdp = await ctx.newCDPSession(mini)
const send = (m, p) => Promise.race([cdp.send(m, p), new Promise((r) => setTimeout(r, 1200))])

console.log('--- 1) 拖动')
const b0 = await bounds()
const box = await mini.evaluate(() => {
  const r = document.querySelector('.mini-drag').getBoundingClientRect()
  return { x: r.x, y: r.y, w: r.width, h: r.height }
})
const sx = Math.round(box.x + box.w / 2)
const sy = Math.round(box.y + Math.min(box.h - 4, 14))
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: sx, y: sy, button: 'left', clickCount: 1, buttons: 1 })
for (let i = 1; i <= 5; i++) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: sx - i * 14, y: sy - i * 6, button: 'left', buttons: 1 })
  await sleep(60)
}
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: sx - 70, y: sy - 30, button: 'left', clickCount: 1, buttons: 0 })
await sleep(300)
const b1 = await bounds()
console.log('拖动前', JSON.stringify(b0), '拖动后', JSON.stringify(b1))
console.log(b0.width === b1.width && b0.height === b1.height ? '✓ 尺寸未变' : '✗ 尺寸变了')

console.log('--- 2) Ctrl+滚轮')
const m0 = await metrics()
await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 150, y: 150, deltaX: 0, deltaY: -240, modifiers: 2 })
await sleep(400)
const m1 = await metrics()
console.log('滚轮前', JSON.stringify(m0), '滚轮后', JSON.stringify(m1))
console.log(m0.clientW === m1.clientW && m1.scale === 1 ? '✓ 页面没有被放大' : '✗ 页面被放大了')

console.log('--- 3) Ctrl+=')
for (const [type] of [['keyDown'], ['keyUp']]) {
  await send('Input.dispatchKeyEvent', { type, modifiers: 2, key: '=', code: 'Equal', windowsVirtualKeyCode: 187 })
  await sleep(120)
}
await sleep(300)
const m2 = await metrics()
console.log('Ctrl+= 之后', JSON.stringify(m2))
console.log(m2.clientW === m0.clientW && m2.scale === 1 ? '✓ 没有缩放' : '✗ 被缩放了')

await browser.close()
process.exit(0)
