/**
 * 0.1.92 验收探针：「全新开始 → 必须播新手引导」「沿用数据 → 不许再播引导」。
 *
 * 用户报的现象（2026-12-02）：
 *   「新电脑安装之后点了以全新模式打开，为什么新手指引不出来，
 *     我点了保护数据就不用显示新手数据了」
 *
 * 根因：startFresh 把 data 目录（含设置库里的 freshStartedAt）整体挪进 backup，
 * 重启后新库没有这个值，而 dataRoot 里还躺着 backup-*，于是又判成「有旧数据」，
 * 欢迎框第二次弹出来，引导永远轮不到。
 *
 * 本探针只做黑盒验证，不关心内部实现：
 *   A 全新开始 → 重启后必须出现引导（有「下一步」按钮），且不能再见欢迎框
 *   B 沿用数据 → 重启后既不能有欢迎框，也不能有引导
 *
 * 用开发版 electron + 独立数据目录跑，绝不碰真实 %USERPROFILE%\DeskStation。
 */
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const repo = process.cwd()
/*
 * 默认跑打包出来的 0.1.92（release\win-unpacked），因为它和用户装的是同一份代码。
 * 开发版 electron 在这台机器上会以 node 模式秒退（ELECTRON_RUN_AS_NODE），
 * 虽然 spawn 里已经清掉，仍不够稳；用打包版最接近真机。
 */
const exe = process.env.DS_E2E_EXE ?? join(process.env.USERPROFILE, 'ds-unpacked', 'DeskStation.exe')
const PORT = 9411

const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function prepareRoot(name) {
  const root = join(process.env.USERPROFILE, name)
  rmSync(root, { recursive: true, force: true })
  mkdirSync(root, { recursive: true })
  return root
}

function launch(root, extraEnv = {}) {
  const env = { ...process.env, DESKSTATION_DATA: root, DS_SKIP_FIRST_RUN: '0', ...extraEnv }
  /*
   * 这台机器的 shell 里带着 ELECTRON_RUN_AS_NODE=1（DSH 环境变量），
   * 不清掉的话 electron.exe 会以 node 模式跑，秒退，还会报
   * "Cannot read properties of undefined (reading 'registerSchemesAsPrivileged')"。
   * 必须 delete，赋 undefined 会被 spawn 转成字符串 "undefined"，照样是开启状态。
   */
  delete env.ELECTRON_RUN_AS_NODE
  // 打包版不能把工程目录当参数传进去（会被当成要打开的路径），只有开发版 electron 需要它
  const args = exe.endsWith('electron.exe') ? [repo, `--remote-debugging-port=${PORT}`] : [`--remote-debugging-port=${PORT}`]
  const child = spawn(exe, args, {
    detached: true,
    stdio: 'ignore',
    env,
  })
  child.unref()
}

async function connect(tries = 60) {
  for (let i = 0; i < tries; i++) {
    await sleep(500)
    try {
      return await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`)
    } catch {
      /* 还没起来 */
    }
  }
  return null
}

async function mainPage(browser, timeoutMs = 25000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    for (const ctx of browser.contexts()) {
      for (const p of ctx.pages()) {
        const url = p.url()
        if (url.includes('index.html')) {
          const ok = await p
            .evaluate(() => !!document.querySelector('#root') && document.body.innerText.length > 0)
            .catch(() => false)
          if (ok) return p
        }
      }
    }
    await sleep(400)
  }
  return null
}

async function closeApp(browser) {
  try {
    await browser?.close()
  } catch {
    /* ignore */
  }
  spawn('taskkill', ['/F', '/IM', 'DeskStation.exe'], { stdio: 'ignore' })
  spawn('taskkill', ['/F', '/IM', 'electron.exe'], { stdio: 'ignore' })
  await sleep(2500)
}

async function textOf(page, ms = 15000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const t = await page.evaluate(() => document.body.innerText).catch(() => '')
    if (t && t.trim()) return t
    await sleep(300)
  }
  return ''
}

async function waitText(page, needle, ms = 20000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const t = await page.evaluate(() => document.body.innerText).catch(() => '')
    if (t.includes(needle)) return true
    await sleep(300)
  }
  return false
}

/** 判断引导是否在场：Tour 组件底部有「下一步 / 完成」按钮 */
async function tourVisible(page) {
  /*
   * 只看引导自己的 DOM（tour-bubble / tour-ring），不看文案。
   * 用文案会误判：欢迎框的选项说明里也有「开始」之类的字。
   */
  return page
    .evaluate(() => !!document.querySelector('.tour-bubble') || !!document.querySelector('.tour-ring'))
    .catch(() => false)
}

async function clickByText(page, label) {
  const loc = page.getByText(label, { exact: false }).first()
  await loc.click({ timeout: 8000 })
  await sleep(800)
}

async function runScenario(kind) {
  const root = prepareRoot(kind === 'fresh' ? 'DeskStation-e2e-freshtour' : 'DeskStation-e2e-keeptour')
  console.log(`\n=== 场景 ${kind} · ${root} ===`)

  // 第 1 次启动：全新机器，建出库/设置
  launch(root)
  let browser = await connect()
  let page = browser ? await mainPage(browser) : null
  if (!page) {
    check(`${kind} 首次启动`, false, '连不上页面')
    await closeApp(browser)
    return
  }
  await textOf(page)
  await closeApp(browser)

  // 模拟「用安装包装过一次」：应用启动时它会看到这个标记
  writeFileSync(join(root, 'reinstalled.flag'), '1', 'utf8')

  // 第 2 次启动：应该弹欢迎框
  launch(root, { DS_NO_RELAUNCH: '1' })
  browser = await connect()
  page = browser ? await mainPage(browser) : null
  if (!page) {
    check(`${kind} 欢迎框启动`, false, '连不上页面')
    await closeApp(browser)
    return
  }
  const welcome = await waitText(page, '重新安装好了')
  check(`${kind} 重装后弹欢迎框`, welcome, welcome ? '' : (await textOf(page, 3000)).slice(0, 120))

  if (kind === 'fresh') {
    await clickByText(page, '全新开始')
    check('点「全新开始」后写入 fresh-pending', existsSync(join(root, 'fresh-pending')))
    check('选全新开始时不该立刻播引导', !(await tourVisible(page)))
  } else {
    await clickByText(page, '沿用上次')
    check('选「沿用上次」后不该播引导', !(await tourVisible(page)))
    const t = await textOf(page, 3000)
    check('欢迎框已关闭', !t.includes('重新安装好了'), t.slice(0, 80))
  }
  await closeApp(browser)

  // 第 3 次启动：重启后看结果
  launch(root)
  browser = await connect()
  page = browser ? await mainPage(browser) : null
  if (!page) {
    check(`${kind} 重启`, false, '连不上页面')
    await closeApp(browser)
    return
  }
  if (kind === 'fresh') {
    const t = await waitText(page, '下一步', 25000)
    check('全新开始后必须出现新手引导', t, t ? '' : (await textOf(page, 4000)).slice(0, 160))
    const body = await textOf(page, 2000)
    check('全新开始后不该再弹欢迎框', !body.includes('重新安装好了'))
  } else {
    const body = await textOf(page, 6000)
    check('沿用数据后不该再弹欢迎框', !body.includes('重新安装好了'), body.slice(0, 80))
    check('沿用数据后不该再播引导', !(await tourVisible(page)))
  }
  await closeApp(browser)

  rmSync(root, { recursive: true, force: true })
}

async function main() {
  if (!existsSync(exe)) {
    console.log('ERROR 找不到 electron.exe:', exe)
    process.exit(2)
  }
  await runScenario('fresh')
  await runScenario('keep')

  const failed = results.filter((r) => !r.ok)
  console.log(`\n===== ${results.length - failed.length}/${results.length} 通过 =====`)
  if (failed.length) {
    for (const f of failed) console.log(`FAILED: ${f.name} — ${f.detail}`)
    process.exit(1)
  }
}

main().catch(async (e) => {
  console.log('ERROR', e)
  spawn('taskkill', ['/F', '/IM', 'electron.exe'], { stdio: 'ignore' })
  process.exit(2)
})
