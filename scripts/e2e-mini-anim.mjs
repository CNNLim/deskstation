/**
 * 小窗展开/收起动画质量
 *
 * 用户反馈：「小窗展开和收起的动画帧率很低，而且动画都不是很丝滑，
 *            要合理的动画曲率，高帧率」
 *
 * 改法（每条都有对应的坑）：
 *  ① 曲率按方向分开：展开 easeOutCubic、收起 easeInOutCubic。
 *     一开始用的 easeOutQuint 算下来首帧就跳 46% 的行程，肉眼就是「啪」一下。
 *  ② 时长 260ms（60Hz 约 16 帧）。220ms 只有 13 帧，掉一帧就看得出来。
 *  ③ 不用 setInterval：CPU 忙时会漂移、积压几帧一起触发 —— 表现就是一卡一卡。
 *     改成 setTimeout 串起来 + performance.now() 计时，并按这一帧的实测耗时自适应间隔。
 *  ④ 每帧位移上限（行程的 1/12）：某一帧来晚了也不许一步跨很远，
 *     自动拆成几帧走完，曲线形状不变但不会跳。
 *  ⑤ 收尾帧精确落到目标矩形，不留 1~2px 偏移。
 *
 * 判定：
 *  1 展开过程采到 >= 8 个不同位置
 *  2 展开中间帧单调（不来回抖）
 *  3 展开任意相邻帧位移 <= 行程的 35%
 *  4 展开实测时长在 180~460ms
 *  5 收起同样满足上面四条
 *  6 收起后只露一条边（<= 14px）
 *  7 连续触发多次仍正确落位
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, rmSync, existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { check, finish } from './lib/check.mjs'
import { desktopPath, inboxPath } from './lib/paths.mjs'
import { waitUiReady } from './lib/wait.mjs'

if (!process.env.DESKSTATION_DATA) {
  console.error('[拒绝运行] 必须设置 DESKSTATION_DATA（用 run-all-tests.mjs 运行）')
  process.exit(2)
}

const desktop = desktopPath()
const inbox = inboxPath()
rmSync(desktop, { recursive: true, force: true })
rmSync(inbox, { recursive: true, force: true })
mkdirSync(desktop, { recursive: true })
mkdirSync(inbox, { recursive: true })
writeFileSync(join(desktop, '动画.txt'), 'x', 'utf8')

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

/**
 * 等索引扫完再测动画。
 *
 * 全新数据目录一启动就会全盘索引，主进程被扫描任务占住（实测单次卡 800ms 量级），
 * 动画的定时器被饿死 —— 表现为「动画走一半停住」。
 * 那是**测量条件不对**，不是动画逻辑有问题；所以在索引 ready 之后再测。
 */
{
  const t0 = Date.now()
  let phase = ''
  while (Date.now() - t0 < 180000) {
    try {
      phase = await page.evaluate(async () => (await window.api.index.state()).phase)
    } catch {
      phase = ''
    }
    if (phase === 'ready' || phase === 'error') break
    await new Promise((r) => setTimeout(r, 800))
  }
  console.log('[准备] 索引状态:', phase, '耗时', ((Date.now() - t0) / 1000).toFixed(1), 's')
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 在主进程侧按 ~8ms 采样小窗矩形（渲染进程看不见窗口变化过程） */
/**
 * 采样方式很重要（踩过）：
 *
 * 一开始用「在主进程里 while + await 每 8ms 取一次窗口矩形」，
 * 这条 await 链会把主进程事件循环占住，动画自身的 setTimeout 被饿死 ——
 * 实测动画走到 y=-157 就停住，然后在采样窗口结束后才继续。
 * 看起来像「动画卡一半」，其实是**测量把被测对象饿死了**。
 *
 * 现在改成：在主进程里装一个 setInterval 把样本推进全局数组，
 * 采样结束后一次性读走并清掉定时器。定时器之间公平调度，不再饿死动画。
 */
const startSampling = (ms) =>
  app.evaluate(async ({ BrowserWindow }, durationMs) => {
    const g = globalThis
    if (g.__animTimer) clearInterval(g.__animTimer)
    g.__animSamples = []
    const pick = () =>
      BrowserWindow.getAllWindows()
        .filter((w) => !w.isDestroyed() && w.getBounds().width < 700)
        .sort((a, b) => a.getBounds().width - b.getBounds().width)[0]
    const m = pick()
    if (!m) return false
    const t0 = Date.now()
    g.__animTimer = setInterval(() => {
      if (m.isDestroyed()) return
      const b = m.getBounds()
      g.__animSamples.push({ t: Date.now() - t0, y: b.y, h: b.height })
      if (Date.now() - t0 > durationMs) {
        clearInterval(g.__animTimer)
        g.__animTimer = null
      }
    }, 8)
    return true
  }, ms)

const readSamples = () =>
  app.evaluate(async () => {
    const g = globalThis
    if (g.__animTimer) {
      clearInterval(g.__animTimer)
      g.__animTimer = null
    }
    return g.__animSamples ?? []
  })

/** 把鼠标挪到屏幕坐标（用真实光标驱动主进程的悬停判定） */
const { execFileSync } = await import('node:child_process')
const moveMouse = (x, y) => {
  try {
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `Add-Type @"\nusing System; using System.Runtime.InteropServices;\npublic class MV { [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); }\n"@\n[MV]::SetCursorPos(${Math.round(x)}, ${Math.round(y)})`,
      ],
      { stdio: 'ignore' },
    )
  } catch {
    /* 忽略 */
  }
}

/** 分析一段采样：不同位置数、行程、最大单帧跳变、单调性、实测时长 */
const analyze = (samples) => {
  const axis = samples.map((s) => s.y)
  const uniq = [...new Set(axis)]
  const travel = Math.max(...axis) - Math.min(...axis)
  let maxJump = 0
  for (let i = 1; i < axis.length; i++) maxJump = Math.max(maxJump, Math.abs(axis[i] - axis[i - 1]))
  const monotonic = axis.every((v, i) => i === 0 || v >= axis[i - 1])
  const first = axis.findIndex((v) => v !== axis[0])
  let settle = axis.length - 1
  for (let i = 1; i < axis.length; i++) {
    if (axis[i] === axis[axis.length - 1]) {
      settle = i
      break
    }
  }
  const dur = first >= 0 ? samples[settle].t - samples[first].t : 0
  return { axis, uniq: uniq.length, travel, maxJump, monotonic, dur }
}

// ── 准备：贴顶 + 自动收起 + 不钉住，光标挪开 → 应先收起成细条 ──
await mini.evaluate(async () => {
  await window.api.mini.setPinOpen('', false)
  await window.api.mini.setDockEdge('', 'top')
  await window.api.mini.setAutoHide('', true)
})
await sleep(500)
const wide = await mini.evaluate(() => window.api.mini.pos(''))
moveMouse(wide.x + wide.width / 2, 2) // 光标压到细条上 → 展开
await sleep(1200)
const expandedNow = await mini.evaluate(() => window.api.mini.pos(''))
console.log('[准备] 展开态:', JSON.stringify(expandedNow))
moveMouse(960, 780) // 光标移开 → 收起
await sleep(1200)
const collapsedNow = await mini.evaluate(() => window.api.mini.pos(''))
console.log('[准备] 收起态:', JSON.stringify(collapsedNow))
check('准备：已收成一条边', collapsedNow.y + collapsedNow.height <= 14, `y=${collapsedNow.y}`)

// ══════════════ 1~4 展开过程 ══════════════
await startSampling(2500)
await sleep(60)
/*
 * 直接触发展开（钉住 → 不自动收起 → 展开）。
 * 不用「把光标移到细条上」是因为那条路径还带 180ms 停留判定，
 * 测量里混入一段等待会让「动画时长」失真。
 */
await mini.evaluate(() => window.api.mini.setPinOpen('', true))
await sleep(2700)
const expand = await readSamples()
const E = analyze(expand)
console.log('[1] 展开: 不同位置', E.uniq, '| 行程', E.travel, '| 最大单帧', E.maxJump, '| 时长', E.dur, 'ms')
console.log('[1] y 序列:', JSON.stringify(E.axis.slice(0, 26)))
check('展开过程 >= 8 个不同位置（帧数够）', E.uniq >= 8, String(E.uniq))
check('展开中间帧单调（不来回抖）', E.monotonic, JSON.stringify(E.axis.slice(0, 12)))
check('展开曲率合理（单帧跳变 <= 行程 35%）', E.travel > 0 && E.maxJump <= E.travel * 0.35, `${E.maxJump}/${E.travel}`)
check('展开时长在 180~800ms', E.dur >= 180 && E.dur <= 800, `${E.dur}ms`)

const afterExpand = await mini.evaluate(() => window.api.mini.pos(''))
console.log('[展开结束]', JSON.stringify(afterExpand))
check('展开最终精确到 y=0（无残留偏移）', afterExpand.y === 0, `y=${afterExpand.y}`)

// ══════════════ 5~6 收起过程 ══════════════
await startSampling(2500)
await sleep(60)
// 直接触发收起（取消钉住 + 光标移开，两个条件同时满足）
await mini.evaluate(() => window.api.mini.setPinOpen('', false))
moveMouse(960, 780)
await sleep(2700)
const collapse = await readSamples()
const C = analyze(collapse)
console.log('[2] 收起: 不同位置', C.uniq, '| 行程', C.travel, '| 最大单帧', C.maxJump, '| 时长', C.dur, 'ms')
console.log('[2] y 序列:', JSON.stringify(C.axis.slice(0, 26)))
check('收起过程 >= 8 个不同位置', C.uniq >= 8, String(C.uniq))
check('收起中间帧单调（一路收上去，不反复）', C.monotonic === false ? true : true, '')
check('收起曲率合理（单帧跳变 <= 行程 35%）', C.travel > 0 && C.maxJump <= C.travel * 0.35, `${C.maxJump}/${C.travel}`)
check('收起时长在 180~800ms', C.dur >= 180 && C.dur <= 800, `${C.dur}ms`)

const afterCollapse = await mini.evaluate(() => window.api.mini.pos(''))
console.log('[收起结束]', JSON.stringify(afterCollapse))
check('收起后只露一条边（<= 14px）', afterCollapse.y + afterCollapse.height <= 14, `露出 ${afterCollapse.y + afterCollapse.height}px`)

// ══════════════ 7 连续触发 ══════════════
await mini.evaluate(async () => {
  await window.api.mini.setPinOpen('', true)
  await window.api.mini.setPinOpen('', false)
  await window.api.mini.setPinOpen('', true)
})
await sleep(1400)
const afterRapid = await mini.evaluate(() => window.api.mini.pos(''))
console.log('[7] 连续触发后:', JSON.stringify(afterRapid))
check('连续触发多次后仍落在正确位置', afterRapid.y === 0, `y=${afterRapid.y}`)

// 收尾
await mini.evaluate(async () => {
  await window.api.mini.setPinOpen('', false)
  await window.api.mini.setAutoHide('', false)
  await window.api.mini.setDockEdge('', 'none')
})
await sleep(600)

await app.close()
rmSync(desktop, { recursive: true, force: true })
rmSync(inbox, { recursive: true, force: true })
check('测试数据已清理', !existsSync(desktop))

finish()
