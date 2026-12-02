/**
 * 探针：直接启动**已安装的** 0.1.84，测两种“新装”体验。
 *
 *   node scripts/probe-installed-0184.mjs reinstall
 *     —— 真实用户数据（%USERPROFILE%\DeskStation 不动）+ 真实桌面
 *        模拟“这台电脑上重新装了一遍软件”后第一次打开。
 *
 *   node scripts/probe-installed-0184.mjs fresh
 *     —— 临时空数据目录，模拟“全新电脑第一次装”。
 *
 * 只读验证：DS_NO_ORGANIZE=1，绝不整理/移动任何文件。
 * 结果写 test-results/probe-0184-<mode>/report.json + 每步截图。
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const mode = (process.argv[2] ?? '').trim()
if (mode !== 'reinstall' && mode !== 'fresh') {
  console.error('用法: node scripts/probe-installed-0184.mjs reinstall|fresh')
  process.exit(2)
}

const EXE = join(process.env.LOCALAPPDATA, 'Programs', 'DeskStation', 'DeskStation.exe')
const OUT = join(process.cwd(), 'test-results', `probe-0185-${mode}`)
rmSync(OUT, { recursive: true, force: true })
mkdirSync(OUT, { recursive: true })

const dataDir = mode === 'fresh' ? mkdtempSync(join(tmpdir(), 'ds-probe-fresh-')) : ''
console.log(`[probe] mode=${mode} exe=${EXE} dataDir=${dataDir || '(真实用户数据)'}`)

const env = {
  ...process.env,
  ELECTRON_RUN_AS_NODE: undefined,
  DS_NO_ORGANIZE: '1',
  ...(mode === 'fresh' ? { DESKSTATION_DATA: dataDir } : {}),
}
delete env.DS_SKIP_FIRST_RUN
delete env.DS_READONLY_UI

const errors = []
const consoleErrors = []

const app = await electron.launch({ executablePath: EXE, args: [], cwd: process.cwd(), env })

async function mainWindow(maxMs = 60000) {
  const t0 = Date.now()
  while (Date.now() - t0 < maxMs) {
    const w = app.windows().find((x) => x.url().includes('index.html'))
    if (w) return w
    await new Promise((r) => setTimeout(r, 300))
  }
  throw new Error('等不到主窗口')
}

const page = await mainWindow()
page.on('pageerror', (e) => errors.push(String(e)))
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 400))
})
await page.waitForLoadState('domcontentloaded')

// 侧栏出来 = 界面渲染完成
for (let i = 0; i < 150; i++) {
  const ok = await page.evaluate(() => !!document.querySelector('aside')).catch(() => false)
  if (ok) break
  await page.waitForTimeout(400)
}
await page.waitForTimeout(3500) // 给首启检测/欢迎框/引导一点时间

const ui = async () =>
  page.evaluate(async () => {
    const st = await window.api.app.firstRun().catch((e) => ({ error: String(e) }))
    const s = await window.api.settings.get().catch(() => ({}))
    const tour = document.querySelector('[aria-label="新手引导"]')
    const welcome = document.querySelector('[aria-label="欢迎"]')
    const bodyBg = getComputedStyle(document.body).backgroundColor
    const rootBg = getComputedStyle(document.documentElement).backgroundColor
    return {
      version: document.title,
      hasLegacy: st?.hasLegacy,
      freshStarted: st?.freshStarted,
      skipOnboarding: st?.skipOnboarding,
      stats: st?.stats ?? null,
      welcome: !!welcome,
      welcomeText: welcome ? (welcome.textContent ?? '').replace(/\s+/g, ' ').slice(0, 300) : null,
      tour: !!tour,
      tourCounter: tour?.querySelector('.tour-bubble span')?.textContent ?? null,
      tourTitle: tour?.querySelector('.tour-bubble strong')?.textContent ?? null,
      settings: {
        theme: s?.theme ?? null,
        miniEnabled: s?.miniEnabled ?? null,
        tourDone: s?.tourDone ?? null,
        freshAskedAt: s?.freshAskedAt ?? null,
        freshStartedAt: s?.freshStartedAt ?? null,
        organizeMode: s?.organizeMode ?? null,
      },
      bodyBg,
      rootBg,
      dark: matchMedia('(prefers-color-scheme: dark)').matches,
      sidebarText: (document.querySelector('aside')?.textContent ?? '').replace(/\s+/g, ' ').slice(0, 120),
    }
  })

const windowsNow = async () => {
  const all = app.windows()
  let visible = null
  try {
    // 小窗是「建好但隐藏」的状态，只看 Playwright 的窗口列表分不出可见性，
    // 所以进主进程问 BrowserWindow.isVisible()。
    visible = await app.evaluate(({ BrowserWindow }) => {
      const list = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed())
      return {
        total: list.length,
        visible: list.filter((w) => w.isVisible()).length,
        visibleMini: list.filter((w) => w.isVisible() && w.webContents.getURL().includes('mini.html')).length,
      }
    })
  } catch {
    visible = null
  }
  return {
    total: all.length,
    main: all.filter((w) => w.url().includes('index.html')).length,
    mini: all.filter((w) => w.url().includes('mini.html')).length,
    urls: all.map((w) => w.url().split('/').pop()),
    visible,
  }
}

const stepInfo = async () =>
  page.evaluate(() => {
    const d = document.querySelector('[aria-label="新手引导"]')
    if (!d) return null
    const bubble = d.querySelector('.tour-bubble')
    const ring = d.querySelector('.tour-ring')
    const br = bubble?.getBoundingClientRect()
    const rr = ring?.getBoundingClientRect()
    const btn = (t) =>
      Array.from(d.querySelectorAll('button')).find((b) => (b.textContent ?? '').trim() === t) ?? null
    return {
      counter: bubble?.querySelector('span')?.textContent ?? null,
      title: bubble?.querySelector('strong')?.textContent ?? null,
      bodyLen: (bubble?.querySelector('p')?.textContent ?? '').length,
      buttons: Array.from(d.querySelectorAll('.tour-bubble button')).map((b) => (b.textContent ?? '').trim()),
      bubble: br ? { x: Math.round(br.x), y: Math.round(br.y), w: Math.round(br.width), h: Math.round(br.height) } : null,
      ring: rr ? { x: Math.round(rr.x), y: Math.round(rr.y), w: Math.round(rr.width), h: Math.round(rr.height) } : null,
      viewport: { w: innerWidth, h: innerHeight },
      hasSkip: !!btn('跳过'),
      hasNext: !!btn('下一步') || !!btn('开始使用'),
      nextLabel: btn('下一步') ? '下一步' : btn('开始使用') ? '开始使用' : null,
    }
  })

const report = { mode, exe: EXE, dataDir: dataDir || null, startedAt: new Date().toISOString() }

report.initial = await ui()
report.initialWindows = await windowsNow()
await page.screenshot({ path: join(OUT, '00-initial.png') })

// 欢迎框出现时，记下文案与按钮，并选「继续使用原有数据」——
// 不点掉它，后面的引导会被全屏遮罩挡住，测不到。
if (report.initial.welcome) {
  report.welcomeButtons = await page.evaluate(() => {
    const d = document.querySelector('[aria-label="欢迎"]')
    return Array.from(d?.querySelectorAll('button') ?? []).map((b) => (b.textContent ?? '').replace(/\s+/g, ' ').trim())
  })
  await page.screenshot({ path: join(OUT, '01-welcome.png') })
  report.welcomeKept = await page.evaluate(() => {
    const d = document.querySelector('[aria-label="欢迎"]')
    const b = Array.from(d?.querySelectorAll('button') ?? []).find((x) => (x.textContent ?? '').includes('继续使用'))
    if (!b) return false
    b.click()
    return true
  })
  await page.waitForTimeout(2600)
}

// 走一遍引导（如果有），每一步记录结构 + 截图 + 控制台错误
const steps = []
const tourVisible = await page.evaluate(() => !!document.querySelector('[aria-label="新手引导"]'))
if (tourVisible) {
  for (let k = 0; k < 20; k++) {
    const info = await stepInfo()
    if (!info) break
    const errBefore = consoleErrors.length
    steps.push({ index: k + 1, ...info, consoleErrorsThisStep: [] })
    await page.screenshot({ path: join(OUT, `step-${String(k + 1).padStart(2, '0')}.png`) })
    const label = info.nextLabel
    if (!label) break
    await page.evaluate((t) => {
      const d = document.querySelector('[aria-label="新手引导"]')
      const b = Array.from(d?.querySelectorAll('button') ?? []).find((x) => (x.textContent ?? '').trim() === t)
      b?.click()
    }, label)
    await page.waitForTimeout(1100)
    steps[steps.length - 1].consoleErrorsThisStep = consoleErrors.slice(errBefore)
    const stillTour = await page.evaluate(() => !!document.querySelector('[aria-label="新手引导"]'))
    if (!stillTour) break
  }
}
report.steps = steps
report.afterTour = await page.evaluate(async () => {
  const s = await window.api.settings.get().catch(() => ({}))
  return {
    tourDone: s?.tourDone ?? null,
    freshAskedAt: s?.freshAskedAt ?? null,
    stillTour: !!document.querySelector('[aria-label="新手引导"]'),
    welcome: !!document.querySelector('[aria-label="欢迎"]'),
  }
})
await page.screenshot({ path: join(OUT, '99-final.png') })
report.finalWindows = await windowsNow()
report.pageErrors = errors
report.consoleErrors = consoleErrors

await app.close().catch(() => {})
if (dataDir) rmSync(dataDir, { recursive: true, force: true })

writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2), 'utf8')
console.log(JSON.stringify({ out: OUT, initial: report.initial, initialWindows: report.initialWindows, steps: steps.map((s) => ({ n: s.index, counter: s.counter, title: s.title, ring: !!s.ring, buttons: s.buttons })), afterTour: report.afterTour, finalWindows: report.finalWindows, pageErrors: errors.length, consoleErrors: consoleErrors.slice(0, 10) }, null, 2))
