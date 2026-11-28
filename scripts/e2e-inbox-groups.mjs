/**
 * 收纳箱分类验证：PDF / Word / Excel / PPT / 图片 / 压缩包 各自成组。
 */
import { _electron as electron } from 'playwright'
import { writeFileSync, rmSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const inbox = join(process.env.USERPROFILE, 'DeskStation', 'inbox')
const checks = []
const check = (n, ok, d) => {
  console.log(`  ${ok ? '[ok]  ' : '[FAIL]'} ${n}${d ? ' — ' + d : ''}`)
  checks.push({ n, ok })
}

// 造 6 类各一个（用 ZZTEST 前缀，便于清理）
const made = []
const specs = [
  ['ZZTEST-分类-pdf.pdf', 'pdf'],
  ['ZZTEST-分类-word.docx', 'word'],
  ['ZZTEST-分类-excel.xlsx', 'excel'],
  ['ZZTEST-分类-ppt.pptx', 'ppt'],
  ['ZZTEST-分类-图.png', 'image'],
  ['ZZTEST-分类-包.zip', 'archive'],
]
for (const [name] of specs) {
  const p = join(inbox, name)
  try {
    writeFileSync(p, 'x')
    made.push(p)
  } catch (e) {
    console.log('  写文件失败（收纳箱可能不存在）:', String(e).slice(0, 80))
  }
}
console.log('[inbox] 已造测试文件:', made.length)

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
const page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await page.waitForTimeout(2500)

await page.locator('aside').getByRole('button', { name: /^收纳箱/ }).first().click()
await page.waitForTimeout(2000)

const info = await page.evaluate(() => {
  const heads = Array.from(document.querySelectorAll('button'))
    .map((b) => b.innerText.trim())
    .filter((t) => /^(PDF|Word 文档|Excel 表格|PPT 演示|图片|压缩包|其他)\s*\n?\d+/.test(t) || /^(PDF|Word 文档|Excel 表格|PPT 演示|图片|压缩包|其他)\b/.test(t))
  const rows = Array.from(document.querySelectorAll('.list-row')).map((r) => r.innerText.split('\n')[0].trim())
  const summary = document.body.innerText.includes('按类型分组')
  return { heads, rows, summary, rowCount: rows.length }
})
console.log('[inbox] 分组标题:', JSON.stringify(info.heads))
console.log('[inbox] 行:', JSON.stringify(info.rows))
console.log('[inbox] 有汇总行:', info.summary)

check('出现分组标题', info.heads.length >= 6, `${info.heads.length} 组`)
check('PDF 组存在', info.heads.some((t) => t.startsWith('PDF')))
check('Word 组存在', info.heads.some((t) => t.includes('Word')))
check('Excel 组存在', info.heads.some((t) => t.includes('Excel')))
check('PPT 组存在', info.heads.some((t) => t.includes('PPT')))
check('图片 组存在', info.heads.some((t) => t.includes('图片')))
check('压缩包 组存在', info.heads.some((t) => t.includes('压缩包')))
check('6 个文件都列出', info.rowCount >= 6, `${info.rowCount} 行`)
check('显示分类汇总', info.summary === true)

await page.screenshot({ path: 'test-results/inbox-grouped.png' })

// 折叠一组，验证可收起
const firstHead = page.locator('button').filter({ hasText: /^PDF/ }).first()
if ((await firstHead.count()) > 0) {
  await firstHead.click()
  await page.waitForTimeout(500)
  const afterCollapse = await page.evaluate(
    () => Array.from(document.querySelectorAll('.list-row')).length,
  )
  check('点标题可折叠该组', afterCollapse < info.rowCount, `折叠后 ${afterCollapse} 行`)
}

await app.close()

// 清理
let cleaned = true
for (const p of made) {
  try {
    rmSync(p, { force: true })
  } catch {
    cleaned = false
  }
}
const left = existsSync(inbox) ? readdirSync(inbox).filter((n) => n.startsWith('ZZTEST')) : []
console.log('[inbox] 清理后残留:', left.length)
check('测试文件已清理', left.length === 0 && cleaned)

const failed = checks.filter((c) => !c.ok)
console.log('\n=== SUMMARY ===')
console.log(JSON.stringify({ total: checks.length, failed: failed.map((f) => f.n) }, null, 2))
process.exit(failed.length === 0 ? 0 : 1)
