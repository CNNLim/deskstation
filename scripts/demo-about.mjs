// 打开「关于 DeskStation」面板并截图
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const PORT = Number(process.argv[2] ?? 9222)
const OUT = join(process.env['USERPROFILE'] ?? '.', 'Desktop', '0.2.0-更新演示')
mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const targets = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json())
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
const evaluate = async (e) => {
  const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true })
  return r.result.value
}

await send('Runtime.enable')
await send('Page.enable')
await sleep(1000)

await evaluate(`(() => { const b = document.querySelector('[data-brand="1"]'); b && b.closest('button').click(); return true })()`)
await sleep(600)
await evaluate(`(() => {
  const el = [...document.querySelectorAll('[role="menu"] .menu-item')].find(x => (x.textContent||'').includes('关于'))
  if (!el) return false
  el.click()
  return true
})()`)
await sleep(1200)

const text = await evaluate(`(() => { const d=document.querySelector('[role="dialog"]'); return d ? (d.innerText||'').slice(0,400) : null })()`)
console.log('关于面板:\n' + (text ?? '(没打开)'))

const r = await send('Page.captureScreenshot', { format: 'png' })
const f = join(OUT, '7-关于面板.png')
writeFileSync(f, Buffer.from(r.data, 'base64'))
console.log('截图', f)

await evaluate(`(() => { const b=[...document.querySelectorAll('[role="dialog"] button')].find(x=>(x.textContent||'').trim()==='关闭'); b && b.click() })()`)
ws.close()
