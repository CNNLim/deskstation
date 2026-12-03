/**
 * 真实鼠标点按验证。
 *
 * 打开菜单用 DOM click（那一步已经证明没问题），**菜单项用真实鼠标事件**点击 ——
 * 这才是用户手点的路径，也是之前"点了没反应"的位置。
 * 每个 CDP 调用都带超时，卡住会直接报出来而不是无声挂死。
 */
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const PORT = Number(process.argv[2] ?? 9222)
const OUT = join(process.env['USERPROFILE'] ?? '.', 'Desktop', '0.2.2-点击验证')
mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const targets = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json())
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
const send = (method, params = {}, timeoutMs = 8000) =>
  new Promise((res, rej) => {
    const id = ++seq
    const timer = setTimeout(() => {
      pending.delete(id)
      rej(new Error(`${method} 超时 ${timeoutMs}ms`))
    }, timeoutMs)
    pending.set(id, (m) => {
      clearTimeout(timer)
      if (m.error) rej(new Error(method + ': ' + m.error.message))
      else res(m.result)
    })
    ws.send(JSON.stringify({ id, method, params }))
  })
const evaluate = async (e) => {
  const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true })
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 200))
  return r.result.value
}
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' }, 15000)
  const f = join(OUT, name + '.png')
  writeFileSync(f, Buffer.from(r.data, 'base64'))
  console.log('截图', f)
}
const realClick = async (x, y) => {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 })
  await sleep(80)
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 })
  await sleep(80)
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 })
}
const centerOf = (sel, text) =>
  evaluate(`(() => {
    const list = [...document.querySelectorAll(${JSON.stringify(sel)})]
    const el = ${text ? `list.find(x => (x.textContent||'').includes(${JSON.stringify(text)}))` : 'list[0]'}
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: Math.round(r.left + r.width/2), y: Math.round(r.top + r.height/2) }
  })()`)

await send('Runtime.enable')
await send('Page.enable')
await sleep(1000)

// 1) 打开菜单（DOM 点击，已验证可用）
await evaluate(`(() => { const b = document.querySelector('[data-brand="1"]'); b && b.closest('button').click(); return true })()`)
await sleep(700)
const items = await evaluate(`[...document.querySelectorAll('[role="menu"] .menu-item')].map(x => (x.textContent||'').trim())`)
console.log('菜单项:', JSON.stringify(items))
const menuParent = await evaluate(`(() => { const m = document.querySelector('[role="menu"]'); return m ? m.parentElement.tagName : '' })()`)
console.log('菜单挂载在:', menuParent, menuParent === 'BODY' ? '(已脱离顶栏拖动区)' : '(仍在顶栏里)')
await shot('1-菜单')

// 2) 真实鼠标点「检查更新…」
const check = await centerOf('[role="menu"] .menu-item', '检查更新')
console.log('检查更新坐标:', JSON.stringify(check))
try {
  await realClick(check.x, check.y)
  await sleep(1800)
  const text = await evaluate(`(() => { const d = document.querySelector('[role="dialog"]'); return d ? (d.innerText||'').slice(0,400) : '' })()`)
  console.log(text ? 'PASS 面板已打开，内容长度 ' + text.length : 'FAIL 点了没反应（没有弹窗）')
  console.log('面板文字:\n' + (text || '(空)'))
  await shot('2-真实点击-检查更新')
} catch (e) {
  console.log('点击阶段出错:', String(e))
}

// 3) 关掉 → 真实点「关于」
try {
  const closeBtn = await centerOf('[role="dialog"] button', '关闭')
  if (closeBtn) await realClick(closeBtn.x, closeBtn.y)
  await sleep(500)
  await evaluate(`(() => { const b = document.querySelector('[data-brand="1"]'); b && b.closest('button').click(); return true })()`)
  await sleep(600)
  const about = await centerOf('[role="menu"] .menu-item', '关于')
  if (about) {
    await realClick(about.x, about.y)
    await sleep(1500)
    const t = await evaluate(`(() => { const d = document.querySelector('[role="dialog"]'); return d ? (d.innerText||'').slice(0,400) : '' })()`)
    console.log(t ? 'PASS 关于面板有内容' : 'FAIL 关于点了没反应')
    console.log('关于内容:\n' + (t || '(空)'))
    await shot('3-真实点击-关于')
  }
} catch (e) {
  console.log('关于阶段出错:', String(e))
}

ws.close()
