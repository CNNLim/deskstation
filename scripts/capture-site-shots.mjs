// 抓官网素材：干净的浏览页 / 设置页 / 品牌菜单展开
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const OUT = join(process.cwd(), 'site', 'assets')
mkdirSync(OUT, { recursive: true })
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
const send = (method, params = {}, timeoutMs = 8000) =>
  new Promise((res, rej) => {
    const id = ++seq
    const t = setTimeout(() => { pend.delete(id); rej(new Error(method + ' 超时')) }, timeoutMs)
    pend.set(id, (d) => { clearTimeout(t); d.error ? rej(new Error(method + ': ' + d.error.message)) : res(d.result) })
    ws.send(JSON.stringify({ id, method, params }))
  })
const ev = async (e) => (await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true })).result.value
const shot = async (name) => {
  console.log('准备截图', name)
  const r = await send('Page.captureScreenshot', { format: 'png' }, 15000)
  writeFileSync(join(OUT, name), Buffer.from(r.data, 'base64'))
  console.log('素材', name)
}

await send('Runtime.enable')
await send('Page.enable')
await sleep(1200)

// 关掉重装弹窗
await ev(`(() => { const b=[...document.querySelectorAll('button')].find(x=>(x.textContent||'').includes('沿用上次的使用习惯')); if(b) b.click(); return 1 })()`)
await sleep(1500)

// 1) 浏览页（桌面）
await ev(`(() => { const t=[...document.querySelectorAll('nav button')].find(b=>(b.textContent||'').trim()==='浏览'); t && t.click(); return 1 })()`)
await sleep(900)
await ev(`(() => { const el=[...document.querySelectorAll('*')].filter(e=>(e.textContent||'').trim()==='收纳文件夹' && e.children.length<=3).pop(); el && el.click(); return 1 })()`)
await sleep(1200)
await ev(`(() => { const b=[...document.querySelectorAll('button')].find(x=>(x.textContent||'').trim()==='图标'); b && b.click(); return 1 })()`)
await sleep(1000)
await shot('app-browse.png')

// 2) 品牌菜单展开（体现「检查更新/关于/退出」）
await ev(`(() => { const b=document.querySelector('[data-brand="1"]'); b && b.closest('button').click(); return 1 })()`)
await sleep(700)
await shot('app-menu.png')
await ev(`document.body.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))`)
await sleep(400)

// 3) 设置页
await ev(`(() => { const t=[...document.querySelectorAll('nav button')].find(b=>(b.textContent||'').trim()==='设置'); t && t.click(); return 1 })()`)
await sleep(1100)
await shot('app-settings.png')

ws.close()
