// 把三个右键菜单都实测一遍：侧栏收纳文件夹 / 文件夹项 / 文件项，确认都在窗口内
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

const closeMenu = () => evaluate(`document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`)

async function rightClickAt(point) {
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'right', buttons: 2, clickCount: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'right', buttons: 0, clickCount: 1 })
  await sleep(900)
  return evaluate(`(() => {
    const menus = [...document.querySelectorAll('[role="menu"]')]
    const el = menus[menus.length - 1]
    if (!el) return null
    const r = el.getBoundingClientRect()
    return {
      items: [...el.querySelectorAll('.menu-item, button')].map(b => (b.textContent||'').trim()).filter(Boolean).length,
      top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right),
      vh: innerHeight, vw: innerWidth,
      inside: r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth,
    }
  })()`)
}

await closeMenu(); await sleep(300)
await evaluate(`(() => { const t = [...document.querySelectorAll('button')].find(b => (b.textContent||'').trim() === '浏览'); t && t.click() })()`)
await sleep(800)

const results = []

// 1) 侧栏「收纳文件夹」
const inbox = await evaluate(`(() => {
  const el = [...document.querySelectorAll('*')].filter(e => (e.textContent||'').trim() === '收纳文件夹' && e.children.length <= 3).pop()
  if (!el) return null
  const r = el.getBoundingClientRect()
  return { x: Math.round(r.left + 40), y: Math.round(r.top + r.height/2) }
})()`)
if (inbox) { await rightClickAt(inbox); results.push(['侧栏 收纳文件夹', await evaluate(`(() => { const m=[...document.querySelectorAll('[role="menu"]')].pop(); if(!m) return null; const r=m.getBoundingClientRect(); return {items:m.querySelectorAll('.menu-item,button').length, top:Math.round(r.top), bottom:Math.round(r.bottom), vh:innerHeight, inside:r.top>=0&&r.bottom<=innerHeight} })()`)]); await closeMenu(); await sleep(400) }

// 2) 文件夹项（其它分组里的第一个文件夹）
const folder = await evaluate(`(() => {
  const els = [...document.querySelectorAll('[title]')].filter(el => {
    const t = el.getAttribute('title') || ''
    if (t.includes('\\\\') || !t) return false
    const r = el.getBoundingClientRect()
    return r.width > 40 && r.height > 40 && r.top > 80 && r.bottom < innerHeight - 1
  })
  if (!els.length) return null
  const el = els.sort((a,b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom)[0]
  const r = el.getBoundingClientRect()
  return { x: Math.round(r.left + r.width/2), y: Math.round(r.top + r.height/2), name: el.getAttribute('title') }
})()`)
if (folder) { await rightClickAt(folder); const m = await evaluate(`(() => { const ms=[...document.querySelectorAll('[role="menu"]')]; const el=ms[ms.length-1]; if(!el) return null; const r=el.getBoundingClientRect(); return {items:[...el.querySelectorAll('.menu-item,button')].length, top:Math.round(r.top), bottom:Math.round(r.bottom), vh:innerHeight, inside:r.top>=0&&r.left>=0&&r.bottom<=innerHeight&&r.right<=innerWidth} })()`); results.push([`文件夹 ${folder.name}`, m]); await closeMenu(); await sleep(400) }

// 3) 文件项（最底一行 .lnk）
const file = await evaluate(`(() => {
  const els = [...document.querySelectorAll('[title]')].filter(el => {
    const t = el.getAttribute('title') || ''
    if (!t.includes('\\\\')) return false
    const r = el.getBoundingClientRect()
    return r.width > 40 && r.height > 40 && r.top > 80 && r.bottom < innerHeight - 1
  })
  if (!els.length) return null
  const el = els.sort((a,b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom)[0]
  const r = el.getBoundingClientRect()
  return { x: Math.round(r.left + r.width/2), y: Math.round(r.top + r.height/2), name: el.getAttribute('title') }
})()`)
if (file) { await rightClickAt(file); const m = await evaluate(`(() => { const ms=[...document.querySelectorAll('[role="menu"]')]; const el=ms[ms.length-1]; if(!el) return null; const r=el.getBoundingClientRect(); return {items:[...el.querySelectorAll('.menu-item,button')].length, top:Math.round(r.top), bottom:Math.round(r.bottom), vh:innerHeight, inside:r.top>=0&&r.left>=0&&r.bottom<=innerHeight&&r.right<=innerWidth} })()`); results.push([`文件 ${file.name}`, m]) }

console.log('=== 三个菜单实测 ===')
let allOk = true
for (const [name, m] of results) {
  if (!m) { console.log(`${name}: 未打开`); allOk = false; continue }
  const ok = m.inside
  if (!ok) allOk = false
  console.log(`${name}: ${ok ? 'PASS' : 'FAIL'} 项=${m.items} top=${m.top} bottom=${m.bottom} 窗口高=${m.vh}`)
}
console.log(allOk ? '结论: 全部在窗口内' : '结论: 仍有溢出')
await closeMenu()
ws.close()
