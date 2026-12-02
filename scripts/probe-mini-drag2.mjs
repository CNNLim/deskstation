/**
 * 探针 2：贴边自动收起（只剩一条）的小窗，长按拖动时会不会自己展开变大。
 *
 * 这是「长按拖动小窗自动缩放变大」最可能的现场：
 * 贴右边 + 自动收起后窗口只剩 10px 一条，用户按上去「长按」准备拖，
 * 悬停监视 180ms 后判定「鼠标停在细条上」→ 展开 → 窗口从 10px 变回完整宽度。
 */
import { chromium } from 'playwright'

const port = Number(process.argv[2] ?? 9444)
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
const ctx = browser.contexts()[0]
const mini = ctx.pages().find((p) => p.url().includes('mini.html'))
if (!mini) {
  console.log('没有找到小窗页面')
  process.exit(3)
}
const key = ''
const bounds = () => mini.evaluate((k) => window.api.mini.pos(k), key)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

console.log('贴右边 + 自动收起 + 收起状态')
await mini.evaluate((k) => window.api.mini.setDockEdge(k, 'right'), key)
await sleep(400)
await mini.evaluate((k) => window.api.mini.setAutoHide(k, true), key)
await sleep(400)
await mini.evaluate((k) => window.api.mini.setExpanded(k, false), key)
await sleep(600)
const strip = await bounds()
console.log('收起后 bounds', JSON.stringify(strip))

const cdp = await ctx.newCDPSession(mini)
const send = (m, p) => Promise.race([cdp.send(m, p), new Promise((r) => setTimeout(r, 1500))])
const x = Math.round((strip.width ?? 10) / 2)
const y = Math.round((strip.height ?? 300) / 2)
console.log('按下点(窗口坐标)', x, y)

await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1, buttons: 1 })
for (const wait of [120, 200, 300, 400]) {
  await sleep(wait)
  const b = await bounds()
  console.log(`按住 ${wait}ms 后 bounds=${JSON.stringify(b)}`)
  if (b.width > strip.width) {
    console.log(`★ 复现：按住不动，窗口自己从 ${strip.width}px 变成 ${b.width}px`)
    break
  }
}
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1, buttons: 0 })
await sleep(300)

// 复原：取消贴靠、恢复展开
await mini.evaluate((k) => window.api.mini.setAutoHide(k, false), key)
await mini.evaluate((k) => window.api.mini.setDockEdge(k, 'none'), key)
await sleep(300)
console.log('复原后 bounds', JSON.stringify(await bounds()))
await browser.close()
process.exit(0)
