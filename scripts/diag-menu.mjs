// 诊断：右键后把每个 [role=menu] 的身份、内联样式、计算样式都打出来
import { join } from 'node:path'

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
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 200))
  return r.result.value
}
await send('Runtime.enable')
await send('Page.enable')

// 关闭已有菜单，再切视图
await evaluate(`document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`)
await sleep(300)
await evaluate(`(() => {
  const tab = [...document.querySelectorAll('button')].find(b => (b.textContent||'').trim() === '浏览'); tab && tab.click()
})()`)
await sleep(600)
await evaluate(`(() => {
  const box = [...document.querySelectorAll('*')].filter(el => (el.textContent||'').trim() === '收纳文件夹' && el.children.length <= 3).pop()
  box && box.click()
  const icon = [...document.querySelectorAll('button')].find(b => (b.textContent||'').trim() === '图标'); icon && icon.click()
})()`)
await sleep(1000)
await evaluate(`(() => {
  const sc = [...document.querySelectorAll('div')].filter(el => el.scrollHeight > el.clientHeight + 40 && el.clientHeight > 300).sort((a,b)=>b.clientHeight-a.clientHeight)[0]
  if (sc) sc.scrollTop = sc.scrollHeight
})()`)
await sleep(600)

const hit = await evaluate(`(() => {
  const els = [...document.querySelectorAll('[title]')].filter(el => {
    const t = el.getAttribute('title') || ''
    if (!t.includes('\\\\')) return false
    const r = el.getBoundingClientRect()
    return r.width > 40 && r.height > 40 && r.top > 80 && r.bottom < innerHeight - 1
  })
  if (!els.length) return null
  const el = els.sort((a,b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom)[0]
  const r = el.getBoundingClientRect()
  return { x: Math.round(r.left + r.width/2), y: Math.round(r.top + r.height/2) }
})()`)
console.log('目标:', JSON.stringify(hit))
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: hit.x, y: hit.y, button: 'right', buttons: 2, clickCount: 1 })
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: hit.x, y: hit.y, button: 'right', buttons: 0, clickCount: 1 })
await sleep(900)

const dump = await evaluate(`(() => {
  return [...document.querySelectorAll('[role="menu"]')].map((el) => {
    const r = el.getBoundingClientRect()
    const cs = getComputedStyle(el)
    return {
      cls: el.className,
      items: [...el.querySelectorAll('.menu-item, button')].map(b => (b.textContent||'').trim()).slice(0, 8),
      inline: el.getAttribute('style'),
      position: cs.position,
      top: cs.top, left: cs.left, maxH: cs.maxHeight, overflowY: cs.overflowY,
      rect: { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left) },
      parentCls: el.parentElement ? el.parentElement.className : '',
    }
  })
})()`)
console.log(JSON.stringify(dump, null, 2))
ws.close()
