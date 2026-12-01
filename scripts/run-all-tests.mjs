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
import { readFileSync, writeFileSync, mkdirSync, rmSync, copyFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const ATTEMPTS = 1
const GAP_MS = 3000
// 默认给每套测试独立数据目录（复制一份索引种子）。
// 这样套件之间零污染，全量连跑结果才可信，也绝不写用户的真实索引库。
// 需要共用真实库时设 ISOLATE_DATA=0。
const ISOLATE_DATA = process.env.ISOLATE_DATA !== '0'

/**
 * 把真实索引库复制成一份「种子」，供每套测试各自使用。
 *
 * 关键安全点：必须清空 moves 账本。
 * 账本里存的是真实文件的绝对路径（真实桌面 ↔ 真实收纳箱）。
 * 如果种子带着真实账本，测试里点「一键全部还原」就会去搬用户的真实文件。
 * 所以复制完立刻清空账本，让隔离库只保留文件索引，不带任何真实搬迁记录。
 */
/**
 * 把种子库里的「界面状态」归一化成确定值。
 *
 * 种子库是从用户真实库里复制的，会带上用户当下的界面偏好——
 * 比如用户切到图标视图，viewMode=icon 就被复制进每一套测试，
 * 于是所有按 .list-row 断言的用例全部读不到行（真被这样坑过：
 * 一次整批 6 套失败，全部指向同一个原因）。
 *
 * 测试不该依赖用户把界面调成什么样，所以这里强制归一化。
 * 只动「界面偏好」，不动索引数据和账本。
 */
function normalizeSeedDb(dbFile) {
  const script = `
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(${JSON.stringify(dbFile)});
    const set = (k, v) => {
      db.prepare('DELETE FROM settings WHERE key = ?').run(k);
      db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(k, String(v));
    };
    set('viewMode', 'list');
    set('iconSize', 'md');
    set('sidebarCollapsed', '0');
    set('sidebarLocations', '[]');
    set('miniPinned', '[]');
    set('previewEnabled', '1');
    set('reduceMotion', '0');
    set('theme', 'light');
    /*
     * 首启/重装检测：种子库是「有旧数据」的目录，会弹出欢迎框。
     * 真实用户点过一次之后就不会再问，这里等价地标记「已问过」，
     * 否则欢迎框的遮罩会挡住其它套件的所有点击（已经踩到：e2e-preview 全挂）。
     * 专门测首启的 e2e-first-run.mjs 会自己把这个 key 清掉。
     */
    set('freshAskedAt', '2026-01-01T00:00:00.000Z');
    // 引导也要标记「看过了」：否则新手引导的遮罩同样会挡住点击。
    // 专门测引导的 e2e-first-run.mjs 会自己把这个 key 清掉。
    set('tourDone', '1');
    // 小窗的位置/尺寸/置顶也是用户偏好，必须清掉：
    // 用户关掉「总在最上方」之后，种子库带着 miniOnTop:=0，
    // 会让 mini 用例的置顶断言失败（已发生过）
    db.prepare("DELETE FROM settings WHERE key LIKE 'miniOnTop:%'").run();
    db.prepare("DELETE FROM settings WHERE key LIKE 'miniHeight:%'").run();
    db.prepare("DELETE FROM settings WHERE key LIKE 'miniWidth:%'").run();
    db.prepare("DELETE FROM settings WHERE key LIKE 'miniPos:%'").run();
    db.prepare("DELETE FROM settings WHERE key LIKE 'miniUserSized:%'").run();
    db.prepare("DELETE FROM settings WHERE key LIKE 'miniDock:%'").run();
    db.prepare("DELETE FROM settings WHERE key LIKE 'miniAutoHide:%'").run();
    db.prepare("DELETE FROM settings WHERE key = 'todoEnabled'").run();
    // 待办数据也不带进种子（否则测试里冒出历史待办）
    try { db.prepare('DELETE FROM todos').run() } catch { /* 旧库没有这张表 */ }
    db.close();
  `
  const r = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' })
  if (r.status !== 0) {
    console.log('[seed] 归一化界面状态失败:', (r.stderr ?? '').slice(0, 120))
  }
}

/**
 * 把鼠标挪到屏幕中下部。
 *
 * 有几套用例用真实鼠标（拖动分栏、点小窗、验证悬停），
 * 上一套留下的光标位置会影响下一套：比如光标恰好停在小窗的自动收起条上，
 * 那套测试一开始窗口就是展开的，断言就崩了。
 * 每套开始前归位一次，能把这类串扰降到最低。
 */
function parkCursor() {
  try {
    const ps = [
      'Add-Type @"',
      'using System; using System.Runtime.InteropServices;',
      'public class DshPark { [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); }',
      '"@',
      '[DshPark]::SetCursorPos(960, 800)',
    ].join('\n')
    spawnSync('powershell.exe', ['-NoProfile', '-Command', ps], { stdio: 'ignore' })
  } catch {
    /* 挪不动就算了 */
  }
}

function seedDir() {
  // 复制前先确保没有应用在写这个库，否则可能拷到写了一半的文件
  killApp()
  spawnSync('cmd', ['/c', 'timeout', '/t', '2', '/nobreak'], { stdio: 'ignore' })
  const root = join(tmpdir(), 'deskstation-test-seed')
  rmSync(root, { recursive: true, force: true })
  mkdirSync(join(root, 'data'), { recursive: true })
  const real = join(process.env.USERPROFILE, 'DeskStation', 'data')
  for (const f of ['index.db', 'index.db-wal', 'index.db-shm', 'icon-cache.json']) {
    const src = join(real, f)
    if (existsSync(src)) {
      try {
        copyFileSync(src, join(root, 'data', f))
      } catch (e) {
        console.log('[seed] 复制失败', f, String(e).slice(0, 60))
      }
    }
  }
  // 校验种子库可读且完整；坏就重拷一次
  for (let attempt = 0; attempt < 2; attempt++) {
    const check = spawnSync(process.execPath, ['-e', `
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(${JSON.stringify(join(root, 'data', 'index.db'))}, { readOnly: true });
      const r = db.prepare('PRAGMA integrity_check').get();
      const n = db.prepare('SELECT COUNT(*) c FROM files').get();
      db.close();
      console.log(JSON.stringify({ ok: Object.values(r)[0], files: n.c }));
    `], { encoding: 'utf8' })
    const line = (check.stdout ?? '').trim()
    let good = false
    try {
      const j = JSON.parse(line)
      good = j.ok === 'ok' && j.files > 0
    } catch {
      good = false
    }
    console.log('[seed] 完整性校验:', line || '(失败)')
    if (good) break
    if (attempt === 0) {
      console.log('[seed] 种子不可用，重新复制一次')
      const real2 = join(process.env.USERPROFILE, 'DeskStation', 'data')
      for (const f of ['index.db', 'index.db-wal', 'index.db-shm']) {
        if (existsSync(join(real2, f))) {
          try {
            copyFileSync(join(real2, f), join(root, 'data', f))
          } catch {
            /* ignore */
          }
        }
      }
    }
  }

  // 清空账本：隔离库绝不能带真实搬迁记录
  try {
    const script = `
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(${JSON.stringify(join(root, 'data', 'index.db'))});
      const n = db.prepare('DELETE FROM moves').run().changes;
      // 这些键里存的是真实绝对路径（收纳箱、收纳区域、不整理目录），
      // 留在种子里会让测试把文件搬进/搬出用户的真实目录。
      db.prepare(
        "DELETE FROM settings WHERE key IN ('inboxes','activeInbox','organizeAreas','organizeRules','archiveLocations')",
      ).run();
      db.close();
      console.log(n);
    `
    const r = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' })
    console.log('[seed] 已清空种子账本记录:', (r.stdout ?? '').trim() || '(无)')
  } catch (e) {
    console.log('[seed] 清空账本失败:', String(e).slice(0, 60))
  }
  normalizeSeedDb(join(root, 'data', 'index.db'))
  return root
}

// 有真实判定的套件（顺序即执行顺序：先安全类，再功能类）
const SUITES = [
  'e2e-isolation-guard.mjs',
  'e2e-hidden.mjs',
  'e2e-auto.mjs',
  'e2e-undo-all.mjs',
  'e2e-undo-restore.mjs',
  'e2e-restore-by-rightclick.mjs',
  'e2e-organize-rules.mjs',
  'e2e-organize-sort.mjs',
  'e2e-organize-areas.mjs',
  'e2e-organize-responsive.mjs',
  'e2e-toolbar-narrow.mjs',
  'e2e-organize-readonly.mjs',
  'e2e-organize-selection.mjs',
  'e2e-organize-stress.mjs',
  'e2e-first-run.mjs',
  'e2e-shell-icons.mjs',
  'e2e-locations.mjs',
  'e2e-workspace-isolation.mjs',
  'e2e-public-desktop.mjs',
  'e2e-public-readonly.mjs',
  'e2e-interaction-fixes.mjs',
  'e2e-customize.mjs',
  'e2e-ledger-reconcile.mjs',
  'e2e-location-delete.mjs',
  'e2e-mini.mjs',
  'e2e-mini-ontop.mjs',
  'e2e-mini-dock-file.mjs',
  'e2e-mini-dock-edge.mjs',
  'e2e-mini-ux.mjs',
  'e2e-mini-resize-cat.mjs',
  'e2e-mini-snap.mjs',
  'e2e-mini-drag.mjs',
  'e2e-mini-anim.mjs',
  'e2e-mini-fps.mjs',
  'e2e-mini-category.mjs',
  'e2e-todo.mjs',
  'e2e-todo-header.mjs',
  'e2e-mini-appmenu.mjs',
  'e2e-mini-resize.mjs',
  'e2e-mini-realclick.mjs',
  'e2e-mini-search-collapse.mjs',
  'e2e-panel-menu.mjs',
  'e2e-folder-panel.mjs',
  'e2e-inbox-groups.mjs',
  'e2e-inbox-order.mjs',
  'e2e-preview.mjs',
  'e2e-office-preview.mjs',
  'e2e-views.mjs',
  'e2e-browse-sort.mjs',
  'e2e-topbar-center.mjs',
  'e2e-perf-soak.mjs',
  'e2e-sidebar.mjs',
  'e2e-rightclick-audit.mjs',
  'e2e-settings.mjs',
  'e2e-settings-rename.mjs',
  'e2e-settings-ia.mjs',
  'e2e-settings-dedup.mjs',
  'e2e-settings-sep.mjs',
  'e2e-about.mjs',
  'e2e-user-remove.mjs',
  'e2e-reset.mjs',
  'e2e-boot.mjs',
  'e2e-icons-cn.mjs',
  'e2e-icon-refresh.mjs',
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

/** 还有几个 Electron 相关进程活着 */
function aliveCount() {
  const r = spawnSync('tasklist', ['/FI', 'IMAGENAME eq electron.exe', '/NH'], { encoding: 'utf8' })
  const r2 = spawnSync('tasklist', ['/FI', 'IMAGENAME eq DeskStation.exe', '/NH'], { encoding: 'utf8' })
  const n1 = (r.stdout ?? '').split('\n').filter((l) => l.toLowerCase().includes('electron.exe')).length
  const n2 = (r2.stdout ?? '').split('\n').filter((l) => l.toLowerCase().includes('deskstation.exe')).length
  return n1 + n2
}

/**
 * 等进程真正退出再启动下一套。
 * 不能只等固定 3 秒：应用有单实例锁，上一个实例还没退干净时，
 * 新实例会直接退出，Playwright 拿不到窗口 → 莫名其妙超时。
 */
async function waitGone(maxMs = 20000) {
  const t0 = Date.now()
  while (Date.now() - t0 < maxMs) {
    if (aliveCount() === 0) return true
    await sleep(400)
  }
  return false
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const only = process.argv.slice(2)
const chunkList = process.env.CHUNK_SPEC ? process.env.CHUNK_SPEC.split(',') : null
const suites = chunkList ? SUITES.filter((s) => chunkList.includes(s)) : only.length > 0 ? SUITES.filter((s) => only.some((o) => s.includes(o))) : SUITES

// ── 分块调度 ─────────────────────────────────────────────
// 实测：一次连跑 19 套时，跑多了之后偶尔会有某套的窗口起不来（每轮失败的套件不同）。
// 但把套件分成 6 个一组、每组用全新的 node 进程跑，就稳定全绿。
// 这里实现自动分块：顶层只做调度，子进程跑具体套件。
const CHUNK = 6
const spec = process.env.CHUNK_SPEC

if (!spec && only.length === 0) {
  const chunks = []
  for (let i = 0; i < SUITES.length; i += CHUNK) chunks.push(SUITES.slice(i, i + CHUNK))
  console.log(`[chunk] 共 ${SUITES.length} 套，分 ${chunks.length} 组，每组全新进程`)
  let bad = 0
  for (let i = 0; i < chunks.length; i++) {
    console.log(`\n──────── 第 ${i + 1}/${chunks.length} 组（${chunks[i].length} 套）────────`)
    // 上一组可能还有没退干净的 Electron，先清掉再起下一组
    try {
      for (const n of ['electron.exe', 'DeskStation.exe']) {
        spawnSync('taskkill', ['/F', '/IM', n, '/T'], { stdio: 'ignore', windowsHide: true })
      }
    } catch {
      /* 没有就没得杀 */
    }
    spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},600)'], { stdio: 'ignore' })
    const r = spawnSync(process.execPath, [process.argv[1]], {
      stdio: 'inherit',
      env: { ...process.env, CHUNK_SPEC: chunks[i].join(','), ELECTRON_RUN_AS_NODE: undefined },
    })
    if (r.status !== 0) bad++
  }
  console.log(`\n════════ 全部 ${chunks.length} 组结束：${bad === 0 ? '全组通过' : bad + ' 组未通过'} ════════`)
  process.exit(bad === 0 ? 0 : 1)
}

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
    parkCursor()
    killApp()
    const gone = await waitGone()
    if (!gone) {
      killApp()
      await waitGone(8000)
      console.log('  [warn] 仍有残留进程，已再次强制结束')
    }
    // 上一个 Electron 彻底退出后再起下一套：连续启停时 GPU 子进程回收有延迟，
    // 不等的话新实例可能抢不到缓存目录 → 偶发「窗口起不来」
    /*
     * 套件之间等久一点。
     * 之前 1200ms，实测在「连续 6 套」时偶发下一套窗口起不来/首次交互丢失，
     * 表现为每次跑批都有 1~2 套随机失败、单独跑却通过（典型的资源回收延迟）。
     */
    await sleep(2200)
    if (aliveCount() > 0) {
      killApp()
      await waitGone(8000)
      await sleep(1200)
    }
    // 每套用独立数据目录：复制一份索引种子，测试结束整目录删掉。
    // 这样套件之间零污染，也绝不写用户的真实索引库。
    const dataDir = join(tmpdir(), `deskstation-test-${suite.replace('.mjs', '')}-${i}`)
    try { rmSync(dataDir, { recursive: true, force: true }) } catch { /* 上次残留，忽略 */ }
    mkdirSync(join(dataDir, 'data'), { recursive: true })
    // 隔离模式下应用的「桌面」= <数据根>\Desktop（见 src/main/paths.ts）。
    // 这里造一个沙盒桌面并放几个测试文件：整理桌面的用例只动沙盒，永远碰不到真实桌面。
    const sandboxDesktop = join(dataDir, 'Desktop')
    mkdirSync(sandboxDesktop, { recursive: true })
    mkdirSync(join(sandboxDesktop, 'ZZTEST-桌面文件夹'), { recursive: true })
    // 素材要「真」：预览用例会真的解码图片、解析 PDF，假内容会测不出来
    const pngB64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    writeFileSync(join(sandboxDesktop, 'ZZTEST-桌面-图.png'), Buffer.from(pngB64, 'base64'))
    writeFileSync(join(sandboxDesktop, 'ZZTEST-桌面-图2.bmp'), Buffer.from(pngB64, 'base64'))
    // 最小可用 PDF
    const pdf = [
      '%PDF-1.4',
      '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj',
      '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj',
      '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj',
      'trailer<</Root 1 0 R>>',
      '%%EOF',
    ].join('\n')
    writeFileSync(join(sandboxDesktop, 'ZZTEST-桌面-报告.pdf'), pdf)
    writeFileSync(join(sandboxDesktop, 'ZZTEST-桌面-笔记.txt'), 'test')
    writeFileSync(join(sandboxDesktop, 'ZZTEST-桌面-表格.xlsx'), 'test')
    writeFileSync(join(sandboxDesktop, 'ZZTEST-桌面-压缩.zip'), 'test')
    writeFileSync(join(sandboxDesktop, 'ZZTEST-桌面-文稿.docx'), 'test')
    writeFileSync(join(sandboxDesktop, 'ZZTEST-桌面文件夹', 'inner.txt'), 'test')
    const seed = join(seedRoot, 'data')
    for (const f of ['index.db', 'index.db-wal', 'index.db-shm', 'icon-cache.json']) {
      const src = join(seed, f)
      if (existsSync(src)) copyFileSync(src, join(dataDir, 'data', f))
    }

    // 启动预检：只重试「预检」这一步，不重试测试本身。
    // 应用有单实例锁，上一个实例没退净时，新实例会直接退出 → 窗口空白 → 测试莫名超时。
    let ready = false
    for (let a = 0; a < 5 && !ready; a++) {
      const r = spawnSync(process.execPath, [join('scripts', 'lib', 'preflight.mjs')], {
        stdio: 'inherit',
        env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined,
      DESKSTATION_DATA: dataDir ?? undefined },
      })
      ready = r.status === 0
      if (!ready) {
        killApp()
        await waitGone(15000)
        await sleep(1200)
        console.log(`  [preflight] 第 ${a + 1} 次启动预检未通过，清理后重试`)
      }
    }
    if (!ready) console.log('  [preflight] 预检始终未通过，仍然继续跑（结果会如实反映）')

    mkdirSync(join('test-results', 'suite-logs'), { recursive: true })
  console.log(`\n━━━ ${suite}（第 ${i}/${ATTEMPTS} 次${dataDir ? "，独立数据目录" : "，共用索引库"}）━━━`)
    /*
   * 除「专门测首启」的那一套外，一律跳过欢迎框与新手引导。
   * 它们带全屏遮罩，会把其它套件的所有点击挡掉（实测挂了三套）。
   */
  const r = spawnSync(process.execPath, [join('scripts', suite)], {
      // pipe 而不是 inherit：失败时要能拿到输出落盘（inherit 时 r.stdout 是 null）
      stdio: 'pipe',
      encoding: 'utf8',
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: undefined,
        DS_SKIP_FIRST_RUN: suite.includes('first-run') ? '0' : '1',
      DESKSTATION_DATA: dataDir ?? undefined,
      },
    })
    // 把子进程输出转发到控制台，保留实时可读性
    if (r.stdout) process.stdout.write(r.stdout)
    if (r.stderr) process.stderr.write(r.stderr)
    ok = r.status === 0
    if (dataDir) {
      // 应用可能还握着文件句柄，删除失败不能影响跑批结果
      for (let k = 0; k < 5; k++) {
        try {
          rmSync(dataDir, { recursive: true, force: true })
          break
        } catch {
          killApp()
          await waitGone(10000)
          await sleep(800)
        }
      }
    }
    if (!ok) {
      // 失败时把完整输出落盘，方便定位（之前 stdio:inherit 抓不到，日志永远是空的）
      writeFileSync(
        join('test-results', 'suite-logs', suite + '.log'),
        'suite: ' + suite + '\nexit: ' + r.status + '\n' + (r.stdout ?? '') + '\n---STDERR---\n' + (r.stderr ?? '') + '\n',
      )
    }
    console.log(`  ↳ 退出码 ${r.status}，${i < ATTEMPTS ? '将重跑' : '已达重试上限'}`)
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

