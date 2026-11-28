import { _electron as electron } from 'playwright'
const app = await electron.launch({ args: ['.'], cwd: process.cwd(), env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined } })
const main = await app.firstWindow()
await main.waitForLoadState('domcontentloaded')
await main.waitForTimeout(3200)
const info = await app.evaluate(({ BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows().find(x => x.webContents.getURL().includes('mini.html') && !x.webContents.getURL().includes('folder='))
  if (!w) return { err: 'no mini' }
  w.setBounds({ x: 660, y: 220, width: 320, height: 420 })
  w.showInactive(); w.moveTop()
  return { bounds: w.getBounds(), visible: w.isVisible(), onTop: w.isAlwaysOnTop(), focused: w.isFocused() }
})
console.log('MINI=' + JSON.stringify(info))
await new Promise(r => setTimeout(r, 90000))
await app.close()
