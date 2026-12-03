// 关掉重装弹窗后，用真实 3 倍像素密度渲染截取品牌标识（不是拉伸放大）
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const OUT = join(process.env['USERPROFILE'] ?? '.', 'Desktop', '0.2.4-图标核对')
mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const targets = await fetch('http://127.0.0.1:9222/json/list').then((r) => r.json())
const target = targets.find((t) => t.type === 'page' && t.title.includes('桌面工作站') && !t.title.includes('小窗'))
const ws = new WebSocket(target.webSocketDebuggerUrl)
let seq = 0
const pend = new Map()
ws.addEventListener('message', (ev) => {
  const d = JSON.parse(ev.data)
  const cb = pend.get(d.id)
  if (cb) { pend.delete(d.id); cb(d) }
})
await new Promise((res) => ws.addEventListener('open', res, { once: true }))
const send = (method, params = {}) =>
  new Promise((res, rej) => {
    const id = ++seq
    pend.set(id, (d) => (d.error ? rej(new Error(d.error.message)) : res(d.result)))
    ws.send(JSON.stringify({ id, method, params }))
  })
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true })).result.value

await send('Runtime.enable')
await send('Page.enable')
await sleep(1200)

const dismissed = await ev(`(() => {
  const b = [...document.querySelectorAll('button')].find(x => (x.textContent||'').includes('沿用上次的使用习惯'))
  if (!b) return false
  b.click()
  return true
})()`)
console.log('关闭重装弹窗:', dismissed)
await sleep(1600)

const box = await ev(`(() => {
  const el = document.querySelector('[data-brand="1"]')
  if (!el) return null
  const r = el.getBoundingClientRect()
  return { x: Math.round(r.left) - 2, y: Math.round(r.top) - 2, width: Math.round(r.width) + 4, height: Math.round(r.height) + 4 }
})()`)
console.log('品牌区域:', JSON.stringify(box))

// 3 倍像素密度：让 Chromium 真的按高分辨率重绘，而不是把截图拉伸
await send('Emulation.setDeviceMetricsOverride', {
  width: 1280,
  height: 822,
  deviceScaleFactor: 3,
  mobile: false,
})
await sleep(800)

const zoom = await send('Page.captureScreenshot', {
  format: 'png',
  clip: { x: box.x, y: box.y, width: box.width, height: box.height, scale: 1 },
})
writeFileSync(join(OUT, '3-品牌标识-3倍渲染.png'), Buffer.from(zoom.data, 'base64'))
await send('Emulation.clearDeviceMetricsOverride')
console.log('已保存 3 倍渲染截图')

const full = await send('Page.captureScreenshot', { format: 'png' })
writeFileSync(join(OUT, '4-主界面.png'), Buffer.from(full.data, 'base64'))
ws.close()
