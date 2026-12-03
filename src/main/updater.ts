import { app, shell } from 'electron'
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, isAbsolute, join } from 'node:path'
import { getSetting, setSetting, type Db } from './db'

/**
 * 更新服务。
 *
 * 设计目标：**今天就能真跑通**，不依赖任何服务器，同时不挡以后换源。
 *
 * 更新源有三个层次，按优先级取第一个可用的：
 *   1. 设置里的「更新源地址」（http/https 的 latest.json）——以后有服务器或 GitHub 就填
 *   2. 本地更新源目录 <数据目录>\updates\latest.json ——零成本，把清单和安装包丢进去即可
 *   3. 同目录下的安装包文件名（桌面工作站-测试版-0.2.0.exe）——连清单都不用写
 *
 * 清单格式（latest.json）：
 *   {
 *     "version": "0.2.0",
 *     "notes": "这次改了什么",
 *     "file": "桌面工作站-测试版-0.2.0.exe",   // 本地源：相对 updates 目录
 *     "url": "https://example.com/xxx.exe",   // 远程源：直接下载地址
 *     "publishedAt": "2026-12-03"
 *   }
 */

export interface UpdateManifest {
  version: string
  notes?: string
  file?: string
  url?: string
  publishedAt?: string
}

export type UpdateCheck =
  | {
      status: 'available'
      current: string
      latest: string
      notes: string
      /** 本地已经存在的安装包绝对路径（没有则为 null） */
      file: string | null
      /** 远程下载地址（没有则为 null） */
      url: string | null
      source: string
      checkedAt: number
      dir: string
    }
  | { status: 'latest'; current: string; latest: string; source: string; checkedAt: number; dir: string }
  | { status: 'error'; current: string; source: string; message: string; checkedAt: number; dir: string }

/** 更新源目录：<数据目录>\updates */
export function updatesDirOf(dataDir: string): string {
  return join(dataDir, 'updates')
}

export function ensureUpdatesDir(dataDir: string): string {
  const dir = updatesDirOf(dataDir)
  try {
    mkdirSync(dir, { recursive: true })
  } catch {
    /* 已有或无权限，后面调用方会处理 */
  }
  return dir
}

export function currentVersion(): string {
  return app.getVersion()
}

/**
 * 版本号比较：支持 v 前缀、1.2、1.2.3、1.2.3.4 以及 -beta 这类后缀。
 * 返回 >0 表示 a 比 b 新。
 */
export function compareVersion(a: string, b: string): number {
  const norm = (v: string): number[] => {
    const clean = String(v ?? '')
      .trim()
      .replace(/^v/i, '')
      .split('-')[0] ?? ''
    return clean
      .split('.')
      .map((x) => {
        const n = Number.parseInt(x.replace(/[^\d]/g, ''), 10)
        return Number.isFinite(n) ? n : 0
      })
  }
  const pa = norm(a)
  const pb = norm(b)
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i += 1) {
    const da = pa[i] ?? 0
    const db = pb[i] ?? 0
    if (da !== db) return da - db
  }
  return 0
}

/** 从安装包文件名里抠出版本号：桌面工作站-测试版-0.2.0.exe */
function versionFromFileName(name: string): string | null {
  const m = name.match(/(\d+\.\d+(?:\.\d+)?(?:\.\d+)?)/)
  return m && m[1] ? m[1] : null
}

/** 读本地清单；没有清单就退化成「按目录里的安装包文件名猜版本」 */
function readLocalManifest(dir: string): UpdateManifest | null {
  for (const name of ['latest.json', 'update.json']) {
    const p = join(dir, name)
    if (!existsSync(p)) continue
    try {
      const raw = JSON.parse(readFileSync(p, 'utf8')) as UpdateManifest
      if (raw && typeof raw.version === 'string' && raw.version.trim()) return raw
    } catch {
      /* 清单写坏了就当作没有，继续走文件名兜底 */
    }
  }

  let best: { version: string; file: string } | null = null
  try {
    for (const f of readdirSync(dir)) {
      if (!/\.exe$/i.test(f)) continue
      const v = versionFromFileName(f)
      if (!v) continue
      if (!best || compareVersion(v, best.version) > 0) best = { version: v, file: f }
    }
  } catch {
    return null
  }
  return best ? { version: best.version, file: best.file } : null
}

/** 极简 GET JSON：跟随 301/302，8 秒超时，不引第三方依赖 */
async function fetchJson(url: string, timeoutMs = 8000): Promise<unknown> {
  const lib = url.startsWith('https:') ? await import('node:https') : await import('node:http')
  return new Promise((resolve, reject) => {
    const req = lib.get(url, { headers: { 'user-agent': `DeskStation/${currentVersion()}` } }, (res) => {
      const code = res.statusCode ?? 0
      if (code >= 300 && code < 400 && res.headers.location) {
        res.resume()
        fetchJson(new URL(res.headers.location, url).toString(), timeoutMs).then(resolve, reject)
        return
      }
      if (code !== 200) {
        res.resume()
        reject(new Error(`HTTP ${code}`))
        return
      }
      let buf = ''
      res.setEncoding('utf8')
      res.on('data', (c) => {
        buf += c
      })
      res.on('end', () => {
        try {
          resolve(JSON.parse(buf))
        } catch {
          reject(new Error('清单不是合法 JSON'))
        }
      })
    })
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error('连接超时'))
    })
    req.on('error', reject)
  })
}

/**
 * 远程清单只写 file（不写 url）时推导下载地址：
 * 默认「安装包和 latest.json 放在同一个目录」，这是最省心的发布方式。
 */
export function derivedUrl(remoteUrl: string, file?: string): string | null {
  if (!file) return null
  if (/^https?:\/\//i.test(file)) return file
  if (!remoteUrl) return null
  try {
    return new URL(encodeURIComponent(file), remoteUrl).toString()
  } catch {
    return null
  }
}

export interface CheckOpts {
  db: Db
  dataDir: string
  /** 用户点了「检查更新」= true；启动时静默检查 = false（6 小时内不重复） */
  force: boolean
}

const THROTTLE_MS = 6 * 60 * 60 * 1000

/** 上次检查结果缓存（设置里存 JSON），用于界面秒开与静默节流 */
export function lastCheck(db: Db): UpdateCheck | null {
  const raw = getSetting(db, 'updateLastCheck')
  if (!raw) return null
  try {
    const v = JSON.parse(raw) as UpdateCheck
    return v && typeof v.checkedAt === 'number' ? v : null
  } catch {
    return null
  }
}

/**
 * 打包时内置的更新源地址（package.json 的 updateUrl 字段）。
 *
 * 为什么需要：把程序发给别人后，用户不会去设置里填地址，
 * 所以「联网就能更新」必须由我们打包时就把地址烧进去。
 * publish-update.mjs 会写这个字段，然后重新打包即可。
 * 设置里手填的地址优先级更高，方便临时切换。
 */
export function bakedUpdateUrl(): string {
  try {
    const p = join(app.getAppPath(), 'package.json')
    const j = JSON.parse(readFileSync(p, 'utf8')) as { updateUrl?: string }
    return String(j.updateUrl ?? '').trim()
  } catch {
    return ''
  }
}

/** 实际生效的远程更新源：设置里的优先，其次打包内置，最后空着走本地目录 */
export function effectiveUpdateUrl(db: Db): string {
  const fromSetting = (getSetting(db, 'updateUrl') ?? '').trim()
  return fromSetting || bakedUpdateUrl()
}

export async function checkForUpdate(opts: CheckOpts): Promise<UpdateCheck> {
  const { db, dataDir, force } = opts
  const dir = ensureUpdatesDir(dataDir)
  const current = currentVersion()

  if (!force) {
    const prev = lastCheck(db)
    if (prev && Date.now() - prev.checkedAt < THROTTLE_MS) return prev
  }

  const remoteUrl = effectiveUpdateUrl(db)
  let manifest: UpdateManifest | null = null
  let source = ''
  let remoteError = ''

  if (remoteUrl) {
    try {
      const raw = (await fetchJson(remoteUrl)) as UpdateManifest
      if (raw && typeof raw.version === 'string' && raw.version.trim()) {
        manifest = raw
        source = 'url'
      } else {
        remoteError = '清单里没有 version 字段'
      }
    } catch (e) {
      remoteError = String((e as Error)?.message ?? e)
    }
  }

  if (!manifest) {
    manifest = readLocalManifest(dir)
    source = manifest ? 'local' : ''
  }

  const checkedAt = Date.now()

  if (!manifest) {
    const message = remoteUrl
      ? `更新源连不上（${remoteError}），本地 ${dir} 里也没有可用的清单或安装包`
      : `本地更新源 ${dir} 里没有清单或安装包`
    const r: UpdateCheck = { status: 'error', current, source: remoteUrl ? 'url' : 'local', message, checkedAt, dir }
    setSetting(db, 'updateLastCheck', JSON.stringify(r))
    return r
  }

  const latest = manifest.version.trim()
  const cmp = compareVersion(latest, current)

  if (cmp <= 0) {
    const r: UpdateCheck = { status: 'latest', current, latest, source, checkedAt, dir }
    setSetting(db, 'updateLastCheck', JSON.stringify(r))
    return r
  }

  // 本地安装包：清单给了 file 且文件存在；否则在目录里按版本号找
  let file: string | null = null
  if (manifest.file) {
    const p = isAbsolute(manifest.file) ? manifest.file : join(dir, manifest.file)
    if (existsSync(p)) file = p
  }
  if (!file) {
    try {
      for (const f of readdirSync(dir)) {
        if (!/\.exe$/i.test(f)) continue
        if (versionFromFileName(f) === latest) file = join(dir, f)
      }
    } catch {
      /* 目录读不了就当没有本地包 */
    }
  }

  const r: UpdateCheck = {
    status: 'available',
    current,
    latest,
    notes: (manifest.notes ?? '').trim(),
    file,
    url: manifest.url ?? derivedUrl(remoteUrl, manifest.file),
    source,
    checkedAt,
    dir,
  }
  setSetting(db, 'updateLastCheck', JSON.stringify(r))
  return r
}

/** 远程源时把安装包下到 updates 目录，返回本地路径 */
export async function downloadUpdate(dataDir: string, url: string, version: string): Promise<{ ok: boolean; file?: string; error?: string }> {
  const dir = ensureUpdatesDir(dataDir)
  const lib = url.startsWith('https:') ? await import('node:https') : await import('node:http')
  // 文件名优先用服务器给的，其次按版本号造一个
  const guess = (() => {
    try {
      const u = new URL(url)
      // 服务器返回的路径是 percent-encoded（中文名），必须解码后再当文件名
      const name = basename(decodeURIComponent(u.pathname))
      if (/\.exe$/i.test(name)) return name
    } catch {
      /* 地址不规范就退回默认名 */
    }
    return `桌面工作站-测试版-${version}.exe`
  })()
  const dest = join(dir, guess)

  return new Promise((resolve) => {
    const go = (target: string, depth: number): void => {
      if (depth > 5) {
        resolve({ ok: false, error: '重定向次数过多' })
        return
      }
      const req = lib.get(target, { headers: { 'user-agent': `DeskStation/${currentVersion()}` } }, (res) => {
        const code = res.statusCode ?? 0
        if (code >= 300 && code < 400 && res.headers.location) {
          res.resume()
          go(new URL(res.headers.location, target).toString(), depth + 1)
          return
        }
        if (code !== 200) {
          res.resume()
          resolve({ ok: false, error: `HTTP ${code}` })
          return
        }
        const out = createWriteStream(dest)
        res.pipe(out)
        out.on('finish', () => {
          out.close(() => {
            resolve(existsSync(dest) && statSync(dest).size > 0 ? { ok: true, file: dest } : { ok: false, error: '下载到的文件是空的' })
          })
        })
        out.on('error', (e) => resolve({ ok: false, error: String(e) }))
      })
      req.setTimeout(120000, () => req.destroy(new Error('下载超时')))
      req.on('error', (e) => resolve({ ok: false, error: String(e) }))
    }
    go(url, 0)
  })
}

/** 打开安装包（等于用户双击），返回失败原因 */
export async function runInstaller(file: string): Promise<{ ok: boolean; error?: string }> {
  if (!existsSync(file)) return { ok: false, error: '安装包不存在了，可能被移走或删掉' }
  const err = await shell.openPath(file)
  return err ? { ok: false, error: err } : { ok: true }
}

/** 打开更新源目录，方便用户往里丢安装包 */
export async function openUpdatesDir(dataDir: string): Promise<{ ok: boolean; error?: string }> {
  const dir = ensureUpdatesDir(dataDir)
  const err = await shell.openPath(dir)
  return err ? { ok: false, error: err } : { ok: true }
}
