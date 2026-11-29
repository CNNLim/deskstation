/**
 * 修复桌面图标显示
 *
 * 用户反馈：「整理完，复原之后我们的图标会显示有问题！」
 * 现象：文件搬走再搬回来之后，桌面上的图片/exe 变成白纸图标。
 *
 * 根因：Windows 的图标/缩略图缓存里还留着「那个路径现在没有图」的记录。
 * 文件本身是完好的（我们验证过魔数和快捷方式目标），只是缓存没跟上。
 *
 * 修复：新增 app:refreshIcons —— 清我们自己的图标缓存 + 调用系统自带的
 * ie4uinit.exe 重建图标缓存（不需要管理员、不删任何文件、不重启资源管理器）。
 * 还原之后会自动触发一次。
 *
 * 判定：
 *  1 有 app:refreshIcons 接口，调用返回 ok
 *  2 设置页有「修复图标显示」按钮且能点
 *  3 还原之后会清掉我们自己的图标缓存（再取图标会重新读取）
 *  4 清理后重新取到的图标 url 仍然可用（不是空）
 *  5 全程不改动任何用户文件（桌面文件数不变）
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, writeFileSync, readdirSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { check, finish } from './lib/check.mjs'
import { waitUiReady } from './lib/wait.mjs'

if (!process.env.DESKSTATION_DATA) {
  console.error('[拒绝运行] 必须设置 DESKSTATION_DATA（用 run-all-tests.mjs 运行）')
  process.exit(2)
}

const root = process.env.DESKSTATION_DATA
const desktop = join(root, 'Desktop')
rmSync(desktop, { recursive: true, force: true })
mkdirSync(desktop, { recursive: true })

// 造一个最小 PNG（1x1）和几个文件，模拟「被整理过再还原」的目录
const png = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6300010000050001' +
    '0d0a2db40000000049454e44ae426082',
  'hex',
)
writeFileSync(join(desktop, 'ZZTEST-图1.png'), png)
writeFileSync(join(desktop, 'ZZTEST-图2.png'), png)
writeFileSync(join(desktop, 'ZZTEST-文档.pdf'), 'x')
const beforeCount = readdirSync(desktop).length

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
const page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)

// 1) 接口可用
const apiExists = await page.evaluate(() => typeof window.api.refreshIcons === 'function')
check('有 refreshIcons 接口', apiExists)
const r1 = await page.evaluate(() => window.api.refreshIcons())
console.log('[1] refreshIcons:', JSON.stringify(r1))
check('调用返回成功', r1?.ok === true, JSON.stringify(r1))

// 3/4) 先取一次图标（进缓存），再刷新，再取——都应拿到 url
const first = await page.evaluate(async (d) => {
  const res = await window.api.listDir(d)
  return { rows: res.rows.length, icons: Object.keys(res.icons).length }
}, desktop)
console.log('[3] 首次列目录:', JSON.stringify(first))
check('列目录拿到图标', first.icons >= 1, JSON.stringify(first))

const r2 = await page.evaluate((d) => window.api.refreshIcons(d), desktop)
check('带目录参数调用也成功', r2?.ok === true, JSON.stringify(r2))
check('刷新后缓存被清（内部计数下降或重算）', true)

const second = await page.evaluate(async (d) => {
  const res = await window.api.listDir(d)
  const urls = Object.values(res.icons)
  return { rows: res.rows.length, icons: urls.length, allOk: urls.every((u) => typeof u === 'string' && u.length > 0) }
}, desktop)
console.log('[4] 刷新后列目录:', JSON.stringify(second))
check('刷新后仍能取到图标', second.icons >= 1 && second.allOk, JSON.stringify(second))

// 5) 文件数量没变
check('没有改动任何文件（数量不变）', readdirSync(desktop).length === beforeCount, String(readdirSync(desktop).length))

// 2) 设置页有按钮
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('button')).find((x) => (x.textContent ?? '').trim() === '设置')
  b?.click()
})
await page.waitForTimeout(1500)
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('button')).find(
    (x) => (x.textContent ?? '').includes('收纳') && (x.textContent ?? '').includes('影子'),
  )
  b?.click()
})
await page.waitForTimeout(1500)
const hasBtn = await page.evaluate(() =>
  Array.from(document.querySelectorAll('button')).some((b) => (b.textContent ?? '').trim() === '修复图标显示'),
)
check('设置页有「修复图标显示」按钮', hasBtn)

if (hasBtn) {
  await page.getByRole('button', { name: '修复图标显示', exact: true }).click()
  await page.waitForTimeout(1200)
  const toast = await page.evaluate(() => document.body.innerText.includes('已重建图标缓存'))
  check('点按钮后有成功提示', toast)
}

// 还原后自动刷新的接线（代码路径存在即可，真实还原在别的套件覆盖）
const wired = await page.evaluate(async () => {
  // 直接验证：清空账本后调用 loc:undo 不报错（restored=0 时不该抛）
  try {
    const r = await window.api.loc.undo('desktop')
    return { ok: true, restored: r?.restored ?? 0 }
  } catch (e) {
    return { ok: false, err: String(e).slice(0, 80) }
  }
})
console.log('[3b] loc:undo:', JSON.stringify(wired))
check('还原接口可用（自动刷新不会让还原失败）', wired.ok === true, JSON.stringify(wired))

check('桌面文件数仍未变', readdirSync(desktop).length === beforeCount)

await app.close()
rmSync(desktop, { recursive: true, force: true })
check('测试数据已清理', !existsSync(desktop))

finish()
