// 用 CDP WebSocket 直接驱动：真右键一个图标 → 量菜单矩形 → 截图。
// 不用 playwright，避免 connectOverCDP 卡住。
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const targets = await fetch('http://127.0.0.1:9222/json/list').then((r) => r.json())
const target = targets.find((t) => t.type === 'page' && t.title.includes('桌面工作站') && !t.title.includes('小窗'))
if (!target) throw new Error('没找到主窗口页面')

const ws = new WebSocket(target.webSocketDebuggerUrl)
let seq = 0
const pending = new Map()
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data)
  const cb = pending.get(m.id)
  if (cb) {
    pending.delete(m.id)
    cb(m)
  }
})
await new Promise((res, rej) => {
  ws.addEventListener('open', res, { once: true })
  ws.addEventListener('error', rej, { once: true })
})
const send = (method, params = {}) =>
  new Promise((res, rej) => {
    const id = ++seq
    pending.set(id, (m) => (m.error ? rej(new Error(method + ': ' + m.error.message)) : res(m.result)))
    ws.send(JSON.stringify({ id, method, params }))
  })
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300))
  return r.result.value
}

await send('Runtime.enable')
await send('Page.enable')
const title = await evaluate('document.title')
console.log('页面:', title)

// 先切到「浏览 → 收纳文件夹 → 图标视图」，保证有图标可点
const nav = await evaluate(`(() => {
  const pick = (pred) => [...document.querySelectorAll('button, [role="button"], a, li, div')].find(pred)
  const clicked = []
  const tab = [...document.querySelectorAll('button')].find(b => (b.textContent || '').trim() === '浏览')
  if (tab) { tab.click(); clicked.push('浏览') }
  return { clicked, url: location.href }
})()`)
console.log('导航:', JSON.stringify(nav))
await sleep(800)

const nav2 = await evaluate(`(() => {
  const boxes = [...document.querySelectorAll('*')].filter(el => (el.textContent || '').trim() === '收纳文件夹' && el.children.length <= 3)
  const box = boxes[boxes.length - 1]
  if (box) box.click()
  const icon = [...document.querySelectorAll('button')].find(b => (b.textContent || '').trim() === '图标')
  if (icon) icon.click()
  return { clickedInbox: !!box, clickedIcon: !!icon }
})()`)
console.log('导航2:', JSON.stringify(nav2))
await sleep(1200)

// 找到滚动容器滚到底，让图标贴近窗口下沿
await evaluate(`(() => {
  const all = [...document.querySelectorAll('div')]
  const sc = all.filter(el => el.scrollHeight > el.clientHeight + 40 && el.clientHeight > 300)
    .sort((a,b) => b.clientHeight - a.clientHeight)[0]
  if (sc) sc.scrollTop = sc.scrollHeight
  return sc ? { h: sc.clientHeight, top: sc.scrollTop } : null
})()`)
await sleep(700)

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
  return { x: Math.round(r.left + r.width/2), y: Math.round(r.top + r.height/2), bottom: Math.round(r.bottom), name: el.getAttribute('title'), vh: innerHeight }
})()`)
console.log('右键目标:', JSON.stringify(hit))
if (!hit) {
  const diag = await evaluate(`(() => {
    const titles = [...document.querySelectorAll('[title]')].slice(0, 12).map(el => el.getAttribute('title'))
    return { url: location.href, titles, text: (document.body.innerText || '').slice(0, 240) }
  })()`)
  console.log('诊断:', JSON.stringify(diag))
  throw new Error('视图里没有可右键的图标')
}

await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: hit.x, y: hit.y, button: 'right', buttons: 2, clickCount: 1 })
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: hit.x, y: hit.y, button: 'right', buttons: 0, clickCount: 1 })
await sleep(900)

const menu = await evaluate(`(() => {
  const els = [...document.querySelectorAll('[role="menu"]')]
  const el = els[els.length - 1]
  if (!el) return null
  const r = el.getBoundingClientRect()
  return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right),
           h: Math.round(r.height), items: el.querySelectorAll('.menu-item, button').length,
           scrollH: el.scrollHeight, clientH: el.clientHeight, vh: innerHeight, vw: innerWidth }
})()`)
console.log('菜单:', JSON.stringify(menu))
if (!menu) throw new Error('右键没有弹出菜单')

const okBottom = menu.bottom <= menu.vh + 0.5
const okTop = menu.top >= -0.5
const okRight = menu.right <= menu.vw + 0.5
console.log('结论:', okBottom && okTop && okRight ? 'PASS 菜单完整在窗口内' : 'FAIL 菜单超出窗口')

const shot = await send('Page.captureScreenshot', { format: 'png' })
const out = join(process.env['USERPROFILE'] ?? '.', 'Desktop', '0.1.96-右键菜单修复验证.png')
writeFileSync(out, Buffer.from(shot.data, 'base64'))
console.log('截图:', out)

ws.close()
if (!(okBottom && okTop && okRight)) process.exitCode = 1
