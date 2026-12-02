import { existsSync, renameSync, mkdirSync, readdirSync, statSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { AppPaths } from './paths'
import type { Db } from './db'

/**
 * 「重装之后还是上次的记录」——用户反馈的这个问题，根因很朴素：
 *
 * 卸载只删**程序本体**（%LOCALAPPDATA%\Programs\DeskStation），
 * 用户数据（%USERPROFILE%\DeskStation）按原则**永不删除**。
 * 所以重装之后再启动，程序读到的还是原来那份索引库/账本/设置 ——
 * 界面上就表现为「上次修订的记录都还在」。
 *
 * 这不是 bug，是「数据不丢」的代价。但用户要的是「新装一台电脑就是全新的」，
 * 两个诉求的正确解法不是删数据，而是**让用户自己选**：
 *
 *   ① 继续使用原有数据（默认，安全）
 *   ② 以全新状态开始 —— 把旧数据**改名备份**到 <dataRoot>\backup-时间戳，
 *      绝不删除。想找回来随时能找回。
 *
 * 本模块只做两件事：检测「这台电脑上有没有旧数据」，以及「把旧数据挪去备份」。
 */

/**
 * 启动瞬间的快照。
 *
 * 为什么必须有这个：索引器一启动就开始扫盘，几秒内 files 表就有几万条。
 * 如果拿「files > 0」当「有旧数据」，全新安装也会被误判成重装（实测踩到：
 * 全新目录被判定 hasLegacy=true，引导直接被欢迎框挡掉了）。
 * 所以在 openDb 之前抓一次「数据目录/索引库在启动那一刻是否已存在」，
 * 之后一直用这份快照判断。
 */
type LaunchSnapshot = {
  dbExisted: boolean
  dataDirHadContent: boolean
  inboxHadFiles: boolean
}

let launchSnapshot: LaunchSnapshot | null = null

/** 必须在 openDb 之前调用（index.ts 里紧跟着 applyPendingFresh 之后） */
export function captureLaunchState(paths: AppPaths): void {
  const dbExisted = existsSync(paths.dbPath)
  let dataDirHadContent = false
  try {
    dataDirHadContent = existsSync(paths.dataDir) && readdirSync(paths.dataDir).length > 0
  } catch {
    dataDirHadContent = false
  }
  let inboxHadFiles = false
  try {
    inboxHadFiles = existsSync(paths.inbox) && readdirSync(paths.inbox).length > 0
  } catch {
    inboxHadFiles = false
  }
  launchSnapshot = { dbExisted, dataDirHadContent, inboxHadFiles }
}

/**
 * 「已经在欢迎框里选了全新开始」的标记文件。
 *
 * 放在 dataRoot 而不是 data 子目录：startFresh 只挪 data/inbox/logs 三个子目录，
 * 这个文件留下来，重启后才记得住「别再问一遍、直接播引导」。
 */
export function freshMarkerPath(paths: AppPaths): string {
  return join(paths.dataRoot, 'fresh-started')
}

export type FirstRunStats = {
  /** 账本总条数（含已还原） */
  moves: number
  /** 还挂在收纳箱里的条数 */
  pending: number
  /** 索引过的文件条数 */
  files: number
  /** 收纳箱里的实际文件数 */
  inboxFiles: number
  /** 数据目录大小（字节，粗略） */
  dataBytes: number
  /** 上次活动时间（ISO，取索引库修改时间） */
  lastActive: string
}

export type FirstRunState = {
  /** true = 这台电脑上已经有旧数据（重装/升级），需要让用户选 */
  hasLegacy: boolean
  /** true = 本次运行跳过欢迎框与新手引导（仅测试用） */
  skipOnboarding?: boolean
  /** true = 用户上次已经选过「以全新状态开始」 */
  freshStarted: boolean
  stats: FirstRunStats
  /** 上次全新开始时备份到了哪里（给界面提示用） */
  lastBackup: string
}

function safeCount(fn: () => number): number {
  try {
    return fn()
  } catch {
    return 0
  }
}

function dirBytes(dir: string, depth = 0): number {
  if (depth > 3 || !existsSync(dir)) return 0
  let total = 0
  try {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name)
      try {
        const st = statSync(p)
        total += st.isDirectory() ? dirBytes(p, depth + 1) : st.size
      } catch {
        /* 单个文件读不到就跳过 */
      }
    }
  } catch {
    /* 目录读不到就当 0 */
  }
  return total
}

/** 统计现有数据规模（只读，不改任何东西） */
export function collectStats(db: Db, paths: AppPaths): FirstRunStats {
  const moves = safeCount(() => (db.prepare('SELECT COUNT(*) c FROM moves').get() as { c: number }).c)
  const pending = safeCount(
    () => (db.prepare('SELECT COUNT(*) c FROM moves WHERE undone_at IS NULL').get() as { c: number }).c,
  )
  const files = safeCount(() => (db.prepare('SELECT COUNT(*) c FROM files').get() as { c: number }).c)
  const inboxFiles = safeCount(() => {
    if (!existsSync(paths.inbox)) return 0
    return readdirSync(paths.inbox).length
  })
  let lastActive = ''
  try {
    lastActive = statSync(paths.dbPath).mtime.toISOString()
  } catch {
    /* 没库就是空 */
  }
  return {
    moves,
    pending,
    files,
    inboxFiles,
    dataBytes: dirBytes(paths.dataDir),
    lastActive,
  }
}

/**
 * 判断这台电脑上是否已有旧数据。
 *
 * 判据不能只看「数据库文件存在」—— 第一次启动也会立刻建库。
 * 所以看**内容**：有账本记录、或有索引条目、或收纳箱里有文件，才算旧数据。
 */
export function detectFirstRun(db: Db, paths: AppPaths): FirstRunState {
  const stats = collectStats(db, paths)
  /*
   * 测试用开关：跑批时除「专门测首启」的那一套外，其余套件一律跳过
   * 欢迎框与新手引导。
   *
   * 为什么需要它：欢迎框和引导都带全屏遮罩，会把其它套件的所有点击挡掉
   * （实测 e2e-preview / e2e-mini-resize-cat / e2e-mini-appmenu 全挂在这上面）。
   * 靠「在种子库里写 freshAskedAt」不可靠 —— 有的套件用的是全新的数据目录，
   * 种子根本没被用上。所以改成由环境变量显式控制，确定性最强。
   */
  if (process.env['DS_SKIP_FIRST_RUN'] === '1') {
    return { hasLegacy: false, freshStarted: true, stats, lastBackup: '', skipOnboarding: true }
  }
  /**
   * 「有旧数据」只看**启动那一刻**目录/库是否已存在，不看当前行数 ——
   * 索引器一跑起来行数就有了，拿行数判断会把全新安装误判成重装。
   */
  const snap = launchSnapshot
  /**
   * 用户上一轮已经点了「以全新状态开始」—— 标记文件还在，就别再把欢迎框弹一遍。
   *
   * 为什么必须靠文件而不是设置项：startFresh 会把整个 data 目录（连同设置库里的
   * freshStartedAt）改名备份，重启后新库读不到它；而 dataRoot 里还躺着 backup-*，
   * 于是一台刚被清空的机器又被判成「有旧数据」，欢迎框第二次弹出来，新手引导
   * 永远轮不到。用户实测撞上的就是这个。
   */
  const freshMarked = existsSync(freshMarkerPath(paths))
  const hasLegacy = freshMarked
    ? false
    : snap
      ? snap.dbExisted || snap.inboxHadFiles || snap.dataDirHadContent
      : false
  const freshStarted = getSettingSafe(db, 'freshStartedAt') !== ''
  // 用户已经选过「继续使用原有数据」就不再追问
  const alreadyAsked = getSettingSafe(db, 'freshAskedAt') !== ''
  const lastBackup = getSettingSafe(db, 'lastFreshBackup')
  return { hasLegacy: hasLegacy && !alreadyAsked, freshStarted, stats, lastBackup, skipOnboarding: false }
}

function getSettingSafe(db: Db, key: string): string {
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value?: string } | undefined
    return row?.value ?? ''
  } catch {
    return ''
  }
}

function setSettingSafe(db: Db, key: string, value: string): void {
  try {
    db.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
      key,
      value,
    )
  } catch {
    /* 设置写不进去不影响主流程 */
  }
}

function deleteSettingSafe(db: Db, key: string): void {
  try {
    db.prepare('DELETE FROM settings WHERE key = ?').run(key)
  } catch {
    /* 删不掉就当没有 */
  }
}

/**
 * 安装器每次装完都会写这个标记（见 build/installer.nsh 的 customInstall）。
 *
 * 为什么要它：只靠版本号判断「是不是重装过」有漏洞 —— 同一个版本卸载重装、
 * 或者拿同一个安装包再装一遍，版本号没变，用户就再也看不到那个
 * 「沿用使用习惯 / 全新开始」的选择。而用户的要求是**每次重装都要问**。
 * 所以让安装器直接留个记号，启动时读到就当作一次新装。
 *
 * 放在 dataRoot 根下（不是 data 里）：data 目录会被「全新开始」整体改名带走，
 * 标记跟着走了反而丢掉。
 */
export function reinstallMarkerPath(paths: AppPaths): string {
  return join(paths.dataRoot, 'reinstalled.flag')
}

/** 读一次就删：同一个标记只触发一次重置，不会每次启动都弹框 */
export function consumeReinstallMarker(paths: AppPaths): boolean {
  const p = reinstallMarkerPath(paths)
  try {
    if (!existsSync(p)) return false
    rmSync(p, { force: true })
    return true
  } catch {
    /* 删不掉也当它不存在，免得反复弹框 */
    return false
  }
}

/**
 * 新装要恢复成出厂状态的设置项 —— 只有这些，**绝不碰用户数据**。
 *
 * 为什么要清：重装之后数据目录还在（数据永不删除），如果只靠 settings 里的
 * 旧值，用户看到的就是「上次的深色主题、上次开着的小窗、上次看完的引导」，
 * 体验上根本不像新装。
 */
const NEW_INSTALL_RESET_KEYS = [
  'tourDone',
  'miniPanel',
  'miniPinnedFolders',
  'miniTodo',
  'miniPinnedFiles',
  /*
   * 这两个也必须清 —— 用户的原话是「每次重装之后，要给用户选择是沿用之前的
   * 使用习惯，还是以全新的形式开始」。
   *   · freshAskedAt   记的是「这个版本问过了」，不清就永远不会再问
   *   · freshStartedAt 记的是「用户上次选过全新开始」，不清的话
   *                    App.tsx 里 `hasLegacy && !freshStarted` 会直接把欢迎框短路掉
   * 清掉它们只影响「还要不要再问一次」，不会碰到任何数据。
   */
  'freshAskedAt',
  'freshStartedAt',
]

/**
 * 「装了新版本 = 一台新电脑」的判定与执行。
 *
 * 判据只有一个：settings 里记的 lastRunVersion 与当前版本不同。
 *   · 第一次跑（没有 lastRunVersion）→ 新装
 *   · 升级/重装（版本号变了）→ 也按新装处理（用户明确要求「经过安装包就是全新的电脑」）
 *
 * 只重置外观、引导与「要不要问」的标记：theme 浅色、小窗关、引导重播、欢迎框重问。
 * 桌面文件、收纳账本、索引库一律不动 —— 不删除、不移动。
 *
 * 用户原话（2026-12-02）：「每次在我们的电脑上重装之后，要给用户选择是否用之前的
 * 使用习惯，或者以全新的形式开始」。所以每换一次版本号都要重新问一遍 ——
 * 这正是 `freshAskedAt` / `freshStartedAt` 要一起清掉的原因。
 * 问完不管用户选哪个，都会立刻写回标记，同一版本内不会再打扰。
 *
 * @returns true = 本次按新装处理（调用方据此决定不弹小窗、不还原面板）
 */
export function applyVersionReset(
  db: Db,
  version: string,
  opts: { skipOnboarding?: boolean; force?: boolean; paths?: AppPaths } = {},
): boolean {
  const last = getSettingSafe(db, 'lastRunVersion')
  /*
   * force：安装器刚跑过（同一个版本号重装也算一次安装）。
   * 用户原话：「我们电脑因为之前安装了，所以在测试版本重新安装的时候
   * 也要询问是否保留软件使用数据或者以全新开始」——只比版本号是不够的，
   * 同一个版本反复装卸也必须再问一次。所以安装器会留一个标记文件，
   * 见到标记就走重置流程，不管版本号变没变。
   */
  if (last === version && !opts.force) return false
  setSettingSafe(db, 'lastRunVersion', version)
  // 测试跑批：只记账，不重置 —— 否则会把套件依赖的主题/小窗状态打乱
  if (opts.skipOnboarding) return false
  setSettingSafe(db, 'theme', 'light')
  setSettingSafe(db, 'miniEnabled', '0')
  for (const key of NEW_INSTALL_RESET_KEYS) deleteSettingSafe(db, key)
  /*
   * 上一次装完留下的「全新状态」标记也要删掉：留着的话这次安装就再也不会问
   * 「沿用还是全新」。用户要的是每次重装都问一遍。
   */
  if (opts.paths) {
    try {
      rmSync(freshMarkerPath(opts.paths), { force: true })
    } catch {
      /* 删不掉最多少问一次，不影响数据 */
    }
  }
  return true
}

/**
 * 「以全新状态开始」不能当场执行 —— 因为应用此刻正握着索引库的句柄，
 * 把库文件改名之后，后续写入会写进备份里，数据就错乱了。
 *
 * 所以走「标记 + 下次启动生效」：
 *   ① 用户点确认 → 写一个标记文件 <dataRoot>\fresh-pending
 *   ② 应用重启
 *   ③ 启动时、**开库之前** 调 applyPendingFresh()：
 *      把 data / inbox / logs 改名到 backup-时间戳，再建空目录
 *
 * 好处：整个过程中没有任何句柄指向被移动的文件，最安全。
 * 而且「改名」不是「删除」——旧数据随时能找回，符合硬原则。
 */
export function pendingFreshPath(paths: AppPaths): string {
  return join(paths.dataRoot, 'fresh-pending')
}

/** 用户点了「以全新状态开始」：只写标记，不动数据 */
export function requestFresh(paths: AppPaths): { ok: boolean; error?: string } {
  try {
    mkdirSync(paths.dataRoot, { recursive: true })
    writeFileSync(
      pendingFreshPath(paths),
      JSON.stringify({ at: new Date().toISOString(), note: '下次启动时把旧数据改名备份并重建空目录' }, null, 2),
      'utf8',
    )
    return { ok: true }
  } catch (e) {
    return { ok: false, error: String(e) }
  }
}

/**
 * 启动时执行待办的全新开始（必须在 openDb 之前调用）。
 * 返回备份目录（没执行就是空串）。
 */
export function applyPendingFresh(paths: AppPaths): { applied: boolean; backup: string; error?: string } {
  const marker = pendingFreshPath(paths)
  if (!existsSync(marker)) return { applied: false, backup: '' }
  const r = startFresh(paths)
  if (!r.ok) return { applied: false, backup: '', error: r.error }
  try {
    rmSync(marker, { force: true })
  } catch {
    /* 标记删不掉也不影响：下次启动会再备份一次，但那时数据已经是新的了 */
  }
  /*
   * 再补一个「已经是全新状态」的标记，告诉下一次启动别再弹欢迎框、直接播引导。
   * 必须在这里写而不是在 startFresh 里 —— 那时 data 目录还是旧的，写进去会被一起挪到备份。
   */
  try {
    writeFileSync(freshMarkerPath(paths), new Date().toISOString(), 'utf8')
  } catch {
    /* 写不进去顶多再问一次，不影响数据安全 */
  }
  return { applied: true, backup: r.backup ?? '' }
}

/**
 * 真正做备份改名（只应由 applyPendingFresh 在启动时调用）。
 *
 * 绝不删除任何东西 —— 这是硬原则。
 * 备份目录名：<dataRoot>\backup-20261201-153000
 *
 * 顺序很关键：先备份成功，再建新目录；任何一步失败就整体放弃并报错，
 * 绝不能出现「旧数据删了新的没建好」。
 */
export function startFresh(paths: AppPaths): { ok: boolean; backup?: string; error?: string } {
  const stamp = new Date()
    .toISOString()
    .replace(/[-:T]/g, '')
    .slice(0, 14)
  const backup = join(paths.dataRoot, `backup-${stamp}`)

  try {
    if (existsSync(backup)) {
      return { ok: false, error: '备份目录已存在，请稍后重试' }
    }
    mkdirSync(backup, { recursive: true })

    // 逐个挪：data / inbox / logs
    const items = [
      { from: paths.dataDir, name: 'data' },
      { from: paths.inbox, name: 'inbox' },
      { from: paths.logsDir, name: 'logs' },
    ]
    const moved: { from: string; to: string }[] = []
    for (const it of items) {
      if (!existsSync(it.from)) continue
      const to = join(backup, it.name)
      renameSync(it.from, to)
      moved.push({ from: it.from, to })
    }

    // 重建空目录（程序启动需要它们存在）
    mkdirSync(paths.dataDir, { recursive: true })
    mkdirSync(paths.inbox, { recursive: true })
    mkdirSync(paths.logsDir, { recursive: true })

    return { ok: true, backup }
  } catch (e) {
    return { ok: false, error: String(e) }
  }
}

/** 记录「用户选择了全新开始」（要在新库建好之后写） */
export function markFreshStarted(db: Db, backup: string): void {
  setSettingSafe(db, 'freshStartedAt', new Date().toISOString())
  setSettingSafe(db, 'lastFreshBackup', backup)
}

/** 记录「用户选择继续使用原有数据」（以后不再追问） */
export function markKeptLegacy(db: Db): void {
  setSettingSafe(db, 'freshAskedAt', new Date().toISOString())
  /*
   * 选「沿用上次使用习惯」= 这台机器他熟，不要再播一遍新手引导。
   * 用户原话：「我点了保护数据就不用显示新手数据了」。
   * 想重看随时去 设置 → 关于与致谢 → 重看新手引导。
   */
  setSettingSafe(db, 'tourDone', '1')
}
