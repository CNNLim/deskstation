// 干净测量：先 Esc 清掉所有残留菜单，再右键一个文件，按「离点击点最近」匹配菜单。
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'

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
  return r.result.value
}
await send('Runtime.enable')
await send('Page.enable')

// 1) 清场：Esc + 点击空白处
for (let i = 0; i < 3; i += 1) {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await sleep(120)
}
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 900, y: 700, button: 'left', buttons: 1, clickCount: 1 })
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 900, y: 700, button: 'left', buttons: 0, clickCount: 1 })
await sleep(500)
console.log('清场后残留菜单数:', await evaluate(`document.querySelectorAll('[role="menu"]').length`))

// 2) 确保在收纳箱图标视图
await evaluate(`(() => { const t=[...document.querySelectorAll('nav button')].find(b=>(b.textContent||'').trim()==='浏览'); t && t.click() })()`)
await sleep(600)
await evaluate(`(() => {
  const box = [...document.querySelectorAll('*')].filter(e => (e.textContent||'').trim() === '收纳文件夹' && e.children.length <= 3).pop()
  box && box.click()
  const icon = [...document.querySelectorAll('button')].find(b => (b.textContent||'').trim() === '图标'); icon && icon.click()
})()`)
await sleep(1200)

const hit = await evaluate(`(() => {
  const els = [...document.querySelectorAll('[title]')].filter(el => {
    const t = el.getAttribute('title') || ''
    if (!t.includes('\\\\')) return false
    const r = el.getBoundingClientRect()
    return r.width > 40 && r.height > 40 && r.top > 90 && r.bottom < innerHeight - 1
  })
  if (!els.length) return null
  const el = els.sort((a,b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom)[0]
  const r = el.getBoundingClientRect()
  return { x: Math.round(r.left + r.width/2), y: Math.round(r.top + r.height/2), name: el.getAttribute('title') }
})()`)
console.log('目标:', JSON.stringify(hit))
if (!hit) throw new Error('没有可右键的文件图标')

await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: hit.x, y: hit.y, button: 'right', buttons: 2, clickCount: 1 })
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: hit.x, y: hit.y, button: 'right', buttons: 0, clickCount: 1 })
await sleep(900)

const menus = await evaluate(`(() => [...document.querySelectorAll('[role="menu"]')].map(el => {
  const r = el.getBoundingClientRect()
  const items = [...el.querySelectorAll('.menu-item, button')].map(b => (b.textContent||'').trim()).filter(Boolean)
  return { items, top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right),
           h: Math.round(r.height), vh: innerHeight, vw: innerWidth }
}))()`)
console.log('全部菜单:', JSON.stringify(menus, null, 1))
if (!menus.length) throw new Error('右键没有弹出菜单')

// 取左侧离点击点最近的那个 = 刚弹出的文件菜单
const mine = menus.sort((a, b) => Math.abs(a.left - hit.x) - Math.abs(b.left - hit.x))[0]
const ok = mine.top >= -0.5 && mine.left >= -0.5 && mine.bottom <= mine.vh + 0.5 && mine.right <= mine.vw + 0.5
console.log(`选中的菜单: left=${mine.left} top=${mine.top} bottom=${mine.bottom} 项=${mine.items.length}`)
console.log(ok ? 'PASS 文件右键菜单完整在窗口内' : 'FAIL 仍有溢出')

const shot = await send('Page.captureScreenshot', { format: 'png' })
const out = join(process.env['USERPROFILE'] ?? '.', 'Desktop', '0.1.98-右键菜单.png')
writeFileSync(out, Buffer.from(shot.data, 'base64'))
console.log('截图:', out)
ws.close()
if (!ok) process.exitCode = 1
