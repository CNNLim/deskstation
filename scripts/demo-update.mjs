// 演示并取证：点左上角品牌 → 截图菜单 → 点「检查更新…」→ 截图结果
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const OUT = join(process.env['USERPROFILE'] ?? '.', 'Desktop', '0.2.0-更新演示')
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

// 0) 直接问主进程要一次真实结果（文本证据）
const direct = await evaluate(`window.api.update.check(true)`)
console.log('主进程检查结果:', JSON.stringify(direct))

// 1) 点品牌，截菜单
await evaluate(`(() => { const b = document.querySelector('[data-brand="1"]'); b && b.closest('button').click(); return true })()`)
await sleep(700)
const menu = await evaluate(`(() => {
  const el = [...document.querySelectorAll('[role="menu"]')].pop()
  if (!el) return null
  const r = el.getBoundingClientRect()
  return { items: [...el.querySelectorAll('.menu-item')].map(x => (x.textContent||'').trim()),
           top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), vh: innerHeight }
})()`)
console.log('品牌菜单:', JSON.stringify(menu))
await shot('1-品牌菜单')

// 2) 点「检查更新…」
await evaluate(`(() => {
  const el = [...document.querySelectorAll('[role="menu"] .menu-item')].find(x => (x.textContent||'').includes('检查更新'))
  if (!el) return false
  el.click()
  return true
})()`)
await sleep(2500)
const dialog = await evaluate(`(() => {
  const d = document.querySelector('[role="dialog"]')
  if (!d) return null
  return { text: (d.innerText || '').slice(0, 600) }
})()`)
console.log('更新面板文字:\n' + (dialog ? dialog.text : '(没打开)'))
await shot('2-检查更新结果')

// 3) 关掉面板，回到主界面
await evaluate(`(() => { const b=[...document.querySelectorAll('[role="dialog"] button')].find(x=>(x.textContent||'').trim()==='关闭'); b && b.click() })()`)
await sleep(500)
await shot('3-主界面')

ws.close()
