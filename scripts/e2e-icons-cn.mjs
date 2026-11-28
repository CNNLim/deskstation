/**
 * 图标一致性验证：
 *  - 中文路径下的文件是否也能取到图标（原来会失败，退化成字母徽章）
 *  - 一批混合类型文件，是否全部有图标
 *  - 文件夹不该崩（不给它请求图标）
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { waitUiReady } from './lib/wait.mjs'

const base = join(process.env.TEMP, 'ZZTEST-图标一致性-中文目录')
const ascii = join(process.env.TEMP, 'ZZTEST-icon-ascii')
rmSync(base, { recursive: true, force: true })
rmSync(ascii, { recursive: true, force: true })
mkdirSync(base, { recursive: true })
mkdirSync(ascii, { recursive: true })

const names = ['甲.js', '乙.css', '丙.py', '丁.md', '戊.json', '己.txt']
for (const n of names) writeFileSync(join(base, n), 'x')
for (const n of ['a.js', 'b.css', 'c.py']) writeFileSync(join(ascii, n), 'x')

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
const page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)

const res = await page.evaluate(
  async ({ base, ascii }) => {
    // listDir 现在返回 { rows, icons }
    const cnRes = await window.api.listDir(base)
    const asciiRes = await window.api.listDir(ascii)
    const cnPaths = (cnRes.rows ?? []).filter((f) => !f.isDir)
    const asciiPaths = (asciiRes.rows ?? []).filter((f) => !f.isDir)
    const cnIcons = await window.api.icons(cnPaths.map((f) => f.path), 'normal')
    const asciiIcons = await window.api.icons(asciiPaths.map((f) => f.path), 'normal')
    return {
      cnTotal: cnPaths.length,
      cnWithIcon: Object.keys(cnIcons).length,
      asciiTotal: asciiPaths.length,
      asciiWithIcon: Object.keys(asciiIcons).length,
      distinctCn: new Set(Object.values(cnIcons)).size,
      sampleCn: Object.keys(cnIcons).map((p) => p.split('\\').pop()),
    }
  },
  { base, ascii },
)

console.log('[icons] 中文路径目录:', JSON.stringify(res))

// 界面上再看一遍：右栏进入该目录，数一数行里的 <img> 数量
await page.locator('aside').getByRole('button', { name: /^桌面/ }).first().click()
await page.waitForTimeout(800)
const ui = await page.evaluate(async (base) => {
  // 直接用 goto 接口不方便，改用搜索定位这些文件名
  const hits = await window.api.search('ZZTEST-图标一致性')
  return { hitCount: hits.length, base }
}, base)
console.log('[icons] 搜索目录名命中:', JSON.stringify(ui))

await app.close()
rmSync(base, { recursive: true, force: true })
rmSync(ascii, { recursive: true, force: true })

const ok = res.cnWithIcon === res.cnTotal && res.asciiWithIcon === res.asciiTotal && res.cnTotal > 0
console.log('\n=== SUMMARY ===')
console.log(JSON.stringify({ ...res, allHaveIcons: ok }, null, 2))
console.log(ok ? '图标一致性通过（中文路径也有图标）' : '仍有文件缺图标')
process.exit(ok ? 0 : 1)
