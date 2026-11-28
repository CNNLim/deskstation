import { _electron as electron } from 'playwright'
const app = await electron.launch({ args: ['.'], cwd: process.cwd(), env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined } })
const main = await app.firstWindow()
await main.waitForLoadState('domcontentloaded')
await main.waitForTimeout(3500)
const b = await app.evaluate(({ BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows().find(x => x.webContents.getURL().includes('mini.html') && !x.webContents.getURL().includes('folder='))
  if (!w) return null
  w.setBounds({ x: 700, y: 240, width: 320, height: 420 })
  return w.getBounds()
})
console.log('MINI_BOUNDS=' + JSON.stringify(b))
// 让进程保持运行，等外部用真实鼠标点击
await new Promise(r => setTimeout(r, 120000))
await app.close()
