/**
 * 重装检测 + 全新开始 + 新手引导
 *
 * 用户反馈：
 *  「我们卸载之后，为什么重装回去会有上次修订的记录，这个你得优化，会有历史遗留！
 *    （注意用户数据不能删除）」
 *  「我们新装一台电脑都应当以全新的形式去弄」
 *  「你再写一个文案写一写你对于刚装这软件的新手指引使用，得有指引并且要点击的每一步
 *    高亮显示，清晰直观且动画合理的引导用户如何使用我们的软件」
 *
 * 判定：
 *  1 全新安装：不弹欢迎框，直接开始引导
 *  2 引导有遮罩、高亮环、气泡、进度、按钮
 *  3 引导能一步步推进（步数正确）
 *  4 上一步能回退
 *  5 跳过能关闭并记住（tourDone = 1）
 *  6 右上角「?」能重看
 *  7 有旧数据时（重装）：弹欢迎框，并如实显示旧数据规模
 *  8 选「继续使用原有数据」后，不再追问
 *  9 选「以全新状态开始」：写标记（不删数据），重启后旧数据被改名到 backup-时间戳
 * 10 备份目录里旧数据**确实还在**（数据不能删）
 * 11 全新开始之后，索引/账本都是空的
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, rmSync, existsSync, writeFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { check, finish } from './lib/check.mjs'
import { desktopPath, inboxPath } from './lib/paths.mjs'
import { waitUiReady } from './lib/wait.mjs'

if (!process.env.DESKSTATION_DATA) {
  console.error('[拒绝运行] 必须设置 DESKSTATION_DATA（用 run-all-tests.mjs 运行）')
  process.exit(2)
}

const root = process.env.DESKSTATION_DATA
const desktop = desktopPath()
const inbox = inboxPath()
rmSync(desktop, { recursive: true, force: true })
rmSync(inbox, { recursive: true, force: true })
mkdirSync(desktop, { recursive: true })
mkdirSync(inbox, { recursive: true })
for (const n of ['甲.txt', '乙.pdf', '丙.lnk']) writeFileSync(join(desktop, n), 'x', 'utf8')

/**
 * 真正的「全新安装」= 这台电脑上从来没有过索引库。
 * 跑批脚本会给每个套件预置一个索引库，这里必须清掉，
 * 否则启动快照会认为 dbExisted=true，被判定成「重装」。
 */
rmSync(join(root, 'data'), { recursive: true, force: true })
rmSync(join(root, 'backup-*'), { recursive: true, force: true })
mkdirSync(join(root, 'data'), { recursive: true })

const launch = async () => {
  const app = await electron.launch({
    args: ['.'],
    cwd: process.cwd(),
    // 抑制应用自我重启：测试自己控制「重启」这一步，避免抢 userData 锁
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, DS_NO_RELAUNCH: '1' },
  })
  for (let i = 0; i < 40; i++) {
    if (app.windows().length >= 2) break
    await new Promise((r) => setTimeout(r, 300))
  }
  const page = app.windows().find((w) => w.url().includes('index.html'))
  await page.waitForLoadState('domcontentloaded')
  await waitUiReady(page)
  await new Promise((r) => setTimeout(r, 3000))
  return { app, page }
}

// ══════════════════ 第一段：全新安装 ══════════════════
let { app, page } = await launch()

const state1 = await page.evaluate(async () => {
  const s = await window.api.app.firstRun()
  return { hasLegacy: s.hasLegacy, freshStarted: s.freshStarted }
})
console.log('[1] 全新安装 firstRun:', JSON.stringify(state1))
check('全新安装：不认为是「有旧数据」', state1.hasLegacy === false, JSON.stringify(state1))

const welcome1 = await page.evaluate(() => !!document.querySelector('[aria-label="欢迎"]'))
check('全新安装：不弹欢迎框', welcome1 === false, String(welcome1))

const tour1 = await page.evaluate(() => !!document.querySelector('[aria-label="新手引导"]'))
check('全新安装：直接开始新手引导', tour1 === true, String(tour1))

// 2) 引导的组成
const parts = await page.evaluate(() => {
  const d = document.querySelector('[aria-label="新手引导"]')
  if (!d) return null
  return {
    ring: !!d.querySelector('.tour-ring'),
    bubble: !!d.querySelector('.tour-bubble'),
    title: d.querySelector('.tour-bubble strong')?.textContent ?? null,
    counter: d.querySelector('.tour-bubble span')?.textContent ?? null,
    body: (d.querySelector('.tour-bubble p')?.textContent ?? '').length,
    buttons: Array.from(d.querySelectorAll('.tour-bubble button')).map((b) => (b.textContent ?? '').trim()),
    maskCount: d.querySelectorAll(':scope > div').length,
    bubbleBg: (() => {
      const b = d.querySelector('.tour-bubble')
      return b ? getComputedStyle(b).backgroundColor : null
    })(),
  }
})
console.log('[2] 引导结构:', JSON.stringify(parts))
check('有高亮环', parts?.ring === true)
check('有气泡', parts?.bubble === true)
check('有遮罩（4 块 + 光环 + 气泡）', (parts?.maskCount ?? 0) >= 4, String(parts?.maskCount))
check('有标题和正文', (parts?.title ?? '').length > 0 && (parts?.body ?? 0) > 20, `${parts?.title} / ${parts?.body} 字`)
check('有进度指示（1 / N）', /\d+\s*\/\s*\d+/.test(parts?.counter ?? ''), String(parts?.counter))
check('有跳过和下一步', (parts?.buttons ?? []).includes('跳过') && (parts?.buttons ?? []).some((t) => t.includes('下一步')), JSON.stringify(parts?.buttons))
check(
  '气泡背景不透明（不会透出下面的内容）',
  /^rgb\(/.test(parts?.bubbleBg ?? ''),
  String(parts?.bubbleBg),
)

// 3) 一步步推进
const total = Number((parts?.counter ?? '1 / 9').split('/')[1].trim())
const counters = []
for (let k = 0; k < 3; k++) {
  await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll('[aria-label="新手引导"] button')).find((x) => (x.textContent ?? '').includes('下一步'))
    if (b) b.click()
  })
  await new Promise((r) => setTimeout(r, 900))
  counters.push(
    await page.evaluate(() => document.querySelector('[aria-label="新手引导"] .tour-bubble span')?.textContent ?? ''),
  )
}
console.log('[3] 推进:', JSON.stringify(counters))
check('点「下一步」能逐步推进', counters[0]?.startsWith('2') && counters[2]?.startsWith('4'), JSON.stringify(counters))
check('总步数合理（>= 6）', total >= 6, String(total))

// 4) 上一步
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('[aria-label="新手引导"] button')).find((x) => (x.textContent ?? '').trim() === '上一步')
  if (b) b.click()
})
await new Promise((r) => setTimeout(r, 900))
const backCounter = await page.evaluate(
  () => document.querySelector('[aria-label="新手引导"] .tour-bubble span')?.textContent ?? '',
)
console.log('[4] 上一步后:', backCounter)
check('「上一步」能回退', backCounter.startsWith('3'), backCounter)

// 5) 跳过 + 记住
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('[aria-label="新手引导"] button')).find((x) => (x.textContent ?? '').trim() === '跳过')
  if (b) b.click()
})
await new Promise((r) => setTimeout(r, 900))
const closed = !(await page.evaluate(() => !!document.querySelector('[aria-label="新手引导"]')))
check('「跳过」能关掉引导', closed)
const tourDone = await page.evaluate(async () => (await window.api.settings.get()).tourDone ?? null)
console.log('[5] tourDone:', tourDone)
check('跳过之后记住了（tourDone = 1）', tourDone === '1', String(tourDone))

// 6) 重看：入口在「设置 → 关于与致谢 → 重新观看引导」
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('button')).find((x) => (x.textContent ?? '').trim() === '设置')
  if (b) b.click()
})
await new Promise((r) => setTimeout(r, 1200))
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('button')).find((x) =>
    (x.textContent ?? '').includes('关于与致谢'),
  )
  if (b) b.click()
})
await new Promise((r) => setTimeout(r, 1000))
const hasEntry = await page.evaluate(() =>
  Array.from(document.querySelectorAll('button')).some((x) => (x.textContent ?? '').includes('重新观看引导')),
)
check('设置页里有「重新观看引导」入口', hasEntry === true, String(hasEntry))
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('button')).find((x) =>
    (x.textContent ?? '').includes('重新观看引导'),
  )
  if (b) b.click()
})
await new Promise((r) => setTimeout(r, 1400))
check('从设置页能重看引导', await page.evaluate(() => !!document.querySelector('[aria-label="新手引导"]')))
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('[aria-label="新手引导"] button')).find((x) => (x.textContent ?? '').trim() === '跳过')
  if (b) b.click()
})
await new Promise((r) => setTimeout(r, 700))

// 制造「旧数据」：整理几个文件，产生账本
const cands = await page.evaluate(() => window.api.loc.candidates('desktop'))
if ((cands ?? []).length > 0) {
  await page.evaluate((ps) => window.api.organize.apply(ps), cands.map((c) => c.path))
  await new Promise((r) => setTimeout(r, 2200))
}
const movesBefore = await page.evaluate(async () => (await window.api.loc.moves('desktop')).length)
console.log('[0] 制造的旧数据：账本', movesBefore, '条')
await app.close()
await new Promise((r) => setTimeout(r, 1500))

// ══════════════════ 第二段：模拟重装 ══════════════════
/*
 * 先清掉「已经问过」的标记 —— 真实重装后第一次打开就是这个状态：
 * 数据还在（会被判定成有旧数据），但还没问过用户要不要全新开始。
 * 不清的话，上一段引导结束时已经写了 freshAskedAt，便不会再弹欢迎框（这是设计）。
 */
{
  const { DatabaseSync } = await import('node:sqlite')
  const dbf = join(root, 'data', 'index.db')
  if (existsSync(dbf)) {
    const d = new DatabaseSync(dbf)
    for (const k of ['freshAskedAt', 'freshStartedAt', 'tourDone']) {
      try {
        d.prepare('DELETE FROM settings WHERE key = ?').run(k)
      } catch {
        /* 表可能还没有 */
      }
    }
    d.close()
  }
}
;({ app, page } = await launch())
const welcome2 = await page.evaluate(() => !!document.querySelector('[aria-label="欢迎"]'))
check('重装（有旧数据）：弹出欢迎框', welcome2 === true, String(welcome2))

const welcomeInfo = await page.evaluate(() => {
  const d = document.querySelector('[aria-label="欢迎"]')
  if (!d) return null
  return {
    text: (d.textContent ?? '').replace(/\s+/g, ' '),
    buttons: Array.from(d.querySelectorAll('button')).map((b) => (b.textContent ?? '').replace(/\s+/g, ' ').trim()),
  }
})
console.log('[7] 欢迎框文案:', (welcomeInfo?.text ?? '').slice(0, 160))
check(
  '欢迎框如实说明「不会删除数据」',
  (welcomeInfo?.text ?? '').includes('不会删除'),
  (welcomeInfo?.text ?? '').slice(0, 80),
)
check(
  '欢迎框显示旧数据规模（收纳记录/已索引）',
  (welcomeInfo?.text ?? '').includes('收纳记录') && (welcomeInfo?.text ?? '').includes('已索引'),
)
check(
  '欢迎框有两个选择',
  (welcomeInfo?.buttons ?? []).some((t) => t.includes('继续使用原有数据')) &&
    (welcomeInfo?.buttons ?? []).some((t) => t.includes('以全新状态开始')),
  JSON.stringify(welcomeInfo?.buttons?.map((t) => t.slice(0, 12))),
)
check(
  '「以全新状态开始」明确写了会备份、不删',
  (welcomeInfo?.buttons ?? []).some((t) => t.includes('备份') && t.includes('一条都不会删')),
  JSON.stringify((welcomeInfo?.buttons ?? []).map((t) => t.slice(0, 40))),
)

// 9/10) 选「以全新状态开始」→ 写标记 → 重启后备份
const backupBefore = readdirSync(root).filter((n) => n.startsWith('backup-'))
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('[aria-label="欢迎"] button')).find((x) =>
    (x.textContent ?? '').includes('以全新状态开始'),
  )
  if (b) b.click()
})
/*
 * 此时只是「写了标记」：数据一点没动。
 * 真正的改名发生在**下次启动、开库之前**（applyPendingFresh）。
 * 所以先断言标记在、数据没动，再重启验证备份。
 */
await new Promise((r) => setTimeout(r, 1200))
const marker = existsSync(join(root, 'fresh-pending'))
const backupsNow = readdirSync(root).filter((n) => n.startsWith('backup-'))
console.log('[9] 标记已写:', marker, '| 备份目录:', JSON.stringify(backupsNow))
check('选「全新开始」先写标记（不当场动数据）', marker === true, String(marker))
check('此刻还没有备份目录（说明数据一点没动）', backupsNow.length === backupBefore.length, JSON.stringify(backupsNow))

// 应用会自己重启；这里等它退出后手动再启动（等价于重启后）
await new Promise((r) => setTimeout(r, 2500))
try {
  await app.close()
} catch {
  /* 可能已经被重启逻辑关掉了 */
}
await new Promise((r) => setTimeout(r, 1500))

;({ app, page } = await launch())
const afterBackups = readdirSync(root).filter((n) => n.startsWith('backup-'))
const markerGone = !existsSync(join(root, 'fresh-pending'))
console.log('[10] 重启后备份目录:', JSON.stringify(afterBackups), '| 标记已消费:', markerGone)
check('重启后旧数据被改名成 backup-时间戳（不是删除）', afterBackups.length === backupBefore.length + 1, JSON.stringify(afterBackups))
check('标记已被消费（下次启动不会再备份一次）', markerGone === true, String(markerGone))

// 备份里旧数据还在吗（关键：数据不能删）
const bk = afterBackups[0]
let backupHasData = false
let backupMoves = -1
if (bk) {
  const bkData = join(root, bk, 'data')
  backupHasData = existsSync(bkData)
  // 备份里的索引库应保留原来的账本
  try {
    const { DatabaseSync } = await import('node:sqlite')
    const bdb = new DatabaseSync(join(bkData, 'index.db'), { readOnly: true })
    backupMoves = bdb.prepare('SELECT COUNT(*) c FROM moves').get().c
    bdb.close()
  } catch {
    backupMoves = -1
  }
}
console.log('[10] 备份里有 data 目录:', backupHasData, '| 备份里的账本:', backupMoves)
check('备份目录里旧数据**确实还在**（没有删除任何东西）', backupHasData === true)
check('备份里的账本条数 = 整理前的条数', backupMoves === movesBefore, `备份 ${backupMoves} / 原来 ${movesBefore}`)

// 11) 全新状态：账本清空、索引清空
const fresh = await page.evaluate(async () => {
  const s = await window.api.app.firstRun()
  const moves = await window.api.loc.moves('desktop')
  return { hasLegacy: s.hasLegacy, freshStarted: s.freshStarted, moves: moves.length }
})
console.log('[11] 全新开始之后:', JSON.stringify(fresh))
check('全新开始之后账本是空的', fresh.moves === 0, String(fresh.moves))
check('全新开始之后不再被认为是「有旧数据」', fresh.hasLegacy === false, JSON.stringify(fresh))
check('记下了「以全新状态开始」这件事', fresh.freshStarted === true, String(fresh.freshStarted))

const tourAfterFresh = await page.evaluate(() => !!document.querySelector('[aria-label="新手引导"]'))
check('全新开始之后会重新走一遍新手引导（全新体验）', tourAfterFresh === true, String(tourAfterFresh))

await app.close()
rmSync(desktop, { recursive: true, force: true })
rmSync(inbox, { recursive: true, force: true })
check('测试数据已清理', !existsSync(desktop))

finish()
