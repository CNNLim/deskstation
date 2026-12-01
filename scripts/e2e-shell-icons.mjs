/**
 * 桌面系统图标识别（此电脑 / 回收站 / 网络 / 控制面板）
 *
 * 用户反馈：
 *  「桌面上的此电脑 网络 回收站 控制面板一些系统级的应用，你也识别不了为什么！
 *    这些是不是读取有问题」
 *
 * 查清的事实：**不是读取有问题，是它们根本不是文件**。
 *   C:\Users\xxx\Desktop 目录里没有这些文件；
 *   它们是 Explorer 按注册表 CLSID 虚拟渲染的命名空间对象：
 *     {20D04FE0-…} 此电脑  {645FF040-…} 回收站
 *     {F02C0A1D-…} 网络    {5399E694-…} 控制面板
 *   我们的索引读的是文件系统，读不到它们是正确行为。
 *
 * 但用户有知情权，所以现在把它们**列出来**（只读、不可整理），
 * 让用户在收纳页能看到「系统图标，不在文件系统里，不能搬」。
 *
 * 注意注册表优先级：HKCU 优先于 HKLM。HKLM 那份是系统默认模板，
 * 几乎每项都写着 1（模板意义的「隐藏」），拿它当实际状态会把
 * 明明显示在桌面上的「此电脑 / 控制面板」判成隐藏（踩过）。
 *
 * 判定：
 *  1 桌面候选里包含 4 个系统图标
 *  2 它们都标记为 skip（不可整理）
 *  3 原因里写明「不在文件系统里」
 *  4 虚拟路径用 shell: 前缀，不会和真实文件路径冲突
 *  5 它们不能被打包进整理（勾选后整理不会搬走它们）
 *  6 收纳页能看到这些名字
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, rmSync, existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { check, finish } from './lib/check.mjs'
import { desktopPath, inboxPath } from './lib/paths.mjs'
import { waitUiReady } from './lib/wait.mjs'

import { execFileSync } from 'node:child_process'


/**
 * 系统图标的可见状态存在 HKCU 注册表里，是**用户真实桌面的状态**。
 *
 * 这套测试会对它们执行「收纳」（= 隐藏），如果测完不还原，
 * 用户桌面上的此电脑/回收站就真的消失了 —— 这是不能接受的污染。
 * 所以：开跑前强制设为可见，结束（含异常）后也强制还原。
 */
const CLSIDS = [
  '{20D04FE0-3AEA-1069-A2D8-08002B30309D}', // 此电脑
  '{645FF040-5081-101B-9F08-00AA002F954E}', // 回收站
  '{F02C1A0D-BE21-4350-88B0-7367FC96EF3C}', // 网络
  '{5399E694-6CE5-4D6C-8FCE-1D8870FDCBA0}', // 控制面板
  '{59031A47-3F72-44A7-89C5-5595FE6B30EE}', // 用户文件夹
]
const KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\HideDesktopIcons\\NewStartPanel'
const setIconsVisible = (visible) => {
  for (const c of CLSIDS) {
    try {
      execFileSync('reg', ['add', KEY, '/v', c, '/t', 'REG_DWORD', '/d', visible ? '0' : '1', '/f'], {
        windowsHide: true,
        timeout: 5000,
      })
    } catch {
      /* 忽略单条失败 */
    }
  }
}
const restoreIcons = () => setIconsVisible(true)
process.on('exit', restoreIcons)
process.on('uncaughtException', (e) => {
  restoreIcons()
  console.error(e)
  process.exit(1)
})
setIconsVisible(true)
await new Promise((r) => setTimeout(r, 400))

if (!process.env.DESKSTATION_DATA) {
  console.error('[拒绝运行] 必须设置 DESKSTATION_DATA（用 run-all-tests.mjs 运行）')
  process.exit(2)
}

const desktop = desktopPath()
const inbox = inboxPath()
rmSync(desktop, { recursive: true, force: true })
rmSync(inbox, { recursive: true, force: true })
mkdirSync(desktop, { recursive: true })
mkdirSync(inbox, { recursive: true })
writeFileSync(join(desktop, '一个文件.txt'), 'x', 'utf8')

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
for (let i = 0; i < 40; i++) {
  if (app.windows().length >= 2) break
  await new Promise((r) => setTimeout(r, 300))
}
const page = app.windows().find((w) => w.url().includes('index.html'))
check('主窗口已打开', !!page)
if (!page) {
  await app.close()
  finish()
}
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)
  // SANDBOX-CHECK：真实桌面绝不允许跑「全选整理」
  {
    const paths = await page.evaluate(async () => {
      try {
        return await window.api.paths()
      } catch {
        return null
      }
    })
    const sandboxRoot = String(process.env.DESKSTATION_DATA ?? '').toLowerCase()
    const desktop = String(paths?.desktop ?? '').toLowerCase()
    if (!sandboxRoot || !desktop.startsWith(sandboxRoot)) {
      console.error(
        `[拒绝运行] 桌面不是沙盒！desktop=${desktop} sandbox=${sandboxRoot} —— 这套测试会全选整理，不能跑在真实桌面上`,
      )
      await app.close()
      process.exit(2)
    }
  }
await page.waitForTimeout(3500)

/*
 * 断言「可收纳」之前，直接把系统图标恢复成全部可见。
 *
 * 不能只靠 undoAll：账本在**当前数据目录**里，如果图标是上一次跑
 * （用了另一个数据目录）隐藏的，这次没有对应账本记录可还原，
 * 它就会一直是「已隐藏」，测试起点不确定。
 * 这里直接改注册表，起点确定可复现。
 */
setIconsVisible(true)
await new Promise((r) => setTimeout(r, 600))
const cands = await page.evaluate(() => window.api.loc.candidates('desktop'))
const WANTED = ['此电脑', '回收站', '网络', '控制面板']
  /*
   * KNOWN 里除了这 4 个，还有「用户文件夹」（也会出现在桌面上）。
   * 这里只对这 4 个做语义断言，其余的不参与计数 ——
   * 否则 KNOWN 以后加一个就会让测试误报。
   */
  const allShell = (cands ?? []).filter((c) => String(c.path).startsWith('shell:'))
  const shell = allShell.filter((c) => WANTED.includes(c.name))
console.log('[1] 系统图标:', JSON.stringify(shell.map((c) => ({ n: c.name, d: c.decision }))))

check('识别出 4 个系统图标（此电脑/回收站/网络/控制面板）', shell.length === 4, String(shell.length))
const names = shell.map((c) => c.name)
for (const n of ['此电脑', '回收站', '网络', '控制面板']) {
  check(`包含「${n}」`, names.includes(n), JSON.stringify(names))
}

/*
 * 设计变更（用户要求「只要用户想，应当也可以移走收纳」）：
 * 系统图标从 'skip'（保留）改成 'hide'（可收纳 —— 从桌面隐藏，可随时还原）。
 */
check(
  '系统图标标记为可收纳（hide）',
  shell.every((c) => c.decision === 'hide'),
  JSON.stringify(shell.map((c) => c.decision)),
)
check(
  '原因里写明可收纳且可还原',
  shell.every((c) => String(c.reason ?? '').includes('可收纳') && String(c.reason ?? '').includes('还原')),
  JSON.stringify(shell.map((c) => c.reason)),
)
check(
  '虚拟路径用 shell: 前缀（不会和真实文件路径撞）',
  shell.every((c) => c.path.startsWith('shell:')),
  JSON.stringify(shell.map((c) => c.path)),
)

// 5) 勾选全部并整理：系统图标不能被搬走
const undoTest = await page.evaluate(async () => {
  const list = await window.api.loc.candidates('desktop')
  const all = (list ?? []).map((c) => c.path)
  const r = await window.api.loc.organize('desktop', all)
  await new Promise((res) => setTimeout(res, 1500))
  const after = await window.api.loc.candidates('desktop')
  const WANTED = ['此电脑', '回收站', '网络', '控制面板']
  const stillShell = (after ?? []).filter(
    (c) => String(c.path).startsWith('shell:') && WANTED.includes(c.name),
  ).length
  return { r, stillShell }
})
console.log('[5] 全选整理后:', JSON.stringify(undoTest))
/*
 * 收纳只会「隐藏」图标，不会把对象从系统里删掉，
 * 所以候选清单里永远还是有这 4 个（只是 registered 状态变了）。
 */
/*
 * 收纳只是「隐藏」，对象本身还在系统里，所以仍然必须能被识别 ——
 * 而且必须仍然出现在清单里，否则用户就没有入口把它还原回来（曾经就是这样丢的）。
 */
check('系统图标收纳后仍能被识别（隐藏不等于删除）', undoTest.stillShell === 4, `剩 ${undoTest.stillShell} 个`)

// 6) 收纳页能看到这些名字
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('button')).find((x) => (x.textContent ?? '').trim() === '收纳')
  if (b) b.click()
})
await page.waitForTimeout(2500)
const pageText = await page.evaluate(() => document.body.innerText)
const visible = ['此电脑', '回收站', '网络', '控制面板'].filter((n) => pageText.includes(n))
console.log('[6] 页面上可见:', JSON.stringify(visible))
check('收纳页能看到这些系统图标（用户不会以为漏读了）', visible.length === 4, JSON.stringify(visible))

await app.close()
rmSync(desktop, { recursive: true, force: true })
rmSync(inbox, { recursive: true, force: true })
check('测试数据已清理', !existsSync(desktop))

finish()
