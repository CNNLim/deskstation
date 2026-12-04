/**
 * 重拍官网截图：用公共演示目录（C:\Users\Public\DeskStation-Demo）+ 无二维码的设置页。
 * 全程不碰用户真实文件：只临时加一个「收纳箱」指向演示目录，拍完立刻移除。
 */
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const OUT = join(process.cwd(), 'site', 'assets')
mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const targets = await fetch('http://127.0.0.1:9222/json/list').then((r) => r.json())
const target = targets.find((t) => t.type === 'page' && t.title.includes('桌面工作站') && !t.title.includes('小窗'))
if (!target) throw new Error('没有主窗口页面')

const ws = new WebSocket(target.webSocketDebuggerUrl)
let seq = 0
const pend = new Map()
ws.addEventListener('message', (ev) => {
  const d = JSON.parse(ev.data)
  const cb = pend.get(d.id)
  if (cb) { pend.delete(d.id); cb(d) }
})
await new Promise((res) => ws.addEventListener('open', res, { once: true }))
const send = (method, params = {}, timeoutMs = 15000) =>
  new Promise((res, rej) => {
    const id = ++seq
    const t = setTimeout(() => { pend.delete(id); rej(new Error(method + ' 超时')) }, timeoutMs)
    pend.set(id, (d) => { clearTimeout(t); d.error ? rej(new Error(method + ': ' + d.error.message)) : res(d.result) })
    ws.send(JSON.stringify({ id, method, params }))
  })
const ev = async (e) => {
  const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true })
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300))
  return r.result.value
}
const shot = async (name) => {
  console.log('截图', name)
  const r = await send('Page.captureScreenshot', { format: 'png' }, 20000)
  writeFileSync(join(OUT, name), Buffer.from(r.data, 'base64'))
}

await send('Runtime.enable')
await send('Page.enable')
await sleep(1000)

// 1) 记下原状态，挂一个演示收纳箱
const before = await ev(`window.api.inbox.list()`)
console.log('原收纳箱:', JSON.stringify(before))
const added = await ev(`window.api.inbox.add('演示收纳箱', 'C:\\\\Users\\\\Public\\\\DeskStation-Demo')`)
console.log('新增演示收纳箱:', JSON.stringify(added))
if (!added || !added.ok) throw new Error('添加演示收纳箱失败')
const demoId = added.id
await ev(`window.api.inbox.setActive(${JSON.stringify(demoId)})`)
await sleep(600)
// 渲染层缓存了旧的收纳箱路径，刷新一次让它重新读 paths.inbox
await ev('location.reload()').catch(() => {})
await sleep(3000)

try {
  // 2) 浏览页（图标视图）
  await ev(`(() => { const t=[...document.querySelectorAll('nav button')].find(b=>(b.textContent||'').trim()==='浏览'); t && t.click(); return 1 })()`)
  await sleep(900)
  await ev(`(() => { const el=[...document.querySelectorAll('*')].filter(e=>(e.textContent||'').trim()==='收纳文件夹' && e.children.length<=3).pop(); el && el.click(); return 1 })()`)
  await sleep(1200)
  await ev(`(() => { const b=[...document.querySelectorAll('button')].find(x=>(x.textContent||'').trim()==='图标'); b && b.click(); return 1 })()`)
  await sleep(1200)
  await shot('app-browse.png')

  // 3) 品牌菜单展开
  await ev(`(() => { const b=document.querySelector('[data-brand="1"]'); b && b.closest('button').click(); return 1 })()`)
  await sleep(700)
  await shot('app-menu.png')
  await ev(`document.body.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))`)
  await sleep(500)

  // 4) 设置页：小窗与待办（这页没有二维码、没有个人路径）
  await ev(`(() => { const t=[...document.querySelectorAll('nav button')].find(b=>(b.textContent||'').trim()==='设置'); t && t.click(); return 1 })()`)
  await sleep(1200)
  await ev(`(() => {
    const el = [...document.querySelectorAll('*')].find(e => (e.textContent||'').trim() === '小窗与待办' && e.children.length === 0)
    if (el) el.click()
    return !!el
  })()`)
  await sleep(1200)
  // 关掉可能残留的菜单，避免设置页截图里压着一个下拉框
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await sleep(500)
  await shot('app-settings.png')
} finally {
  // 5) 还原：切回原收纳箱并移除演示条目
  const activeId = before && before.activeId ? before.activeId : ''
  if (activeId) await ev(`window.api.inbox.setActive(${JSON.stringify(activeId)})`)
  await ev(`window.api.inbox.remove(${JSON.stringify(demoId)})`)
  await sleep(600)
  const after = await ev(`window.api.inbox.list()`)
  console.log('还原后收纳箱:', JSON.stringify(after))
  ws.close()
}
