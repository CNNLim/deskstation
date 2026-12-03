// 直接验证：用「推导出的 percent-encoded URL」下载 → 落盘文件名必须是解码后的中文名
import { readdirSync, statSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const UPDATES = join(process.env['USERPROFILE'] ?? '.', 'DeskStation', 'data', 'updates')

const targets = await fetch('http://127.0.0.1:9225/json/list').then((r) => r.json())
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
const send = (method, params = {}, timeoutMs = 180000) =>
  new Promise((res, rej) => {
    const id = ++seq
    const t = setTimeout(() => { pend.delete(id); rej(new Error(method + ' 超时')) }, timeoutMs)
    pend.set(id, (d) => { clearTimeout(t); d.error ? rej(new Error(d.error.message)) : res(d.result) })
    ws.send(JSON.stringify({ id, method, params }))
  })
const ev = async (e, t = 180000) => {
  const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true }, t)
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 200))
  return r.result.value
}

await send('Runtime.enable')
await sleep(800)

// 清掉编码名残留
for (const f of readdirSync(UPDATES)) if (f.includes('%')) rmSync(join(UPDATES, f), { force: true })

const check = await ev(`window.api.update.check(true)`)
console.log('检查:', JSON.stringify({ status: check.status, latest: check.latest, file: check.file, url: check.url }))

const t0 = Date.now()
const dl = await ev(`window.api.update.download(${JSON.stringify(check.url)}, ${JSON.stringify(check.latest)})`)
console.log('下载耗时', Math.round((Date.now() - t0) / 1000) + 's', '结果:', JSON.stringify(dl))

const name = dl && dl.file ? dl.file.split('\\').pop() : ''
const mb = dl && dl.file ? Math.round(statSync(dl.file).size / 1024 / 1024) : 0
console.log('落盘文件名:', name, '|', mb, 'MB')
console.log(name.includes('%') ? 'FAIL 文件名仍是 percent-encoded' : 'PASS 文件名已正确解码')
ws.close()
