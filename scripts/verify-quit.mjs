// 诊断并验证「退出」：打印菜单项坐标 → 真实鼠标点击 → 汇报结果
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const PORT = Number(process.argv[2] ?? 9222)

const targets = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json())
const target = targets.find((t) => t.type === 'page' && t.title.includes('桌面工作站') && !t.title.includes('小窗'))
if (!target) throw new Error('没有主窗口页面')

const ws = new WebSocket(target.webSocketDebuggerUrl)
let seq = 0
const pend = new Map()
ws.addEventListener('message', (ev) => {
  const d = JSON.parse(ev.data)
  const cb = pend.get(d.id)
  if (cb) {
    pend.delete(d.id)
    cb(d)
  }
})
await new Promise((res) => ws.addEventListener('open', res, { once: true }))
const send = (method, params = {}) =>
  new Promise((res, rej) => {
    const id = ++seq
    const timer = setTimeout(() => { pend.delete(id); rej(new Error(method + ' 超时')) }, 8000)
    pend.set(id, (d) => { clearTimeout(timer); d.error ? rej(new Error(method + ': ' + d.error.message)) : res(d.result) })
    ws.send(JSON.stringify({ id, method, params }))
  })
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
  if (r.exceptionDetails) throw new Error('页面异常: ' + JSON.stringify(r.exceptionDetails).slice(0, 200))
  return r.result.value
}

await send('Runtime.enable')
await sleep(1000)

// 打开菜单（DOM 点击）
await ev(`(() => { const b = document.querySelector('[data-brand="1"]'); if (!b) return 'no-brand'; b.closest('button').click(); return 'clicked' })()`)
await sleep(800)

const items = await ev(`(() => {
  const list = [...document.querySelectorAll('[role="menu"] .menu-item')]
  return list.map((x) => {
    const r = x.getBoundingClientRect()
    return { t: (x.textContent || '').trim(), x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) }
  })
})()`)
console.log('菜单项:', JSON.stringify(items))
if (!Array.isArray(items) || items.length === 0) throw new Error('菜单没打开')

const quit = items.find((i) => i.t === '退出')
if (!quit) throw new Error('没有退出项')
console.log('将点击退出项:', JSON.stringify(quit))

// 真实鼠标点击
await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: quit.x, y: quit.y, button: 'none', buttons: 0 })
await sleep(100)
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: quit.x, y: quit.y, button: 'left', buttons: 1, clickCount: 1 })
await sleep(100)
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: quit.x, y: quit.y, button: 'left', buttons: 0, clickCount: 1 })
console.log('已发送真实点击')

await sleep(2000)
// 若还没退出，看看菜单是否关闭、页面是否还在
try {
  const still = await ev(`({ menus: document.querySelectorAll('[role="menu"]').length, body: location.href })`)
  console.log('点击后页面状态:', JSON.stringify(still))
} catch (e) {
  console.log('页面已不可访问（可能已退出）:', String(e).slice(0, 120))
}
ws.close()
