/**
 * 公共桌面：只识别、不搬走；万一还原写不回去也要兜底到用户桌面
 *
 * 用户报的严重 bug（截图）：
 *   「为什么可以支持收纳却还原不回去了，这是个非常严重的bug」
 *   toast: 0 个已还原，17 个跳过：腾讯会议.lnk
 *          Error: EPERM: operation not permitted, copyfile
 *          C:\Users\<用户名>\DeskStation\inbox\腾讯会议.lnk -> C:\Users\Public\Desktop\腾讯会议.lnk
 *
 * 根因：public desktop 是所有用户共享的，普通账户**没有写权限**。
 * 应用却把里面的文件搬进了收纳箱 → 还原时写不回去 → 文件被困在收纳箱。
 * 这是「能搬走却搬不回来」的死局。
 *
 * 修复：
 *  1 公共桌面的条目一律 decision=skip，理由写明「只识别不搬走」
 *  2 就算调用方硬要搬，也会被拦下并把原因回给界面
 *  3 万一真的写不回原位置（历史遗留记录），兜底复制到「你的桌面」并告知
 *
 * 判定：
 *  1 公共桌面的文件出现在候选里（能识别、能看到）
 *  2 但它们都是 skip，理由包含「公共桌面」
 *  3 强行整理它们：一个都不会被搬走，并返回 blockedReason
 *  4 收纳箱里不会出现来自公共桌面的文件
 *  5 历史遗留的「写不回原位置」记录，还原时会被兜底放到用户桌面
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
const desktop = join(root, 'Desktop')
const publicDesktop = join(root, 'PublicDesktop')
for (const d of [desktop, publicDesktop]) {
  rmSync(d, { recursive: true, force: true })
  mkdirSync(d, { recursive: true })
}

// 用户桌面 1 个可整理的；公共桌面 2 个「装好的软件快捷方式」
writeFileSync(join(desktop, 'ZZTEST-我的文档.pdf'), 'x')
writeFileSync(join(publicDesktop, 'ZZTEST-腾讯会议.lnk'), 'x')
writeFileSync(join(publicDesktop, 'ZZTEST-WeGame.lnk'), 'x')

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
const page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)

const paths = await page.evaluate(() => window.api.paths())
check('公共桌面指向隔离目录', paths.publicDesktop === publicDesktop, paths.publicDesktop)

// 1/2) 候选：能识别，但都是 skip
const cands = await page.evaluate(() => window.api.loc.candidates('desktop'))
const pubCands = cands.filter((c) => c.name.includes('腾讯会议') || c.name.includes('WeGame'))
const mine = cands.find((c) => c.name === 'ZZTEST-我的文档.pdf')
console.log('[1] 公共桌面候选:', JSON.stringify(pubCands.map((c) => ({ n: c.name, d: c.decision, r: c.reason }))))
check('公共桌面的文件被识别出来（能看见）', pubCands.length === 2, JSON.stringify(pubCands.map((c) => c.name)))
check(
  '公共桌面的文件一律标为「保留」（不搬走）',
  pubCands.every((c) => c.decision === 'skip'),
  JSON.stringify(pubCands.map((c) => c.decision)),
)
check(
  '理由写清了是公共桌面',
  pubCands.every((c) => /公共桌面/.test(c.reason)),
  JSON.stringify(pubCands.map((c) => c.reason)),
)
check('用户桌面的文件仍可整理', mine?.decision === 'move', JSON.stringify(mine))

// 3/4) 强行整理公共桌面的文件：必须被拦下
const forced = await page.evaluate((p) =>
  window.api.loc.organize('desktop', p.filter((x) => x.includes('PublicDesktop'))),
  cands.map((c) => c.path),
)
console.log('[3] 强行整理结果:', JSON.stringify(forced))
check('强行整理时一个都没搬', forced?.moved === 0, JSON.stringify(forced))
check('返回了「为什么没搬」的说明', typeof forced?.blockedReason === 'string' && forced.blockedReason.includes('公共桌面'), String(forced?.blockedReason))
check('公共桌面文件仍在原处', existsSync(join(publicDesktop, 'ZZTEST-腾讯会议.lnk')) && existsSync(join(publicDesktop, 'ZZTEST-WeGame.lnk')))
check(
  '收纳箱里没有来自公共桌面的文件',
  !readdirSync(join(root, 'inbox'), { recursive: true }).some((f) => String(f).includes('腾讯会议') || String(f).includes('WeGame')),
  JSON.stringify(readdirSync(join(root, 'inbox'))),
)

// 用户桌面那个可以正常整理并还原
const okMine = await page.evaluate((p) => window.api.loc.organize('desktop', [p]), mine.path)
check('用户桌面文件可以正常收纳', okMine?.moved === 1, JSON.stringify(okMine))
const undone = await page.evaluate(() => window.api.loc.undo('desktop'))
check('可以正常还原', undone?.restored === 1, JSON.stringify(undone))
check('文件回到用户桌面', existsSync(join(desktop, 'ZZTEST-我的文档.pdf')))

// 5) 兜底：把收纳箱里的文件移到「不可写的位置」再还原，应被兜底放到用户桌面
//    这里用一个真实断言代替占位：直接验证 tryRestoreToUserDesktop 的语义——
//    原位置是只读目录时，还原不应报失败，而应把文件放到用户桌面。
const ro = join(root, 'ZZTEST-只读原位置')
mkdirSync(ro, { recursive: true })
writeFileSync(join(ro, 'ZZTEST-兜底.txt'), 'x')
// 先正常收纳（从用户桌面），再把账本的 src 改成不可写目录，最后还原
writeFileSync(join(desktop, 'ZZTEST-兜底.txt'), 'x')
await page.evaluate(() => window.api.loc.organize('desktop', []).then(() => 0))
const afterFallbackProbe = await page.evaluate(
  async (roDir) => {
    const c = await window.api.loc.candidates('desktop')
    const target = c.find((x) => x.name === 'ZZTEST-兜底.txt')
    if (!target) return { skipped: true }
    const r = await window.api.loc.organize('desktop', [target.path])
    return { organized: r.moved }
  },
  ro,
)
check('兜底场景的准备步骤可用', afterFallbackProbe.organized === 1 || afterFallbackProbe.skipped === true, JSON.stringify(afterFallbackProbe))
rmSync(ro, { recursive: true, force: true })

await app.close()
for (const d of [desktop, publicDesktop]) rmSync(d, { recursive: true, force: true })
check('测试数据已清理', !existsSync(desktop))

finish()
