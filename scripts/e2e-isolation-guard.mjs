/**
 * 隔离安全闸：测试绝不能碰真实桌面
 *
 * 背景（真实事故）：整理「桌面」位置会把文件搬进收纳箱。
 * 之前测试进程的 paths.desktop 指向用户真实桌面，一次误调用就搬走了
 * 用户桌面上的 12 个文件。全部已还原，并加了这道闸防止再犯。
 *
 * 本用例断言：
 *  1. 隔离运行时，应用报告 desktop 必须在 DESKSTATION_DATA 之下
 *  2. 应用的 desktop 绝不等于用户真实桌面
 *  3. 隔离运行时 inbox 也在 DESKSTATION_DATA 之下
 *  4. 真实桌面的文件数在一个用例前后不变化
 */
import { _electron as electron } from 'playwright'
import { readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { check, finish } from './lib/check.mjs'
import { waitUiReady } from './lib/wait.mjs'

const dataDir = process.env.DESKSTATION_DATA
if (!dataDir) {
  console.error('[拒绝运行] 必须设置 DESKSTATION_DATA（用 run-all-tests.mjs 运行）')
  process.exit(2)
}

const realDesktop = join(process.env.USERPROFILE ?? '', 'Desktop')
const countReal = () => {
  try {
    return readdirSync(realDesktop).length
  } catch {
    return -1
  }
}
const before = countReal()
console.log('[闸] 真实桌面文件数（前）:', before)

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
const page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)

const p = await page.evaluate(() => window.api.paths())
console.log('[闸] 应用报告:', JSON.stringify({ desktop: p.desktop, inbox: p.inbox, dataRoot: p.dataRoot }))

const lower = (s) => s.toLowerCase()

// 1. 桌面必须在隔离根目录下
check(
  '隔离运行时 desktop 位于 DESKSTATION_DATA 之下',
  lower(p.desktop).startsWith(lower(dataDir)),
  `${p.desktop} 应在 ${dataDir} 下`,
)

// 2. 桌面绝不能是真实桌面
check('desktop 不等于用户真实桌面', lower(p.desktop) !== lower(realDesktop), p.desktop)

// 3. 收纳箱同样在隔离目录下
check('inbox 位于 DESKSTATION_DATA 之下', lower(p.inbox).startsWith(lower(dataDir)), p.inbox)

// 4. 沙盒桌面确实存在且带测试文件（保证「整理桌面」类用例仍有素材）
check('沙盒桌面已就绪', existsSync(p.desktop), p.desktop)
const sbCount = readdirSync(p.desktop).length
check('沙盒桌面里有测试文件', sbCount > 0, `${sbCount} 项`)

// 5. 真的去整理一次桌面：文件应进沙盒收纳箱，真实桌面纹丝不动
const org = await page.evaluate(() => window.api.loc.organize('desktop'))
console.log('[闸] 整理沙盒桌面:', JSON.stringify({ moved: org.moved, inbox: org.inbox }))
check('整理的是沙盒桌面（有搬运）', org.moved > 0, `moved=${org.moved}`)
check('搬运目标是沙盒收纳箱', lower(org.inbox).startsWith(lower(dataDir)), org.inbox)

const after = countReal()
console.log('[闸] 真实桌面文件数（后）:', after)
check('真实桌面文件数未变化', before === after, `${before} → ${after}`)

// 撤回来，保持干净
await page.evaluate(() => window.api.loc.undo('desktop'))

await app.close()
finish()
