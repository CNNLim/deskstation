/**
 * 跨机器识别：桌面 = 用户桌面 ∪ 公共桌面
 *
 * 用户诉求：「将软件装到不同电脑上，面对新环境的识别能力需要提升，
 *            需要把桌面的软件全部都能识别，并让用户自己选择是否整理！」
 *
 * 为什么会有这个问题：Windows 有两个桌面目录。
 *   用户桌面 %USERPROFILE%\Desktop
 *   公共桌面 C:\Users\Public\Desktop  ← 安装程序给「所有用户」建的快捷方式都在这里
 * 只扫用户桌面，别人电脑上就会「桌面一片图标，软件里只看到一两个」。
 *
 * 判定：
 *  1 公共桌面里的快捷方式出现在收纳候选里
 *  2 用户桌面里的也在
 *  3 两边都能被标成「可整理」（用户可自行勾选）
 *  4 只勾选其中一部分时，只有那部分被整理，其它原样不动
 *  5 整理后公共桌面与用户桌面各自少了对应文件
 *  6 撤销后两个桌面的文件都回来了
 *  7 应用列表能识别两边的软件（.lnk 与 .exe 都算，安装包不算）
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
const userDesk = join(root, 'Desktop')
const pubDesk = join(root, 'PublicDesktop')
for (const d of [userDesk, pubDesk]) {
  rmSync(d, { recursive: true, force: true })
  mkdirSync(d, { recursive: true })
}

// 用户桌面：两个软件 + 一个文档
for (const f of ['ZZTEST-用户软件A.lnk', 'ZZTEST-用户软件B.lnk', 'ZZTEST-用户文档.pdf']) {
  writeFileSync(join(userDesk, f), 'x')
}
// 公共桌面：模拟「装好的软件」（别人电脑上这些就在公共桌面）
for (const f of ['ZZTEST-公共软件A.lnk', 'ZZTEST-公共软件B.lnk', 'ZZTEST-公共绿色版.exe']) {
  writeFileSync(join(pubDesk, f), 'x')
}
// 安装包不该算软件
writeFileSync(join(pubDesk, 'ZZTEST-setup.exe'), 'x')

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
const page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)

const paths = await page.evaluate(() => window.api.paths())
check('公共桌面在隔离目录里（测试不碰真实公共桌面）', paths.publicDesktop === pubDesk, paths.publicDesktop)

const cands = await page.evaluate(() => window.api.loc.candidates('desktop'))
const names = cands.map((c) => c.name)
const byName = (n) => cands.find((c) => c.name === n)
console.log('[1] 候选:', JSON.stringify(names))

check('公共桌面的软件出现在候选里', names.includes('ZZTEST-公共软件A.lnk'), JSON.stringify(names))
check('用户桌面的软件也在', names.includes('ZZTEST-用户软件A.lnk'))
check('公共桌面的 .exe 也在', names.includes('ZZTEST-公共绿色版.exe'))
// 0.1.29 起策略变了：公共桌面（所有用户共享，普通账户无写权限）只识别、不搬走，
// 否则会出现「能收纳却还原不回来」的死局。这里按新契约断言。
check(
  '用户桌面的软件标为可整理',
  byName('ZZTEST-用户软件A.lnk')?.decision === 'move',
  String(byName('ZZTEST-用户软件A.lnk')?.decision),
)
check(
  '公共桌面的软件标为「只识别不搬走」',
  byName('ZZTEST-公共软件A.lnk')?.decision === 'skip' && /公共桌面/.test(byName('ZZTEST-公共软件A.lnk')?.reason ?? ''),
  JSON.stringify([byName('ZZTEST-公共软件A.lnk')?.decision, byName('ZZTEST-公共软件A.lnk')?.reason]),
)

// 4) 只勾选一部分：用户文档（公共桌面的会被策略拦下）
const pick = cands
  .filter((c) => ['ZZTEST-公共软件A.lnk', 'ZZTEST-用户文档.pdf'].includes(c.name))
  .map((c) => c.path)
const applied = await page.evaluate((p) => window.api.loc.organize('desktop', p), pick)
console.log('[4] 整理结果:', JSON.stringify(applied))
check('用户桌面那一个被整理', applied?.ok === true && applied.moved === 1, JSON.stringify(applied))
check('公共桌面的被策略拦下并说明', (applied?.blockedByPolicy ?? 0) >= 1, JSON.stringify(applied?.blockedReason))

const userAfter = readdirSync(userDesk)
const pubAfter = readdirSync(pubDesk)
console.log('[5] 用户桌面:', JSON.stringify(userAfter), '公共桌面:', JSON.stringify(pubAfter))
check('勾选的用户文件被搬走', !userAfter.includes('ZZTEST-用户文档.pdf'), JSON.stringify(userAfter))
// 新策略：公共桌面文件**不应**被搬走
check('公共软件没有被搬走（策略保护）', pubAfter.includes('ZZTEST-公共软件A.lnk'), JSON.stringify(pubAfter))
check('未勾选的公共软件原样还在', pubAfter.includes('ZZTEST-公共软件B.lnk'), JSON.stringify(pubAfter))
check('未勾选的用户软件原样还在', userAfter.includes('ZZTEST-用户软件A.lnk'), JSON.stringify(userAfter))

// 6) 撤销
const undone = await page.evaluate(() => window.api.loc.undo('desktop'))
console.log('[6] 撤销:', JSON.stringify(undone))
const userBack = readdirSync(userDesk)
const pubBack = readdirSync(pubDesk)
check('撤销后用户文件回来了', userBack.includes('ZZTEST-用户文档.pdf'), JSON.stringify(userBack))
check('撤销后公共软件回来了', pubBack.includes('ZZTEST-公共软件A.lnk'), JSON.stringify(pubBack))

// 7) 应用列表
const apps = await page.evaluate(() => window.api.apps.list())
const appNames = apps.apps.map((a) => a.name)
console.log('[7] 应用样例:', JSON.stringify(appNames.filter((n) => n.startsWith('ZZTEST'))))
check(
  '应用列表识别到公共桌面的软件',
  appNames.some((n) => n.startsWith('ZZTEST-公共软件A')),
  JSON.stringify(appNames.slice(0, 6)),
)
check('应用列表识别到用户桌面的软件', appNames.some((n) => n.startsWith('ZZTEST-用户软件A')))
check(
  '应用列表识别到桌面绿色版 exe',
  appNames.some((n) => n.startsWith('ZZTEST-公共绿色版')),
  JSON.stringify(appNames.filter((n) => n.includes('绿色'))),
)
// 只针对我们自己造的测试安装包判断；开始菜单里的「Inno Setup」是真软件，不能误伤
check(
  '桌面上的安装包不算「软件」',
  !appNames.some((n) => n.startsWith('ZZTEST-setup')),
  JSON.stringify(appNames.filter((n) => n.startsWith('ZZTEST-setup'))),
)

await app.close()
for (const d of [userDesk, pubDesk]) rmSync(d, { recursive: true, force: true })
check('测试数据已清理', !existsSync(userDesk))

finish()
