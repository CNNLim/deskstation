// 验证「远程清单只写 file」也能出现下载按钮，并且下载后文件名是解码后的中文名
import { writeFileSync, mkdirSync, existsSync, readdirSync, statSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const PORT = Number(process.argv[2] ?? 9225)
const OUT = join(process.env['USERPROFILE'] ?? '.', 'Desktop', '0.2.3-联网下载演示')
mkdirSync(OUT, { recursive: true })
const UPDATES = join(process.env['USERPROFILE'] ?? '.', 'DeskStation', 'data', 'updates')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// 清掉之前下载的乱码文件，避免误判
for (const f of readdirSync(UPDATES)) {
  if (f.includes('%')) rmSync(join(UPDATES, f), { force: true })
}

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
const send = (method, params = {}, timeoutMs = 60000) =>
  new Promise((res, rej) => {
    const id = ++seq
    const timer = setTimeout(() => { pend.delete(id); rej(new Error(method + ' 超时')) }, timeoutMs)
    pend.set(id, (d) => { clearTimeout(timer); d.error ? rej(new Error(d.error.message)) : res(d.result) })
    ws.send(JSON.stringify({ id, method, params }))
  })
const ev = async (e, t = 60000) => {
  const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true }, t)
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 200))
  return r.result.value
}
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' }, 20000)
  const f = join(OUT, name + '.png')
  writeFileSync(f, Buffer.from(r.data, 'base64'))
  console.log('截图', f)
}
const centerOf = (sel, text) =>
  ev(`(() => {
    const list = [...document.querySelectorAll(${JSON.stringify(sel)})]
    const el = ${text ? `list.find(x => (x.textContent||'').includes(${JSON.stringify(text)}))` : 'list[0]'}
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: Math.round(r.left + r.width/2), y: Math.round(r.top + r.height/2) }
  })()`)
const realClick = async (p) => {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, button: 'none', buttons: 0 })
  await sleep(80)
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', buttons: 1, clickCount: 1 })
  await sleep(80)
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', buttons: 0, clickCount: 1 })
}

await send('Runtime.enable')
await send('Page.enable')
await sleep(1200)

// 这个数据目录里有重装标记，会先弹「沿用 / 全新开始」，先选沿用
const dismissed = await ev(`(() => {
  const b = [...document.querySelectorAll('button')].find(x => (x.textContent||'').includes('沿用上次的使用习惯'))
  if (!b) return false
  b.click()
  return true
})()`)
console.log('关闭重装弹窗:', dismissed)
await sleep(1500)

await ev(`window.api.update.setUrl('http://127.0.0.1:8791/latest.json')`)
const check = await ev(`window.api.update.check(true)`)
console.log('检查结果:', JSON.stringify(check))
console.log(check && check.url ? 'PASS 清单只写 file，推导出了下载地址' : 'FAIL 没推导出下载地址')

// 打开菜单 → 真实点击「检查更新」
await ev(`(() => { const b = document.querySelector('[data-brand="1"]'); b && b.closest('button').click(); return 1 })()`)
await sleep(600)
const item = await centerOf('[role="menu"] .menu-item', '检查更新')
await realClick(item)
await sleep(2000)
await shot('1-联网发现新版本')

// 真实点击「下载安装包」
const dlBtn = await centerOf('[role="dialog"] button', '下载安装包')
console.log('下载按钮:', JSON.stringify(dlBtn))
if (!dlBtn) {
  const text = await ev(`(() => { const d=document.querySelector('[role="dialog"]'); return d?(d.innerText||'').slice(0,240):'' })()`)
  console.log('FAIL 没有下载按钮，面板文字:\n' + text)
} else {
  await realClick(dlBtn)
  console.log('已点击下载，等待完成…')
  let file = null
  for (let i = 0; i < 60; i += 1) {
    await sleep(2000)
    const files = readdirSync(UPDATES).filter((f) => f.endsWith('.exe'))
    const done = files.find((f) => statSync(join(UPDATES, f)).size > 100 * 1024 * 1024)
    if (done) { file = done; break }
    const text = await ev(`(() => { const d=document.querySelector('[role="dialog"]'); return d?(d.innerText||'').slice(0,200):'' })()`)
    if (text && text.includes('下载完成')) { file = files[files.length - 1] ?? null; break }
  }
  await sleep(800)
  await shot('2-下载完成')
  if (file) {
    const p = join(UPDATES, file)
    const mb = Math.round(statSync(p).size / 1024 / 1024)
    console.log(`下载文件: ${file} (${mb} MB)`)
    console.log(file.includes('%') ? 'FAIL 文件名仍是编码形式' : 'PASS 文件名已正确解码')
    console.log(existsSync(p) ? 'PASS 安装包已落盘' : 'FAIL 没找到文件')
  } else {
    console.log('FAIL 没等到下载完成')
  }
}

ws.close()
