/**
 * 设置页左右分栏验证：导航 4 项、切换内容、重启记住上次所在分类。
 */
import { _electron as electron } from 'playwright'
import { mkdirSync } from 'node:fs'
import { check, finish } from './lib/check.mjs'
import { waitUiReady } from './lib/wait.mjs'

mkdirSync('test-results', { recursive: true })

const launch = async () => {
  const app = await electron.launch({
    args: ['.'],
    cwd: process.cwd(),
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await waitUiReady(page)
  return { app, page }
}

let { app, page } = await launch()
const errors = []
page.on('pageerror', (e) => errors.push(String(e)))

await page.getByRole('button', { name: '设置', exact: true }).click()
await page.waitForTimeout(600)

const navCount = await page.evaluate(() => {
  const aside = document.querySelector('aside')
  if (!aside) return -1
  return Array.from(aside.querySelectorAll('button')).length
})
const navLabels = await page.evaluate(() => {
  const aside = document.querySelector('aside')
  if (!aside) return []
  return Array.from(aside.querySelectorAll('button')).map((b) =>
    (b.textContent || '').replace(/\s+/g, ' ').trim(),
  )
})
console.log('[settings] 左栏分类数:', navCount)
console.log('[settings] 分类:', JSON.stringify(navLabels))
await page.screenshot({ path: 'test-results/settings-appearance.png' })

// 切到「索引」
await page.locator('aside').getByRole('button', { name: /^索引/ }).click()
await page.waitForTimeout(500)
const indexBits = await page.evaluate(() => {
  const t = document.body.innerText
  return {
    hasCommon: t.includes('常用目录'),
    hasFull: t.includes('整盘'),
    hasCustom: t.includes('自定义'),
    hasThrottle: t.includes('扫描降载'),
    hasWatch: t.includes('桌面实时监测'),
    hasPause: t.includes('暂停') || t.includes('增量刷新'),
  }
})
console.log('[settings] 索引分类内容:', JSON.stringify(indexBits))
await page.screenshot({ path: 'test-results/settings-index.png' })

// 切到「收纳」
await page.locator('aside').getByRole('button', { name: /^收纳/ }).click()
await page.waitForTimeout(500)
const orgBits = await page.evaluate(() => {
  const t = document.body.innerText
  return { hasShadow: t.includes('影子'), hasAuto: t.includes('自动'), hasWhite: t.includes('什么不会被搬') }
})
console.log('[settings] 收纳分类内容:', JSON.stringify(orgBits))
await page.screenshot({ path: 'test-results/settings-organize.png' })

// 切到「存储与卸载」
await page.locator('aside').getByRole('button', { name: /^存储与卸载/ }).click()
await page.waitForTimeout(500)
const storeBits = await page.evaluate(() => {
  const t = document.body.innerText
  return { hasPrograms: t.includes('Programs'), hasInbox: t.includes('DeskStation'), hasVersion: t.includes('0.1.0') }
})
console.log('[settings] 存储分类内容:', JSON.stringify(storeBits))
await page.screenshot({ path: 'test-results/settings-storage.png' })

console.log('[settings] 页面错误:', errors.length)
await app.close()

// 重启后是否还停在「存储与卸载」
;({ app, page } = await launch())
await page.getByRole('button', { name: '设置', exact: true }).click()
await page.waitForTimeout(700)
const remembered = await page.evaluate(() => ({
  tab: localStorage.getItem('settingsTab'),
  hasPrograms: document.body.innerText.includes('Programs'),
}))
console.log('[settings] 重启后所在分类:', JSON.stringify(remembered))
await app.close()

console.log('\n=== SUMMARY ===')
console.log(
  JSON.stringify(
    { navCount, navLabels, indexBits, orgBits, storeBits, remembered, errors: errors.length },
    null,
    2,
  ),
)

console.log('\n=== 判定 ===')
check('左栏 5 个分类', navCount === 5, `${navCount}`)
check(
  '分类含 外观/索引/收纳/存储与卸载',
  ['外观', '索引', '收纳', '存储与卸载'].every((x) => JSON.stringify(navLabels).includes(x)),
  JSON.stringify(navLabels),
)
check('索引分类含 常用目录/整盘/自定义', indexBits.hasCommon && indexBits.hasFull && indexBits.hasCustom, JSON.stringify(indexBits))
check('索引分类含 扫描降载 与 桌面实时监测', indexBits.hasThrottle && indexBits.hasWatch)
check('索引分类含 暂停/增量刷新', indexBits.hasPause === true)
check('收纳分类含 影子 与 自动', orgBits.hasShadow && orgBits.hasAuto)
check('收纳分类含「什么不会被搬」说明', orgBits.hasWhite === true)
check('存储分类含程序目录路径', storeBits.hasPrograms === true)
check('存储分类含数据目录', storeBits.hasInbox === true)
check('存储分类含版本号', storeBits.hasVersion === true)
check('重启后仍停在原分类', remembered.tab === 'storage', String(remembered.tab))
check('渲染错误 0', errors.length === 0, `${errors.length} 个`)
finish()