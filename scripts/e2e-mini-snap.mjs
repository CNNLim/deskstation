/**
 * 小窗统一交互：边缘吸附收纳 + 待办不透明占位 + 收起动画平滑
 *
 * 用户反馈：
 *  「小窗收起动画还是太有问题了」
 *  「这个待办为什么下面空白还会透明占用呢」
 *  「所有小窗的交互逻辑应当一样，我们可以自定义挪到想要的位置」
 *  「右键支持收纳，移到最顶部就能顶部自动收起，移动左右或者底部都可以自动收起」
 *
 * 判定：
 *  1 拖到顶部松手 → 吸附 top 且开启自动收起（只露一条边）
 *  2 拖到底部松手 → 吸附 bottom + 自动收起
 *  3 拖到左侧松手 → 吸附 left + 自动收起
 *  4 拖到右侧松手 → 吸附 right + 自动收起
 *  5 拖到屏幕中间松手 → 保持浮动，不吸附（不能乱吸）
 *  6 待办小窗的外壳填满窗口（下方没有透明空白区）
 *  7 待办窗口高度贴合内容（不会留一大块空）
 *  8 收起/展开是平滑过渡（有中间帧，不是瞬跳）
 *  9 收起后只露 <= 14px
 * 10 待办小窗和默认小窗的交互一致（都能贴四条边 + 自动收起）
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, rmSync, existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { check, finish } from './lib/check.mjs'
import { waitUiReady } from './lib/wait.mjs'

if (!process.env.DESKSTATION_DATA) {
  console.error('[拒绝运行] 必须设置 DESKSTATION_DATA（用 run-all-tests.mjs 运行）')
  process.exit(2)
}

const root = process.env.DESKSTATION_DATA
const desktop = join(root, 'Desktop')
rmSync(desktop, { recursive: true, force: true })
mkdirSync(desktop, { recursive: true })
writeFileSync(join(desktop, 'a.txt'), 'x', 'utf8')

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
for (let i = 0; i < 40; i++) {
  if (app.windows().length >= 2) break
  await new Promise((r) => setTimeout(r, 300))
}
const page = app.windows().find((w) => w.url().includes('index.html'))
const mini = app.windows().find((w) => w.url().includes('mini.html') && w.url().endsWith('key='))
check('主窗口与小窗都在', !!page && !!mini)
if (!page || !mini) {
  await app.close()
  finish()
}
await page.waitForLoadState('domcontentloaded')
await mini.waitForLoadState('domcontentloaded')
await waitUiReady(page)
await new Promise((r) => setTimeout(r, 3000))

const workArea = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea)
const pos = () => mini.evaluate(() => window.api.mini.pos(''))
const dockState = () => mini.evaluate(() => window.api.mini.dock(''))

/**
 * 模拟「拖到某处松手」：先移动窗口，再触发 snapEdge
 * （真实交互里 pointerup 会自动调它，这里直接调等价）。
 */
const moveThenSnap = async (x, y) => {
  await mini.evaluate(async (p) => {
    await window.api.mini.moveTo('', p.x, p.y)
  }, { x, y })
  await new Promise((r) => setTimeout(r, 450))
  const r = await mini.evaluate(() => window.api.mini.snapEdge(''))
  await new Promise((r) => setTimeout(r, 1000))
  return { edge: r?.edge, dock: await dockState(), pos: await pos() }
}

// 1) 顶部
const top = await moveThenSnap(900, 6)
console.log('[1] 拖到顶部:', JSON.stringify(top))
check('拖到顶部松手 → 吸附 top', top.dock.edge === 'top', JSON.stringify(top.dock))
check('拖到顶部松手 → 自动收起已开启', top.dock.autoHide === true, JSON.stringify(top.dock))
// 露出的高度 = (窗口上沿 + 高度) - 屏幕上沿。y 是负数时不能直接用 -y。
const stripTop = top.pos.y + top.pos.height - workArea.y
check('顶部收起后只露一条边（<= 14px）', stripTop <= 14, `露出 ${stripTop}px（y=${top.pos.y}, h=${top.pos.height}）`)

// 2) 底部
const bottom = await moveThenSnap(900, workArea.y + workArea.height - 320)
console.log('[2] 拖到底部:', JSON.stringify(bottom))
check('拖到底部松手 → 吸附 bottom', bottom.dock.edge === 'bottom', JSON.stringify(bottom.dock))
check('底部自动收起已开启', bottom.dock.autoHide === true, JSON.stringify(bottom.dock))

// 3) 左侧
const left = await moveThenSnap(6, 400)
console.log('[3] 拖到左侧:', JSON.stringify(left))
check('拖到左侧松手 → 吸附 left', left.dock.edge === 'left', JSON.stringify(left.dock))

// 4) 右侧
const right = await moveThenSnap(workArea.x + workArea.width - 300, 400)
console.log('[4] 拖到右侧:', JSON.stringify(right))
check('拖到右侧松手 → 吸附 right', right.dock.edge === 'right', JSON.stringify(right.dock))

// 5) 中间 → 不吸附
const middle = await moveThenSnap(600, 400)
console.log('[5] 拖到中间:', JSON.stringify(middle))
check('拖到中间 → 保持浮动（不乱吸附）', middle.dock.edge === 'none', JSON.stringify(middle.dock))
check('拖到中间 → 不再自动收起', middle.dock.autoHide === false, JSON.stringify(middle.dock))

// 8/9) 平滑收起：贴顶后连采样，应有中间帧、最终只剩一条
await mini.evaluate(async () => {
  await window.api.mini.setDockEdge('', 'top')
  await window.api.mini.setAutoHide('', true)
})
await new Promise((r) => setTimeout(r, 1200))
// 把鼠标停在细条上让它展开
const pb = await pos()
const stripY = workArea.y + 3
const ps = `
Add-Type @"
using System; using System.Runtime.InteropServices;
public class MS { [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); }
"@
[MS]::SetCursorPos(${Math.round(pb.x + pb.width / 2)}, ${stripY})
`
const { execFileSync } = await import('node:child_process')
const run = (c) => {
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-Command', c], { stdio: 'ignore' })
  } catch {
    /* 忽略 */
  }
}
run(ps)
const expandSamples = []
for (let i = 0; i < 12; i++) {
  await new Promise((r) => setTimeout(r, 45))
  expandSamples.push((await pos()).y)
}
const distinct = [...new Set(expandSamples)]
console.log('[8] 展开采样:', JSON.stringify(expandSamples))
check(
  '展开是平滑过渡（有中间帧，不是瞬跳）',
  distinct.length > 2,
  `不同位置 ${distinct.length} 个: ${JSON.stringify(distinct)}`,
)

// 移开 → 收起
run(`Add-Type @"\nusing System; using System.Runtime.InteropServices;\npublic class MS2 { [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); }\n"@\n[MS2]::SetCursorPos(960, 800)`)
await new Promise((r) => setTimeout(r, 1500))
const collapsed = await pos()
console.log('[9] 收起后:', JSON.stringify(collapsed))
const stripCollapsed = collapsed.y + collapsed.height - workArea.y
check('收起后只露一条边（<= 14px）', stripCollapsed <= 14, `露出 ${stripCollapsed}px（y=${collapsed.y}, h=${collapsed.height}）`)

// 6/7/10) 待办小窗：外壳填满 + 贴合内容 + 同样能吸附
await page.evaluate(() => window.api.todo.open())
await new Promise((r) => setTimeout(r, 4000))
const tw = app.windows().find((w) => w.url().includes('todo=1'))
check('待办小窗已打开', !!tw)
if (tw) {
  await tw.waitForLoadState('domcontentloaded')
  await new Promise((r) => setTimeout(r, 1500))
  const fills = await tw.evaluate(() => {
    const s = document.querySelector('.mini-shell')
    if (!s) return null
    return {
      shellH: Math.round(s.getBoundingClientRect().height),
      winH: window.innerHeight,
      ok: Math.abs(s.getBoundingClientRect().height - window.innerHeight) <= 2,
    }
  })
  console.log('[6] 待办外壳:', JSON.stringify(fills))
  check('待办外壳填满窗口（下方没有透明空白区）', fills?.ok === true, JSON.stringify(fills))

  const tp = await tw.evaluate(() => window.api.mini.pos('todo'))
  check('待办窗口高度贴合内容（不留大块空白）', tp.height < 400, `h=${tp.height}`)

  // 10) 待办也能吸附到边
  await tw.evaluate(async () => {
    await window.api.mini.moveTo('todo', 900, 6)
  })
  await new Promise((r) => setTimeout(r, 450))
  const te = await tw.evaluate(() => window.api.mini.snapEdge('todo'))
  await new Promise((r) => setTimeout(r, 1000))
  const td = await tw.evaluate(() => window.api.mini.dock('todo'))
  console.log('[10] 待办吸附:', JSON.stringify({ e: te, d: td }))
  check('待办小窗也能拖到顶部自动收起（交互和小窗一致）', td.edge === 'top' && td.autoHide === true, JSON.stringify(td))
}

await app.close()
rmSync(desktop, { recursive: true, force: true })
check('测试数据已清理', !existsSync(desktop))

finish()
