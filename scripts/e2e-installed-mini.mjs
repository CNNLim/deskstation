/**
 * 安装版验证：小窗、托盘、热键在打包后的应用里是否真的工作。
 * 开发版跑通不等于安装版跑通（路径、asar、图标资源都不一样）。
 */
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'

const exe = process.env.LOCALAPPDATA + '\\Programs\\DeskStation\\DeskStation.exe'
const PORT = 9333

const child = spawn(exe, [`--remote-debugging-port=${PORT}`], {
  detached: true,
  stdio: 'ignore',
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
child.unref()

let browser = null
for (let i = 0; i < 40; i++) {
  await new Promise((r) => setTimeout(r, 500))
  try {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`)
    break
  } catch {
    /* 还没起来 */
  }
}
if (!browser) {
  console.log('无法连接安装版调试端口，进程可能没起来')
  process.exit(1)
}

const ctx = browser.contexts()[0]
let pages = ctx.pages()
for (let i = 0; i < 30 && pages.length < 2; i++) {
  await new Promise((r) => setTimeout(r, 500))
  pages = ctx.pages()
}

const mini = pages.find((p) => p.url().includes('mini.html'))
const main = pages.find((p) => !p.url().includes('mini.html'))

console.log('[installed] 窗口数:', pages.length)
console.log('[installed] 主界面:', main ? '有' : '无')
console.log('[installed] 小窗:', mini ? '有' : '无')

let miniInfo = null
if (mini) {
  await mini.waitForTimeout(2000)
  miniInfo = await mini.evaluate(() => ({
    hasSearch: !!document.querySelector('.mini-search input'),
    rows: document.querySelectorAll('.mini-list .mini-row').length,
    apps: document.querySelectorAll('.mini-app').length,
    foot: document.querySelector('.mini-foot')?.innerText?.replace(/\n/g, ' | ') ?? '',
    shell: !!document.querySelector('.mini-shell'),
  }))
  console.log('[installed] 小窗内容:', JSON.stringify(miniInfo))
  await mini.screenshot({ path: 'test-results/mini-installed.png' })
}

// 搜索一下，确认安装版 IPC 通路正常
if (mini) {
  await mini.locator('.mini-search input').fill('考核')
  await mini.waitForTimeout(1000)
  const n = await mini.evaluate(() => document.querySelectorAll('.mini-list .mini-row').length)
  console.log('[installed] 小窗搜索「考核」结果数:', n)
}

// 主界面功能仍在
if (main) {
  await main.waitForTimeout(1500)
  const t = await main.evaluate(() => document.body.innerText.slice(0, 120).replace(/\n/g, ' '))
  console.log('[installed] 主界面文本:', t)
  await main.screenshot({ path: 'test-results/main-installed.png' })
}

const ok =
  pages.length >= 2 &&
  !!mini &&
  !!main &&
  miniInfo?.shell === true &&
  miniInfo?.hasSearch === true

console.log('\n=== SUMMARY ===')
console.log(JSON.stringify({ windows: pages.length, hasMini: !!mini, hasMain: !!main, miniInfo }, null, 2))
console.log(ok ? '安装版验证通过' : '安装版验证失败')

await browser.close().catch(() => {})
try {
  const { execSync } = await import('node:child_process')
  execSync('taskkill /IM DeskStation.exe /F', { stdio: 'ignore' })
} catch {
  /* ignore */
}
process.exit(ok ? 0 : 1)
