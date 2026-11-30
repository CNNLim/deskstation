/**
 * 关于与致谢 / 恢复默认设置 验证。
 */
import { _electron as electron } from 'playwright'
import { check, finish } from './lib/check.mjs'
import { waitUiReady } from './lib/wait.mjs'

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
const page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)

await page.getByRole('button', { name: '设置', exact: true }).click()
await page.waitForTimeout(500)
await page.locator('aside').getByRole('button', { name: /^关于与致谢/ }).click()
await page.waitForTimeout(700)

const text = await page.evaluate(() => document.body.innerText)
const checks = {
  hasQr: false, // 下面用真实 DOM 判断二维码图片
  hasEmail: text.includes('feedback@example.com'),
  hasAboutTitle: text.includes('关于与致谢'),
  hasAckTitle: text.includes('致谢'),
  hasElectron: text.includes('Electron'),
  hasReact: text.includes('React'),
  hasSqlite: text.includes('node:sqlite'),
  hasPrivacy: text.includes('零联网'),
  hasReset: text.includes('恢复默认设置'),
  // 版本号必须与安装包一致：从应用读真实版本再比对，不再硬编码
  hasVersion: false, // 下面用真实版本回填
  navCount: await page.locator('aside').getByRole('button').count(),
}
console.log('[about] 内容检查:', JSON.stringify(checks))
await page.screenshot({ path: 'test-results/about.png' })

// 需求变更：反馈方式由「邮箱」改为「微信二维码」（正式版讨论群）。
// 原来这里点「复制」按钮复制邮箱，该按钮已随需求移除。
const qrInfo = await page.evaluate(() => {
  const imgs = Array.from(document.querySelectorAll('img'))
  const qr = imgs.find((i) => (i.getAttribute('alt') ?? '').includes('微信二维码'))
  let loaded = false
  try {
    loaded = !!qr && qr.complete && qr.naturalWidth > 0
  } catch {
    loaded = false
  }
  return {
    has: !!qr,
    src: (qr?.getAttribute('src') ?? '').slice(0, 60),
    w: qr?.width ?? 0,
    h: qr?.height ?? 0,
    loaded,
    natural: qr ? [qr.naturalWidth, qr.naturalHeight] : [0, 0],
  }
})
console.log('[about] 二维码:', JSON.stringify(qrInfo))
// 要求：图片真实加载成功（naturalWidth>0），不只是 DOM 里有标签
checks.hasQr = qrInfo.has && qrInfo.w > 0 && qrInfo.h > 0 && qrInfo.loaded === true

// 真实版本（app.getVersion，等于安装包版本），用于比对界面显示
const realVer = await page.evaluate(() => window.api.version().then((v) => v.version))
checks.hasVersion = text.includes(realVer)
console.log('[about] 应用真实版本:', realVer, '| 界面含该版本:', checks.hasVersion)

// 先把设置改乱：深色 + 图标视图 + 整盘
await page.evaluate(async () => {
  await window.api.theme.set('dark')
  await window.api.settings.set('viewMode', 'icon')
  await window.api.settings.set('indexScope', 'full')
  await window.api.settings.set('iconSize', 'lg')
})
await page.waitForTimeout(500)
const before = await page.evaluate(() => window.api.settings.get())
console.log('[about] 恢复前:', JSON.stringify({ theme: before.theme, view: before.viewMode, scope: before.indexScope, size: before.iconSize }))

// 两次点击恢复默认
await page.getByRole('button', { name: /恢复默认设置/ }).click()
await page.waitForTimeout(300)
const armed = await page.getByRole('button', { name: /再点一次确认恢复/ }).count()
console.log('[about] 第一次点击后进入确认态:', armed === 1)
await page.getByRole('button', { name: /再点一次确认恢复/ }).click()
await page.waitForTimeout(1200)

const after = await page.evaluate(() => window.api.settings.get())
const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
console.log('[about] 恢复后:', JSON.stringify({ theme: after.theme, view: after.viewMode, scope: after.indexScope, size: after.iconSize, watch: after.watchDesktop, sidebar: after.sidebarCollapsed }))
console.log('[about] 恢复后背景色:', bg)
await page.screenshot({ path: 'test-results/about-after-reset.png' })

await app.close()
console.log('\n=== SUMMARY ===')
console.log(
  JSON.stringify(
    {
      checks,
      confirmStep: armed === 1,
      before: { theme: before.theme, view: before.viewMode, scope: before.indexScope, size: before.iconSize },
      after: { theme: after.theme, view: after.viewMode, scope: after.indexScope, size: after.iconSize },
      bgAfterReset: bg,
    },
    null,
    2,
  ),
)

console.log('\n=== 判定 ===')
check('关于页有微信二维码（图片真实加载）', checks.hasQr === true, JSON.stringify(checks.hasQr))
check('关于页不再显示旧邮箱', checks.hasEmail === false)
check('关于页有致谢', checks.hasAckTitle === true && checks.hasElectron === true && checks.hasReact === true)
check('关于页有隐私说明', checks.hasPrivacy === true)
check('关于页有恢复默认设置', checks.hasReset === true)
check('关于页显示版本号', checks.hasVersion === true)
check('左栏 6 个分类（新增「小窗与待办」）', checks.navCount === 6, `${checks.navCount}`)
check('恢复默认需两步确认', armed === 1, `确认态按钮数=${armed}`)
check('恢复后主题回到 system', after.theme === 'system', after.theme)
check('恢复后视图回到 list', after.viewMode === 'list', after.viewMode)
check('恢复后索引范围回到 common', after.indexScope === 'common', after.indexScope)
check('恢复后图标尺寸回到 md', after.iconSize === 'md', after.iconSize)
finish()