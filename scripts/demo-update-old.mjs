// 对「演示用旧版」（标注 0.1.99 的真 0.2.0 产物）跑一次检查更新，拍下「发现新版本」界面。
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const PORT = 9224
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
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300))
  return r.result.value
}
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' })
  const f = join(OUT, name + '.png')
  writeFileSync(f, Buffer.from(r.data, 'base64'))
  console.log('截图', f)
}

await send('Runtime.enable')
await send('Page.enable')
await sleep(800)

const direct = await evaluate(`window.api.update.check(true)`)
console.log('旧版检查结果:', JSON.stringify(direct))

await evaluate(`(() => { const b = document.querySelector('[data-brand="1"]'); b && b.closest('button').click(); return true })()`)
await sleep(700)
await shot('4-发现新版本-品牌菜单')

await evaluate(`(() => {
  const el = [...document.querySelectorAll('[role="menu"] .menu-item')].find(x => (x.textContent||'').includes('检查更新'))
  if (!el) return false
  el.click()
  return true
})()`)
await sleep(2500)
const dialog = await evaluate(`(() => {
  const d = document.querySelector('[role="dialog"]')
  return d ? (d.innerText || '').slice(0, 500) : null
})()`)
console.log('更新面板文字:\n' + (dialog ?? '(没打开)'))
await shot('5-发现新版本-面板')

await evaluate(`(() => { const b=[...document.querySelectorAll('[role="dialog"] button')].find(x=>(x.textContent||'').trim()==='关闭'); b && b.click() })()`)
await sleep(400)
ws.close()
