// 收尾：把演示用的临时更新源地址清空，并确认检查结果为「已是最新」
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
await sleep(600)
console.log('清空更新源地址:', JSON.stringify(await ev(`window.api.update.setUrl('')`)))
const info = await ev(`window.api.update.info()`)
console.log('当前信息:', JSON.stringify(info))
const check = await ev(`window.api.update.check(true)`)
console.log('检查结果:', JSON.stringify(check))
ws.close()
