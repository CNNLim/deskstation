/**
 * 小窗底部改进：① 上下之间的分界线 ② 软件图标右键能跳浏览页挑软件
 *
 * 用户要求：
 *  「小窗当中下面的软件可以加一个右键二级跳浏览然后加自己想要显示的软件，
 *    并且上面与下面要有个分界线更加直观小心误触！」
 *
 * 判定：
 *  1 小窗有「文件列表区」和「软件区」，两者之间有一条分界线（高度 1px 的 div）
 *  2 分界线在软件区之前、文件区之后
 *  3 软件图标右键出现菜单
 *  4 菜单含「打开这个软件」「在浏览中定位它」「去浏览页挑要显示的软件」
 *  5 点「在浏览中定位它」会把主界面跳到该软件所在目录
 *  6 菜单点外面会关掉
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs'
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

// 造几个文件让「最近动过」有内容，再造一个软件快捷方式
writeFileSync(join(desktop, 'ZZTEST-最近.txt'), 'x')
writeFileSync(join(desktop, 'ZZTEST-报告.pdf'), 'x')
const lnk = join(desktop, 'ZZTEST-软件-记事本.lnk')
try {
  const { execFileSync } = await import('node:child_process')
  const ps = `$w = New-Object -ComObject WScript.Shell; $s = $w.CreateShortcut('${lnk.replace(/'/g, "''")}'); $s.TargetPath = 'C:\\Windows\\System32\\notepad.exe'; $s.Save()`
  execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { stdio: 'ignore' })
} catch {
  writeFileSync(lnk, 'x')
}
check('测试文件已就绪', existsSync(lnk))

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
const page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)

const mini = app.windows().find((w) => w.url().includes('mini.html'))
check('小窗存在', !!mini, app.windows().map((w) => w.url()).join(' | '))
if (!mini) {
  await app.close()
  finish()
}
await mini.waitForLoadState('domcontentloaded')
await mini.waitForTimeout(2500)

// 小窗软件区的内容来自 mini.data 的 apps（apps:list 的结果）
const appsData = await page.evaluate(() => window.api.mini.data(''))
console.log('[0] 小窗数据 apps 数:', (appsData?.apps ?? []).length)
check('小窗拿到了常用软件列表', Array.isArray(appsData?.apps) && appsData.apps.length > 0, String((appsData?.apps ?? []).length))

// 1/2) 分界线
const layout = await mini.evaluate(() => {
  const apps = document.querySelector('.mini-apps')
  const list = document.querySelector('.mini-list')
  if (!apps || !list) return { hasApps: !!apps, hasList: !!list }
  // 找软件区之前紧邻的那条 1px 分隔线
  const kids = Array.from(apps.parentElement?.children ?? [])
  const appIdx = kids.indexOf(apps)
  const prev = appIdx > 0 ? kids[appIdx - 1] : null
  const prevStyle = prev ? getComputedStyle(prev) : null
  return {
    hasApps: true,
    hasList: true,
    prevTag: prev?.tagName ?? null,
    prevHeight: prevStyle?.height ?? null,
    prevBg: prevStyle?.backgroundColor ?? null,
    listBeforeApps: !!(list.compareDocumentPosition(apps) & Node.DOCUMENT_POSITION_FOLLOWING),
  }
})
console.log('[1] 布局:', JSON.stringify(layout))
check('有文件列表区和软件区', layout.hasApps && layout.hasList, JSON.stringify(layout))
check('文件区在软件区之前', layout.listBeforeApps === true, String(layout.listBeforeApps))
check(
  '软件区上面有一条 1px 分界线',
  layout.prevHeight === '1px',
  `上一个元素 ${layout.prevTag} 高度 ${layout.prevHeight}`,
)

// 3) 软件图标右键
const appIcon = mini.locator('.mini-app').first()
const appCount = await mini.locator('.mini-app').count()
check('软件区有软件图标', appCount > 0, String(appCount))
await appIcon.click({ button: 'right' })
await mini.waitForTimeout(800)
const menuTexts = await mini.evaluate(() =>
  Array.from(document.querySelectorAll('[role="menu"] button')).map((b) => (b.textContent ?? '').trim()),
)
console.log('[3] 软件右键菜单:', JSON.stringify(menuTexts))
check('软件图标右键出现菜单', menuTexts.length > 0, JSON.stringify(menuTexts))
check('菜单含「打开这个软件」', menuTexts.some((t) => t.includes('打开这个软件')), JSON.stringify(menuTexts))
check('菜单含「在浏览中定位它」', menuTexts.some((t) => t.includes('在浏览中定位它')), JSON.stringify(menuTexts))
check(
  '菜单含「去浏览页挑要显示的软件」',
  menuTexts.some((t) => t.includes('去浏览页挑')),
  JSON.stringify(menuTexts),
)

// 5) 点「在浏览中定位它」→ 主界面跳到该软件所在目录
const targetDir = await page.evaluate(async () => (await window.api.paths()).desktop)
await mini.getByRole('menuitem', { name: /在浏览中定位它/ }).click()
await page.waitForTimeout(2000)
const mainPath = await page.evaluate(() => {
  // 工具栏会显示当前路径
  const bar = document.querySelector('.toolbar, header')
  return (bar?.textContent ?? '').trim()
})
console.log('[5] 主界面路径区:', mainPath.slice(0, 120))
check('主界面跳到了软件所在目录', mainPath.includes('Desktop') || mainPath.includes('桌面'), mainPath.slice(0, 120))

// 6) 点外面关菜单
await mini.locator('.mini-app').first().click({ button: 'right' })
await mini.waitForTimeout(600)
const open1 = await mini.evaluate(() => document.querySelectorAll('[role="menu"]').length)
await mini.mouse.click(5, 5)
await mini.waitForTimeout(600)
const open2 = await mini.evaluate(() => document.querySelectorAll('[role="menu"]').length)
console.log('[6] 点外面:', open1, '→', open2)
check('点外面能关掉菜单', open1 > 0 && open2 === 0, `${open1} → ${open2}`)

await app.close()
rmSync(desktop, { recursive: true, force: true })
check('测试数据已清理', !existsSync(desktop))

finish()
