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
await page.waitForTimeout(3500)

const cands = await page.evaluate(() => window.api.loc.candidates('desktop'))
const shell = (cands ?? []).filter((c) => String(c.path).startsWith('shell:'))
console.log('[1] 系统图标:', JSON.stringify(shell.map((c) => ({ n: c.name, d: c.decision }))))

check('识别出 4 个系统图标（此电脑/回收站/网络/控制面板）', shell.length === 4, String(shell.length))
const names = shell.map((c) => c.name)
for (const n of ['此电脑', '回收站', '网络', '控制面板']) {
  check(`包含「${n}」`, names.includes(n), JSON.stringify(names))
}

check(
  '系统图标全部标记为不可整理（skip）',
  shell.every((c) => c.decision === 'skip'),
  JSON.stringify(shell.map((c) => c.decision)),
)
check(
  '原因里写明「不在文件系统里」',
  shell.every((c) => String(c.reason ?? '').includes('不在文件系统里')),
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
  const stillShell = (after ?? []).filter((c) => String(c.path).startsWith('shell:')).length
  return { r, stillShell }
})
console.log('[5] 全选整理后:', JSON.stringify(undoTest))
check(
  '系统图标不会被整理搬走（仍在清单里）',
  undoTest.stillShell === 4,
  `剩 ${undoTest.stillShell} 个`,
)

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
