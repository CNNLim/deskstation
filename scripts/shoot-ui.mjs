// 截主界面几个页签的图，用于评估视觉改动。
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const OUT = join(process.env['USERPROFILE'] ?? '.', 'Desktop', '0.1.98-UI')
mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const targets = await fetch('http://127.0.0.1:9222/json/list').then((r) => r.json())
const target = targets.find((t) => t.type === 'page' && t.title.includes('桌面工作站') && !t.title.includes('小窗'))
const ws = new WebSocket(target.webSocketDebuggerUrl)
let seq = 0
const pending = new Map()
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data)
  const cb = pending.get(m.id)
  if (cb) { pending.delete(m.id); cb(m) }
})
await new Promise((res) => ws.addEventListener('open', res, { once: true }))
const send = (method, params = {}) => new Promise((res, rej) => {
  const id = ++seq
  pending.set(id, (m) => (m.error ? rej(new Error(method + ': ' + m.error.message)) : res(m.result)))
  ws.send(JSON.stringify({ id, method, params }))
})
const evaluate = async (e) => (await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true })).result.value

await send('Runtime.enable')
await send('Page.enable')

const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' })
  const f = join(OUT, name + '.png')
  writeFileSync(f, Buffer.from(r.data, 'base64'))
  console.log('截图', f)
}

const clickTab = async (label) => {
  await evaluate(`(() => { const b=[...document.querySelectorAll('nav button')].find(x=>(x.textContent||'').trim()===${JSON.stringify(label)}); b && b.click() })()`)
  await sleep(900)
}

await sleep(600)

// 重装后会弹「沿用 / 全新开始」，先选沿用再截图
const dismissed = await evaluate(`(() => {
  const btn = [...document.querySelectorAll('button')].find(b => (b.textContent||'').includes('沿用上次的使用习惯'))
  if (!btn) return false
  btn.click()
  return true
})()`)
console.log('关闭重装弹窗:', dismissed)
await sleep(1500)
await shot('1-浏览-桌面')

await clickTab('浏览')
await evaluate(`(() => { const el=[...document.querySelectorAll('*')].filter(e=>(e.textContent||'').trim()==='收纳文件夹' && e.children.length<=3).pop(); el && el.click() })()`)
await sleep(1000)
await shot('2-浏览-收纳箱')

await clickTab('收纳')
await shot('3-收纳')

await clickTab('设置')
await shot('4-设置')

// 深色主题也看一眼
await evaluate(`document.documentElement.dataset.theme='dark'`)
await sleep(600)
await shot('5-深色-设置')
await evaluate(`document.documentElement.dataset.theme='light'`)
ws.close()
