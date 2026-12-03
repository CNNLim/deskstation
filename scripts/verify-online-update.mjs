// 联网更新端到端验证：设置更新源地址 → 检查 → 下载 → 落盘确认
import { writeFileSync, mkdirSync, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'

const PORT = Number(process.argv[2] ?? 9225)
const URL_SRC = `http://127.0.0.1:8791/latest.json`
const OUT = join(process.env['USERPROFILE'] ?? '.', 'Desktop', '0.2.2-联网更新演示')
mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const targets = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json())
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
const send = (method, params = {}, timeoutMs = 30000) =>
  new Promise((res, rej) => {
    const id = ++seq
    const timer = setTimeout(() => { pend.delete(id); rej(new Error(method + ' 超时')) }, timeoutMs)
    pend.set(id, (d) => { clearTimeout(timer); d.error ? rej(new Error(method + ': ' + d.error.message)) : res(d.result) })
    ws.send(JSON.stringify({ id, method, params }))
  })
const ev = async (expr, timeoutMs = 30000) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }, timeoutMs)
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 200))
  return r.result.value
}
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' }, 20000)
  const f = join(OUT, name + '.png')
  writeFileSync(f, Buffer.from(r.data, 'base64'))
  console.log('截图', f)
}

await send('Runtime.enable')
await send('Page.enable')
await sleep(1000)

// 1) 设置更新源地址（走真实接口）
const setRes = await ev(`window.api.update.setUrl(${JSON.stringify(URL_SRC)})`)
console.log('设置更新源:', JSON.stringify(setRes))

// 2) 检查更新（真实 HTTP 请求）
const check = await ev(`window.api.update.check(true)`)
console.log('检查结果:', JSON.stringify(check))

if (check && check.status === 'available') {
  console.log(`PASS 联网发现新版本 ${check.latest}（当前 ${check.current}，来源 ${check.source}）`)
} else {
  console.log('FAIL 没有发现新版本，实际状态:', check && check.status)
}

// 3) 走界面：打开面板截图
await ev(`(() => { const b = document.querySelector('[data-brand="1"]'); b && b.closest('button').click(); return 1 })()`)
await sleep(600)
const itemPos = await ev(`(() => {
  const el = [...document.querySelectorAll('[role="menu"] .menu-item')].find(x => (x.textContent||'').includes('检查更新'))
  if (!el) return null
  const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width/2), y: Math.round(r.top + r.height/2) }
})()`)
if (itemPos) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: itemPos.x, y: itemPos.y, button: 'none', buttons: 0 })
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: itemPos.x, y: itemPos.y, button: 'left', buttons: 1, clickCount: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: itemPos.x, y: itemPos.y, button: 'left', buttons: 0, clickCount: 1 })
  await sleep(2000)
  const text = await ev(`(() => { const d = document.querySelector('[role="dialog"]'); return d ? (d.innerText||'').slice(0,300) : '' })()`)
  console.log('面板文字:\n' + (text || '(空)'))
  await shot('1-联网发现新版本')
}

// 4) 下载安装包（真下载 108MB，走 HTTP）
console.log('开始下载…')
const t0 = Date.now()
const dl = await ev(`window.api.update.download(${JSON.stringify(`http://127.0.0.1:8791/${encodeURIComponent('桌面工作站-测试版-0.2.2.exe')}`)}, ${JSON.stringify(check && check.latest ? check.latest : '0.2.2')})`, 180000)
console.log('下载结果:', JSON.stringify(dl), '耗时', Math.round((Date.now() - t0) / 1000) + 's')

if (dl && dl.ok && dl.file) {
  const size = existsSync(dl.file) ? Math.round(statSync(dl.file).size / 1024 / 1024) : 0
  console.log(`PASS 安装包已下载到本地：${dl.file}（${size} MB）`)
} else {
  console.log('FAIL 下载失败:', JSON.stringify(dl))
}

ws.close()
