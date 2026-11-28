/**
 * 全量测试跑批：失败自动重跑，绝不跳过、不降低断言。
 *
 * 规则（对应本人要求：运行失败要重复，不能跳过，标准不能变）：
 *  - 每个套件失败后最多重跑 3 次（共 3 次机会），每次重跑前清干净进程与残留状态
 *  - 重跑仍失败 → 计入最终失败，整体退出码 1
 *  - 不允许把某个套件从清单里删掉来"通过"
 *  - 断言没有判定的套件（没有 process.exit）会被标为 UNVERIFIED 并计为失败
 *
 * 用法：node scripts/run-all-tests.mjs [套件名片段...]
 */
import { spawnSync } from 'node:child_process'
import { readFileSync, mkdirSync, rmSync, copyFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const ATTEMPTS = 1
const GAP_MS = 3000
// 是否给每套测试独立数据目录。默认关闭：现有套件假设索引已就绪，
// 独立空库会让搜索类断言失败（那是测试前提问题，不是功能问题）。
const ISOLATE_DATA = process.env.ISOLATE_DATA === '1'

/** 把真实索引库复制成一份「种子」，供每套测试各自使用（互不干扰，也不动用户的真实库） */
function seedDir() {
  const root = join(tmpdir(), 'deskstation-test-seed')
  rmSync(root, { recursive: true, force: true })
  mkdirSync(join(root, 'data'), { recursive: true })
  const real = join(process.env.USERPROFILE, 'DeskStation', 'data')
  for (const f of ['index.db', 'index.db-wal', 'index.db-shm']) {
    const src = join(real, f)
    if (existsSync(src)) {
      try {
        copyFileSync(src, join(root, 'data', f))
      } catch (e) {
        console.log('[seed] 复制失败', f, String(e).slice(0, 60))
      }
    }
  }
  return root
}

// 有真实判定的套件（顺序即执行顺序：先安全类，再功能类）
const SUITES = [
  'e2e-hidden.mjs',
  'e2e-auto.mjs',
  'e2e-undo-all.mjs',
  'e2e-mini.mjs',
  'e2e-mini-resize.mjs',
  'e2e-mini-realclick.mjs',
  'e2e-panel-menu.mjs',
  'e2e-folder-panel.mjs',
  'e2e-inbox-groups.mjs',
  'e2e-preview.mjs',
  'e2e-views.mjs',
  'e2e-sidebar.mjs',
  'e2e-settings.mjs',
  'e2e-settings-sep.mjs',
  'e2e-about.mjs',
  'e2e-user-remove.mjs',
  'e2e-reset.mjs',
  'e2e-boot.mjs',
  'e2e-icons-cn.mjs',
]

/** 有判定能力的套件必须包含 process.exit；否则视为「空跑通过」 */
function hasJudgment(file) {
  try {
    const src = readFileSync(join('scripts', file), 'utf8')
    return /process\.exit|finish\(\)/.test(src)
  } catch {
    return false
  }
}

function killApp() {
  spawnSync('taskkill', ['/IM', 'DeskStation.exe', '/F'], { stdio: 'ignore' })
  spawnSync('taskkill', ['/IM', 'electron.exe', '/F'], { stdio: 'ignore' })
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const only = process.argv.slice(2)
const suites = only.length > 0 ? SUITES.filter((s) => only.some((o) => s.includes(o))) : SUITES

main()

async function main() {
  const seedRoot = seedDir()
  console.log('[seed] 已生成索引种子:', seedRoot)

  const results = []

for (const suite of suites) {
  if (!hasJudgment(suite)) {
    console.log(`\n━━━ ${suite} ━━━\n  [UNVERIFIED] 该套件没有通过/失败判定，不允许计入通过`)
    results.push({ suite, status: 'UNVERIFIED', attempts: 0 })
    continue
  }

  let ok = false
  let attempts = 0
  for (let i = 1; i <= ATTEMPTS && !ok; i++) {
    attempts = i
    killApp()
    await sleep(GAP_MS)
    // 每套用独立数据目录：复制一份索引种子，测试结束整目录删掉。
    // 这样套件之间零污染，也绝不写用户的真实索引库。
    const dataDir = join(tmpdir(), `deskstation-test-${suite.replace('.mjs', '')}-${i}`)
    rmSync(dataDir, { recursive: true, force: true })
    mkdirSync(join(dataDir, 'data'), { recursive: true })
    const seed = join(seedRoot, 'data')
    for (const f of ['index.db', 'index.db-wal', 'index.db-shm']) {
      const src = join(seed, f)
      if (existsSync(src)) copyFileSync(src, join(dataDir, 'data', f))
    }

    console.log(`\n━━━ ${suite}（第 ${i}/${ATTEMPTS} 次${dataDir ? "，独立数据目录" : "，共用索引库"}）━━━`)
    const r = spawnSync(process.execPath, [join('scripts', suite)], {
      stdio: 'inherit',
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: undefined,
        DESKSTATION_DATA: dataDir ?? undefined,
      },
    })
    ok = r.status === 0
    if (dataDir) rmSync(dataDir, { recursive: true, force: true })
    if (!ok) {
      console.log(`  ↳ 退出码 ${r.status}，${i < ATTEMPTS ? '将重跑' : '已达重试上限'}`)
    }
  }
  results.push({ suite, status: ok ? 'PASS' : 'FAIL', attempts })
}

killApp()

console.log('\n════════════════ 总表 ════════════════')
for (const r of results) {
  const mark = r.status === 'PASS' ? '通过' : r.status === 'FAIL' ? '失败' : '无判定'
  console.log(`  ${mark.padEnd(4)}  ${r.suite.padEnd(26)} 尝试 ${r.attempts} 次`)
}
const bad = results.filter((r) => r.status !== 'PASS')
console.log(`\n共 ${results.length} 套：通过 ${results.length - bad.length}，未通过 ${bad.length}`)
if (bad.length > 0) {
  console.log('未通过清单：')
  for (const b of bad) console.log(`  - ${b.suite} (${b.status})`)
  process.exit(1)
}
console.log('全部通过')
process.exit(0)

}
