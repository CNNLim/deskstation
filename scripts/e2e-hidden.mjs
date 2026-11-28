/**
 * 隐藏文件验证：桌面放一个隐藏文件 + 一个普通文件。
 * 要求：隐藏文件在左栏、右栏、搜索结果里都不得出现；普通文件必须出现。
 */
import { _electron as electron } from 'playwright'
import { writeFileSync, existsSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

const desktop = process.env['USERPROFILE'] + '\\Desktop'
const hiddenFile = join(desktop, 'ZZTEST-HIDDEN-隐藏.txt')
const visibleFile = join(desktop, 'ZZTEST-VISIBLE-可见.txt')

writeFileSync(hiddenFile, 'should never be shown')
writeFileSync(visibleFile, 'should be shown')
execFileSync('attrib', ['+h', hiddenFile])
console.log('[hidden] 已创建并设为隐藏:', existsSync(hiddenFile))

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
const page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await page.waitForTimeout(3000)

// 左栏：桌面清单
const sidebarText = await page.evaluate(() => {
  const aside = document.querySelector('aside')
  return aside ? aside.innerText : ''
})
console.log('[hidden] 左栏出现隐藏文件:', sidebarText.includes('ZZTEST-HIDDEN'))
// 存档 27 起，左栏只作位置入口、不再罗列桌面文件（避免与中间重复），
// 所以普通文件也不该出现在左栏。这里断言的是当前设计，而不是旧行为。
console.log('[hidden] 左栏出现普通文件（按现设计应为 false）:', sidebarText.includes('ZZTEST-VISIBLE'))

// 右栏：桌面列表
const rightText = await page.evaluate(() => {
  const main = document.querySelector('main') || document.body
  return main.innerText
})
console.log('[hidden] 右栏出现隐藏文件:', rightText.includes('ZZTEST-HIDDEN'))
console.log('[hidden] 右栏出现普通文件:', rightText.includes('ZZTEST-VISIBLE'))

// 搜索
const searchHidden = await page.evaluate(() => window.api.search('ZZTEST-HIDDEN').then((r) => r.length))
const searchVisible = await page.evaluate(() => window.api.search('ZZTEST-VISIBLE').then((r) => r.length))
console.log('[hidden] 搜索隐藏文件命中:', searchHidden)
console.log('[hidden] 搜索普通文件命中:', searchVisible)

// 收纳候选
const cands = await page.evaluate(() => window.api.organize.candidates())
const candNames = cands.map((c) => c.name)
console.log('[hidden] 收纳候选里含隐藏文件:', candNames.some((n) => n.includes('ZZTEST-HIDDEN')))
console.log('[hidden] 收纳候选里含普通文件:', candNames.some((n) => n.includes('ZZTEST-VISIBLE')))

// 界面上的「+ 添加」按钮存在
const addBtn = await page.getByRole('button', { name: /\+ 添加/ }).count()
console.log('[hidden] 左栏「+ 添加」按钮数:', addBtn)

await page.screenshot({ path: 'test-results/sidebar-desktop-files.png' })
await app.close()

// 清理
try {
  execFileSync('attrib', ['-h', hiddenFile])
} catch {
  /* ignore */
}
rmSync(hiddenFile, { force: true })
rmSync(visibleFile, { force: true })
console.log('[hidden] 测试文件已清理:', !existsSync(hiddenFile) && !existsSync(visibleFile))

console.log('\n=== SUMMARY ===')
console.log(
  JSON.stringify(
    {
      sidebarShowsHidden: sidebarText.includes('ZZTEST-HIDDEN'),
      sidebarShowsVisible: sidebarText.includes('ZZTEST-VISIBLE'),      rightShowsHidden: rightText.includes('ZZTEST-HIDDEN'),
      rightShowsVisible: rightText.includes('ZZTEST-VISIBLE'),
      searchHidden,
      searchVisible,
      candidatesHaveHidden: candNames.some((n) => n.includes('ZZTEST-HIDDEN')),
      candidatesHaveVisible: candNames.some((n) => n.includes('ZZTEST-VISIBLE')),
      addButton: addBtn,
    },
    null,
    2,
  ),
)
