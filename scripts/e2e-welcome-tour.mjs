/**
 * 0.1.86 验收探针：重装后的「欢迎框 → 引导」整条链路，用安装版跑。
 *
 * A 升级路径（旧数据在）：必须弹「重新安装好了」欢迎框，两个选项都能用；
 *   选「沿用上次」后应立刻进新手引导，9 步都能走完。
 * B 全新安装（空数据）：不弹欢迎框，直接走引导；主题必须是浅色；小窗不许自动弹。
 * C 沿用后重启：不再打扰（不弹欢迎框，也不再播引导）。
 *
 * 全部走 CDP，不靠截图判断文字。
 */
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const exe = process.env.LOCALAPPDATA + '\\Programs\\DeskStation\\DeskStation.exe'
const realData = join(process.env.USERPROFILE, 'DeskStation')
const tmpRoot = join(process.env.USERPROFILE, 'DeskStation-welcometest')
const PORT = 9401

const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function launch(dataRoot) {
  const child = spawn(exe, [`--remote-debugging-port=${PORT}`], {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, DESKSTATION_DATA: dataRoot, ELECTRON_RUN_AS_NODE: undefined },
  })
  child.unref()
  return child
}

async function connect(tries = 60) {
  for (let i = 0; i < tries; i++) {
    await sleep(500)
    try {
      return await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`)
    } catch {
      /* not up yet */
    }
  }
  return null
}

async function killAll() {
  spawn('taskkill', ['/F', '/IM', 'DeskStation.exe'], { stdio: 'ignore' })
  await sleep(2500)
}

async function mainPage(browser, timeoutMs = 20000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    const pages = browser.contexts()[0].pages()
    const main = pages.find((p) => p.url().includes('renderer/index.html') || p.url().includes('index.html'))
    if (main) {
      try {
        await main.waitForLoadState('domcontentloaded')
        return main
      } catch {
        /* retry */
      }
    }
    await sleep(400)
  }
  return null
}

async function bodyText(page, ms = 4000) {
  const t0 = Date.now()
  let last = ''
  while (Date.now() - t0 < ms) {
    try {
      last = await page.evaluate(() => document.body?.innerText ?? '')
      if (last.trim()) return last
    } catch {
      /* nav */
    }
    await sleep(300)
  }
  return last
}

/** 等页面里出现某段文字：欢迎框是异步挂载的，读太早会误判成「没弹」 */
async function waitForText(page, needle, ms = 15000) {
  const t0 = Date.now()
  let last = ''
  while (Date.now() - t0 < ms) {
    try {
      last = await page.evaluate(() => document.body?.innerText ?? '')
      if (last.includes(needle)) return true
    } catch {
      /* nav */
    }
    await sleep(400)
  }
  return false
}

async function walkTour(page, label) {
  const steps = []
  for (let i = 0; i < 12; i++) {
    const st = await page.evaluate(() => {
      const bubble = document.querySelector('.tour-bubble')
      if (!bubble) return null
      const title = bubble.querySelector('.tour-title, h3, strong')?.textContent ?? bubble.innerText.slice(0, 40)
      const ring = !!document.querySelector('.tour-ring')
      const nextBtn = [...bubble.querySelectorAll('button')].find(
        (b) => b.textContent?.includes('下一步') || b.textContent?.includes('开始使用'),
      )
      return { title: (title || '').trim().slice(0, 30), ring, hasNext: !!nextBtn }
    })
    if (!st) break
    steps.push(st)
    await page.evaluate(() => {
      const bubble = document.querySelector('.tour-bubble')
      const btn = bubble && [...bubble.querySelectorAll('button')].find(
        (b) => b.textContent?.includes('下一步') || b.textContent?.includes('开始使用'),
      )
      btn?.click()
    })
    await sleep(700)
  }
  check(`${label} 引导步数 = 9`, steps.length === 9, `实际 ${steps.length}`)
  check(`${label} 每步都有高亮圈`, steps.every((s) => s.ring), JSON.stringify(steps.map((s) => s.ring)))
  check(`${label} 每步都有下一步按钮`, steps.every((s) => s.hasNext))
  const gone = await page.evaluate(() => !document.querySelector('.tour-bubble'))
  check(`${label} 走完后引导消失`, gone)
  return steps
}

/** 当前真正可见的窗口标题（隐藏的小窗不算）：CDP 里看不到可见性，只能问系统 */
async function visibleWindowTitles() {
  return await new Promise((resolve) => {
    const ps = spawn(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        "Get-Process DeskStation -ErrorAction SilentlyContinue | ForEach-Object { $_.MainWindowTitle } | Where-Object { $_ -ne '' }",
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    )
    let out = ''
    ps.stdout.on('data', (d) => (out += d.toString('utf8')))
    ps.on('close', () =>
      resolve(
        out
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    )
    ps.on('error', () => resolve([]))
  })
}

async function main() {
  mkdirSync('test-results', { recursive: true })
  await killAll()
  rmSync(tmpRoot, { recursive: true, force: true })

  // ── A. 升级/重装路径：把用户真实数据复制一份，再模拟「安装器刚跑过」
  check('A 前置：真实数据目录存在', existsSync(realData), realData)
  cpSync(realData, tmpRoot, { recursive: true })
  /*
   * 关键：写安装器标记。用户要的是「同一个测试版重装也要问」，
   * 所以这里模拟的是「版本号没变、但安装器又装了一遍」的场景 ——
   * 只有标记生效，欢迎框才会出现（单靠版本号比对会漏掉这种情况）。
   */
  writeFileSync(join(tmpRoot, 'reinstalled.flag'), 'installed by installer', 'utf8')

  launch(tmpRoot)
  let browser = await connect()
  if (!browser) {
    check('A 连接安装版 CDP', false)
    process.exit(1)
  }
  let page = await mainPage(browser)
  check('A 主窗口出现', !!page)
  if (!page) process.exit(1)

  const welcomeUp = await waitForText(page, '重新安装好了')
  const textA = await bodyText(page)
  check('A 弹出重装欢迎框', welcomeUp, textA.slice(0, 60).replace(/\n/g, ' '))
  check('A 有「沿用上次」选项', textA.includes('沿用上次'))
  check('A 有「全新开始」选项', textA.includes('全新开始'))
  const themeA = await page.evaluate(() => document.documentElement.dataset.theme)
  console.log('   欢迎框主题:', themeA)
  await page.screenshot({ path: 'test-results/welcome-upgrade.png' })

  // 点「沿用上次的使用习惯」
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find((b) =>
      (b.textContent || '').includes('沿用上次'),
    )
    btn?.click()
  })
  await sleep(2500)
  const afterKeep = await page.evaluate(() => document.body.innerText.slice(0, 80).replace(/\n/g, ' '))
  check('A 选择后进入主界面', !afterKeep.includes('重新安装好了'), afterKeep)
  await walkTour(page, 'A')
  await page.screenshot({ path: 'test-results/after-tour.png' })

  // 小窗不该自己弹（全新安装才抑制；这里只是确认没多出窗口）
  const pageCountA = browser.contexts()[0].pages().length
  check('A 页签数量（主界面 1 个小窗 1 个）', pageCountA <= 2, String(pageCountA))

  await browser.close().catch(() => {})
  await killAll()

  // ── C. 沿用之后重启：不该再问
  launch(tmpRoot)
  browser = await connect()
  page = browser ? await mainPage(browser) : null
  check('C 重启后主窗口出现', !!page)
  if (page) {
    const textC = await bodyText(page)
    check('C 重启不再弹欢迎框', !textC.includes('重新安装好了'), textC.slice(0, 50).replace(/\n/g, ' '))
    const tourC = await page.evaluate(() => !!document.querySelector('.tour-bubble'))
    check('C 重启不再播引导', !tourC)
  }
  await browser?.close().catch(() => {})
  await killAll()

  // ── B. 全新安装：空数据目录
  const freshRoot = join(process.env.USERPROFILE, 'DeskStation-freshtest')
  rmSync(freshRoot, { recursive: true, force: true })
  mkdirSync(freshRoot, { recursive: true })
  launch(freshRoot)
  browser = await connect()
  page = browser ? await mainPage(browser) : null
  check('B 全新安装主窗口出现', !!page)
  if (page) {
    const textB = await bodyText(page)
    check('B 全新安装不弹欢迎框', !textB.includes('重新安装好了'), textB.slice(0, 50).replace(/\n/g, ' '))
    const hasTour = await page.evaluate(() => !!document.querySelector('.tour-bubble'))
    check('B 全新安装直接进引导', hasTour)
    const themeB = await page.evaluate(() => document.documentElement.dataset.theme)
    check('B 默认主题是浅色', themeB === 'light', String(themeB))
    await page.screenshot({ path: 'test-results/welcome-fresh.png' })
    await walkTour(page, 'B')
    const titles = await visibleWindowTitles()
    check(
      'B 全新安装不自动弹小窗（可见窗口只有主界面）',
      titles.filter((t) => t.includes('小窗')).length === 0,
      titles.join(' / ') || '无可见窗口',
    )
  }
  await browser?.close().catch(() => {})
  await killAll()

  const failed = results.filter((r) => !r.ok)
  console.log(`\n结果：${results.length - failed.length}/${results.length} 通过`)
  if (failed.length) {
    console.log('失败项：')
    for (const f of failed) console.log(' -', f.name, f.detail)
    process.exit(1)
  }
}

main().catch((e) => {
  console.error('探针异常:', e)
  process.exit(1)
})
