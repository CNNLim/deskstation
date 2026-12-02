/**
 * 验收探针 2：欢迎框选「彻底重装 / 像新电脑一样全新开始」会发生什么。
 *
 * 期望链路：
 *   ① 点下去 → 应用自动重启（requestFresh 写标记 → relaunch）
 *   ② 重启时 applyPendingFresh 把 data/inbox/logs 改名成 backup-时间戳
 *   ③ 新库是空的：整理记录 0、待办 0
 *   ④ 旧数据并没有被删：备份目录里找得到
 */
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { cpSync, existsSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const exe = process.env.LOCALAPPDATA + '\\Programs\\DeskStation\\DeskStation.exe'
const realData = join(process.env.USERPROFILE, 'DeskStation')
const tmp = join(process.env.USERPROFILE, 'DeskStation-freshchoice')
const PORT = 9412
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
const check = (name, ok, detail = '') => {
  results.push({ ok })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`)
}

const killAll = async () => {
  spawn('taskkill', ['/F', '/IM', 'DeskStation.exe'], { stdio: 'ignore' })
  await sleep(2500)
}

async function connect() {
  for (let i = 0; i < 80; i++) {
    await sleep(400)
    try {
      return await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`)
    } catch {
      /* not ready */
    }
  }
  return null
}

async function mainPage(browser, ms = 25000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const p = browser.contexts()[0].pages().find((x) => x.url().includes('index.html'))
    if (p) {
      try {
        await p.waitForLoadState('domcontentloaded')
        return p
      } catch {
        /* retry */
      }
    }
    await sleep(400)
  }
  return null
}

async function waitForText(page, needle, ms = 15000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    try {
      if ((await page.evaluate(() => document.body.innerText)).includes(needle)) return true
    } catch {
      /* nav */
    }
    await sleep(400)
  }
  return false
}

await killAll()
rmSync(tmp, { recursive: true, force: true })
cpSync(realData, tmp, { recursive: true })

spawn(exe, [`--remote-debugging-port=${PORT}`], {
  detached: true,
  stdio: 'ignore',
  env: { ...process.env, DESKSTATION_DATA: tmp, ELECTRON_RUN_AS_NODE: undefined },
}).unref()

let browser = await connect()
let page = browser ? await mainPage(browser) : null
check('主窗口出现', !!page)
check('弹出重装欢迎框', page ? await waitForText(page, '重新安装好了') : false)

// 点「全新开始」
if (page) {
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find((b) =>
      (b.textContent || '').includes('全新开始') || (b.textContent || '').includes('像新电脑'),
    )
    btn?.click()
  })
}

// 应用会自己重启：等旧进程退出 + 新进程起来
await sleep(4000)
let restarted = false
for (let i = 0; i < 40; i++) {
  try {
    const b = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`)
    const p = await mainPage(b, 8000)
    if (p) {
      const txt = await p.evaluate(() => document.body.innerText)
      if (!txt.includes('重新安装好了')) {
        restarted = true
        browser = b
        page = p
        break
      }
    }
  } catch {
    /* 重启中 */
  }
  await sleep(600)
}
check('点全新开始后应用自动重启并回到主界面', restarted)
if (restarted) {
  const stats = await page.evaluate(async () => {
    const s = await window.api.app.firstRun()
    return s.stats
  })
  check('整理记录已清空', stats.moves === 0, `moves=${stats.moves}`)
}
const backups = existsSync(tmp) ? readdirSync(tmp).filter((n) => n.startsWith('backup-')) : []
check('旧数据被改名成 backup-时间戳（不是删除）', backups.length > 0, backups.join(','))
await browser?.close().catch(() => {})
await killAll()

const failed = results.filter((r) => !r.ok).length
console.log(`\n结果：${results.length - failed}/${results.length} 通过`)
process.exit(failed ? 1 : 0)
