/**
 * 真实用户路径测试（不迁就实现，按人怎么用就怎么测）：
 *
 *  1. 在磁盘上真造一个文件夹，里面放两个文件
 *  2. 把它加进左栏「其他位置」
 *  3. 点进去，确认中间显示这两个文件
 *  4. 点 × 把它移除
 *  5. 核对四件事：
 *     a) 左栏不再有它
 *     b) 中间不再停在它（回到桌面）
 *     c) 磁盘上的文件夹和两个文件都还在（移除 ≠ 删除）
 *     d) 左栏不再重复罗列桌面文件（之前的重复 bug）
 */
import { _electron as electron } from 'playwright'
import { mkdtempSync, writeFileSync, existsSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { check, finish } from './lib/check.mjs'
import { waitUiReady } from './lib/wait.mjs'

// ── 1. 造一个真目录 ──
const root = mkdtempSync(join(tmpdir(), 'ZZTEST-位置-'))
const f1 = join(root, '内页-甲.txt')
const f2 = join(root, '内页-乙.txt')
writeFileSync(f1, 'aaa')
writeFileSync(f2, 'bbb')
console.log('[user] 造好目录:', root)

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

// ── 2. 先把它加进设置（等价于用户点「+ 添加」选了这个目录）──
let { app, page } = await launch()
await page.evaluate(async (p) => {
  const cur = await window.api.settings.get()
  const list = cur.sidebarLocations ? JSON.parse(cur.sidebarLocations) : []
  list.push({ label: p, path: p })
  await window.api.settings.set('sidebarLocations', JSON.stringify(list))
}, root)
await app.close()

// ── 3. 重新打开（左栏从设置里读）──
;({ app, page } = await launch())

const asideText = async () => page.evaluate(() => document.querySelector('aside')?.innerText ?? '')
const bodyText = async () => page.evaluate(() => document.body.innerText)
const breadcrumb = async () =>
  page.evaluate(() => {
    const els = Array.from(document.querySelectorAll('.mono'))
    const t = els.map((e) => e.textContent || '').find((x) => x.includes(':\\'))
    return t || ''
  })

let aside = await asideText()
console.log('[user] 左栏含新位置:', aside.includes(join(root)), '| 或末段名:', aside.includes('ZZTEST-位置'))

// 点进这个位置
const locBtn = page.locator('aside').getByRole('button', { name: /ZZTEST-位置/ }).first()
await locBtn.click()
await page.waitForTimeout(1500)
const inWhere = await breadcrumb()
const middleHasFiles =
  (await bodyText()).includes('内页-甲.txt') && (await bodyText()).includes('内页-乙.txt')
console.log('[user] 点进去后中间路径:', inWhere)
console.log('[user] 中间显示两个文件:', middleHasFiles)
await page.screenshot({ path: 'test-results/user-before-remove.png' })

// ── 4. 点 × 移除 ──
const removeBtn = page.locator('aside').getByRole('button', { name: '×' }).last()
await removeBtn.click()
await page.waitForTimeout(1600)

// ── 5. 四项核对 ──
aside = await asideText()
const body = await bodyText()
const afterWhere = await breadcrumb()

const a_goneFromSidebar = !aside.includes('ZZTEST-位置')
const b_middleMovedAway = !afterWhere.includes('ZZTEST-位置')
const c_diskIntact =
  existsSync(root) && existsSync(f1) && existsSync(f2) && readdirSync(root).length === 2

// d) 左栏不再罗列桌面上的文件：桌面上的真实文件名不应出现在 aside 里
const deskFiles = await page.evaluate(async () => {
  const p = await window.api.paths()
  // listDir 现在返回 { rows, icons }
  const res = await window.api.listDir(p.desktop)
  return (res.rows ?? []).slice(0, 5).map((r) => r.name)
})
const d_noDuplicate = deskFiles.every((n) => !aside.includes(n))
const toastShown = body.includes('文件仍在原处') || body.includes('没有被删除')

console.log('[user] 移除后中间路径:', afterWhere)
console.log('[user] a) 左栏已无该位置:', a_goneFromSidebar)
console.log('[user] b) 中间已离开该位置:', b_middleMovedAway)
console.log('[user] c) 磁盘文件完好:', c_diskIntact, '| 目录内容:', readdirSync(root).join(', '))
console.log('[user] d) 左栏不再重复桌面文件:', d_noDuplicate, '| 抽查:', deskFiles.join(' / '))
console.log('[user] 提示语说明未删除:', toastShown)
await page.screenshot({ path: 'test-results/user-after-remove.png' })

await app.close()

// 清理测试目录（只删我们造的这一个）
rmSync(root, { recursive: true, force: true })
console.log('[user] 测试目录已清理:', !existsSync(root))

console.log('\n=== SUMMARY ===')
console.log(
  JSON.stringify(
    {
      addedAndEntered: middleHasFiles,
      pathBeforeRemove: inWhere,
      pathAfterRemove: afterWhere,
      a_goneFromSidebar,
      b_middleMovedAway,
      c_diskIntact,
      d_noDuplicate,
      toastShown,
    },
    null,
    2,
  ),
)

console.log('\n=== 判定 ===')
check('成功进入并看到文件夹内容', middleHasFiles === true)
check('移除前路径为该文件夹', inWhere.toLowerCase().includes('zztest'), inWhere)
check('a) 左栏已无该位置', a_goneFromSidebar === true)
check('b) 中间已离开该位置（回到桌面）', b_middleMovedAway === true, afterWhere)
check('c) 磁盘文件完好（移除≠删除）', c_diskIntact === true)
check('d) 左栏不再重复列桌面文件', d_noDuplicate === true)
check('提示语说明未删除', toastShown === true)
finish()