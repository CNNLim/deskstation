/**
 * 探针：小窗拖动时窗口尺寸会不会自己变。
 *
 * 用户反馈「长按拖动小窗，小窗会自动缩放变大」。
 * 这里用 CDP 模拟一次真实拖动（按下 → 连续移动 → 松开），
 * 每一步都通过 mini.pos 读**窗口真实 bounds**，看宽高有没有变化。
 *
 * 用法：node scripts/probe-mini-drag.mjs [端口]
 */
import { chromium } from 'playwright'

const port = Number(process.argv[2] ?? 9444)
const deadline = setTimeout(() => {
  console.log('超时退出')
  process.exit(2)
}, 60_000)

const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
const ctx = browser.contexts()[0]
const mini = ctx.pages().find((p) => p.url().includes('mini.html'))
if (!mini) {
  console.log('没有找到小窗页面')
  process.exit(3)
}

const key = new URLSearchParams(new URL(mini.url()).search).get('key') ?? ''
console.log('小窗 key =', JSON.stringify(key))

const bounds = async () => mini.evaluate((k) => window.api.mini.pos(k), key)
const b0 = await bounds()
console.log('起始 bounds', JSON.stringify(b0))

// 拖动的落点：小窗顶部标题栏（.mini-drag 区域里的空白）
const box = await mini.evaluate(() => {
  const el = document.querySelector('.mini-drag')
  const r = el.getBoundingClientRect()
  return { x: r.x, y: r.y, w: r.width, h: r.height }
})
const startX = Math.round(box.x + box.w / 2)
const startY = Math.round(box.y + Math.min(box.h - 4, 14))
console.log('按下点', startX, startY)

const cdp = await ctx.newCDPSession(mini)
const send = (m, p) => Promise.race([cdp.send(m, p), new Promise((r) => setTimeout(r, 1500))])

await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: startX, y: startY, button: 'left', clickCount: 1, buttons: 1 })
await new Promise((r) => setTimeout(r, 300)) // 「长按」一下，等主进程的悬停/动画进来

let first = await bounds()
console.log('按下后 bounds', JSON.stringify(first))

for (let i = 1; i <= 6; i++) {
  await send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: startX + i * 12,
    y: startY + i * 8,
    button: 'left',
    buttons: 1,
  })
  await new Promise((r) => setTimeout(r, 60))
  const b = await bounds()
  const sizeChanged = b.width !== b0.width || b.height !== b0.height
  console.log(
    `移动#${i} bounds=${JSON.stringify(b)} 尺寸${sizeChanged ? '★变了 ' + b0.width + 'x' + b0.height + ' → ' + b.width + 'x' + b.height : '未变'}`,
  )
}

await send('Input.dispatchMouseEvent', {
  type: 'mouseReleased',
  x: startX + 72,
  y: startY + 48,
  button: 'left',
  clickCount: 1,
  buttons: 0,
})
await new Promise((r) => setTimeout(r, 500))
const last = await bounds()
console.log('松手后 bounds', JSON.stringify(last))
console.log(
  last.width !== b0.width || last.height !== b0.height
    ? `★结论：拖动过程中小窗尺寸被改了（${b0.width}x${b0.height} → ${last.width}x${last.height}）`
    : '结论：尺寸全程未变（本机复现不出）',
)

clearTimeout(deadline)
await browser.close()
process.exit(0)
