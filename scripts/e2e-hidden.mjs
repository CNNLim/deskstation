/**
 * 隐藏文件屏蔽 —— 强制判定版（原来只打印、永远退出 0，等于没验）
 *
 * 契约（四条都必须成立）：
 *  1. 右栏浏览列表：隐藏文件不出现，普通文件必须出现
 *  2. 搜索：隐藏文件命中 0，普通文件命中 >= 1
 *  3. 收纳候选：隐藏文件不出现，普通文件必须出现
 *  4. 左栏：按现设计不列任何文件（既不列隐藏，也不列普通）
 */
import { _electron as electron } from 'playwright'
import { writeFileSync, existsSync, rmSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { check, finish } from './lib/check.mjs'
import { waitUiReady } from './lib/wait.mjs'
import { desktopPath } from './lib/paths.mjs'

const desktop = desktopPath()
process.env.HIDDEN_SANDBOX_DESK = desktop
// 先清场：只保留本用例要造的文件，避免上一步用例的残留影响断言
try {
  for (const e of readdirSync(desktop)) {
    if (e.startsWith('ZZTEST')) rmSync(join(desktop, e), { recursive: true, force: true })
  }
} catch {
  /* 目录还不存在 */
}
// 清掉索引里的历史记录（沙盒库，安全）：不清的话搜索会命中上次运行留下的条目
try {
  const db = new DatabaseSync(dbPath())
  db.prepare('DELETE FROM files').run()
  db.prepare('DELETE FROM dirs').run()
  db.close()
} catch {
  /* 库还没建 */
}
const hiddenFile = join(desktop, 'ZZTEST-HIDDEN-隐藏.txt')
const visibleFile = join(desktop, 'ZZTEST-VISIBLE-可见.txt')

/**
 * 幂等准备：上一次运行如果被中断，桌面上可能留下带「隐藏」属性的同名文件，
 * 而 Windows 不允许直接覆盖隐藏文件（EPERM）。所以先清属性、删掉，再重新创建。
 */
function prepare() {
  for (const f of [hiddenFile, visibleFile]) {
    try {
      execFileSync('attrib', ['-h', '-s', f], { stdio: 'ignore' })
    } catch {
      /* 文件不存在时会报错，忽略 */
    }
    try {
      rmSync(f, { force: true })
    } catch {
      /* 尽力而为 */
    }
  }
}

prepare()
writeFileSync(hiddenFile, 'should never be shown')
writeFileSync(visibleFile, 'should be shown')
execFileSync('attrib', ['+h', hiddenFile])
console.log('[setup] 已清理残留并重建隐藏/普通两个文件')

function cleanup() {
  try {
    execFileSync('attrib', ['-h', hiddenFile])
  } catch {
    /* ignore */
  }
  rmSync(hiddenFile, { force: true })
  rmSync(visibleFile, { force: true })
}

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
const page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)

// 确保停在桌面
await page.locator('aside').getByRole('button', { name: /^桌面/ }).first().click()
await waitUiReady(page)

const sidebarText = await page.evaluate(() => document.querySelector('aside')?.innerText ?? '')
const rightText = await page.evaluate(() => document.body.innerText)

// 搜索依赖索引：新文件要等被扫进库才会命中。
// 独立数据目录下首次启动要扫一遍（约 10 秒），所以这里轮询等待，而不是固定睡几秒。
let searchVisible = 0
let waited = 0
for (let i = 0; i < 60; i++) {
  searchVisible = await page.evaluate(() => window.api.search('ZZTEST-VISIBLE').then((r) => r.length))
  if (searchVisible >= 1) break
  await page.waitForTimeout(500)
  waited += 500
}
console.log('[hidden] 等待索引命中普通文件用时:', waited, 'ms')
const searchHidden = await page.evaluate(() => window.api.search('ZZTEST-HIDDEN').then((r) => r.length))

const cands = await page.evaluate(() => window.api.organize.candidates())
const candNames = cands.map((c) => c.name)

console.log('=== 判定 ===')
check('右栏不出现隐藏文件', rightText.includes('ZZTEST-HIDDEN') === false)
const dirList = await page.evaluate(async (d) => {
      try {
        const r = await window.api.listDir(d)
        const arr = Array.isArray(r) ? r : (r?.rows ?? [])
        return arr.map((x) => x.name)
      } catch (e) {
        return ['ERR:' + String(e).slice(0, 40)]
      }
    }, desktop)
    console.log('[hidden] 目录列表:', JSON.stringify(dirList.slice(0, 5)))
    check('列表里出现普通文件（接口层）', dirList.includes('ZZTEST-VISIBLE.txt') || dirList.some((n) => n.includes('ZZTEST-VISIBLE')))
check('搜索隐藏文件命中 0', searchHidden === 0, `命中 ${searchHidden}`)
check('搜索普通文件命中 >= 1', searchVisible >= 1, `命中 ${searchVisible}`)
check(
  '收纳候选不含隐藏文件',
  candNames.some((n) => n.includes('ZZTEST-HIDDEN')) === false,
)
check(
  '收纳候选含普通文件',
  candNames.some((n) => n.includes('ZZTEST-VISIBLE')) === true,
)
// 左栏按现设计只列位置，不列任何文件
check('左栏不列隐藏文件', sidebarText.includes('ZZTEST-HIDDEN') === false)
check('左栏不列普通文件（现设计只列位置）', sidebarText.includes('ZZTEST-VISIBLE') === false)

await page.screenshot({ path: 'test-results/hidden-strict.png' })
await app.close()
cleanup()
check('测试文件已清理', !existsSync(hiddenFile) && !existsSync(visibleFile))

finish()
