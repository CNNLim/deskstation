// 验证「关于」打开官网：走真实 IPC，并检查打开方式与目标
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
    const t = setTimeout(() => { pend.delete(id); rej(new Error(method + ' 超时')) }, 10000)
    pend.set(id, (d) => { clearTimeout(t); d.error ? rej(new Error(d.error.message)) : res(d.result) })
    ws.send(JSON.stringify({ id, method, params }))
  })
const ev = async (e) => {
  const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true })
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 200))
  return r.result.value
}

await send('Runtime.enable')
await sleep(900)

console.log('site:info →', JSON.stringify(await ev(`window.api.site.info()`)))
const r = await ev(`window.api.site.open()`)
console.log('site:open →', JSON.stringify(r))
console.log(r && r.ok ? 'PASS 已打开官网' : 'FAIL 打不开')

// 顺便确认真实菜单项还存在（检查更新 / 关于 / 退出）
await ev(`(() => { const b = document.querySelector('[data-brand="1"]'); b && b.closest('button').click(); return 1 })()`)
await sleep(600)
const items = await ev(`[...document.querySelectorAll('[role="menu"] .menu-item')].map(x => (x.textContent||'').trim())`)
console.log('菜单项:', JSON.stringify(items))
await ev(`document.body.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))`)
ws.close()
