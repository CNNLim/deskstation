import os from 'node:os'
import { execFile } from 'node:child_process'
import { stat, writeFile, mkdir } from 'node:fs/promises'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

/**
 * 取文件的系统真实图标。
 *
 * 踩过的三个坑（都实测过）：
 *  1. Electron 的 app.getFileIcon 对三个不同的 .exe 返回同一个通用图标（sha1 一致），
 *     它按文件类型给图标，不按文件本身。
 *  2. PowerShell 用 `-Command` + `$args[0]` 传参拿不到路径，必须写临时 .ps1 用 `-File` 调。
 *  3. 脚本回传 JSON 时若没设 UTF-8 输出编码，含中文的路径会被搞坏，
 *     回传路径与请求路径对不上 → 那一批图标全丢（表现为「有的有图标、有的只有字母徽章」）。
 *
 * 因此：结果**按输入顺序**回传，不再靠路径字符串匹配，天然免疫编码问题。
 */
/**
 * 内存图标缓存。
 *
 * ⚠ 这里必须封顶：value 是 base64 的 data URL（单张 1~20KB）。
 * 之前没有上限，用户长时间浏览不同目录会一直往里塞，
 * 主进程内存只涨不降 —— 这是「开久了整台机器都卡、最后重启」的主因之一。
 *
 * 用「Map 的插入顺序 + 超出就删最旧」实现 LRU 效果：
 * 命中时先删再塞回，把刚用过的挪到队尾。
 */
/**
 * 图标内存缓存上限按机器内存自适应。
 *
 * 固定 800 条在 32GB 机器上无所谓，但每条位图按 32×32~256×256 计，
 * 弱机（<8GB）上叠加渲染进程就很容易被系统 OOM 杀掉 ——
 * 用户要求「不能在更垃圾配置的电脑上崩溃」。
 * 低内存机器缩到 300 条，配合已有的 LRU + 内存守护足够了。
 */
function iconCacheMaxByRam(): number {
  try {
    const ramGb = os.totalmem() / 1024 / 1024 / 1024
    return ramGb < 8 ? 300 : 800
  } catch {
    return 300
  }
}
export const ICON_CACHE_MAX_BY_RAM = iconCacheMaxByRam()
const ICON_CACHE_MAX = ICON_CACHE_MAX_BY_RAM
const cache = new Map<string, string>()
/** 取失败过的路径：避免反复重试，但同样要封顶（否则也是只涨不降） */
const FAILED_MAX = 4000
const failed = new Set<string>()

function cacheGet(k: string): string | undefined {
  const v = cache.get(k)
  if (v === undefined) return undefined
  // 命中即刷新顺序
  cache.delete(k)
  cache.set(k, v)
  return v
}

function cacheSet(k: string, v: string): void {
  if (cache.has(k)) cache.delete(k)
  cache.set(k, v)
  while (cache.size > ICON_CACHE_MAX) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

function failedAdd(k: string): void {
  failed.add(k)
  if (failed.size > FAILED_MAX) {
    // 超了就丢掉最早的一批，保留最近的
    const drop = failed.size - FAILED_MAX
    let i = 0
    for (const k2 of failed) {
      if (i++ >= drop) break
      failed.delete(k2)
    }
  }
}

// ── 磁盘缓存 ──
// 每次启动都重新起 PowerShell 取图标要 400~500ms，这是「刚打开要刷一下」的主因。
// 把图标落到磁盘，第二次之后启动直接读盘，列表能立刻出图标。
type DiskEntry = { m: number; s: number; d: string }
let diskMap: Record<string, DiskEntry> | null = null
let diskPath: string | null = null
let saveTimer: NodeJS.Timeout | null = null

/**
 * 清空内存里的图标缓存。
 *
 * 用在哪里：主进程的内存守护发现 RSS 偏高时主动清一次。
 * 清掉只是下次重新取图标（磁盘缓存还在，不会真的重新跑 PowerShell）。
 */
export function clearIconMemoryCache(): void {
  cache.clear()
  failed.clear()
}

/** 当前内存缓存规模（诊断用） */
export function iconCacheStats(): { memory: number; failed: number; disk: number } {
  return {
    memory: cache.size,
    failed: failed.size,
    disk: diskMap ? Object.keys(diskMap).length : 0,
  }
}

export function initIconCache(dir: string): void {
  diskPath = join(dir, 'icon-cache.json')
  try {
    // 同步读一次：初始化阶段只有一次，换来后续全部命中
    const raw = readFileSync(diskPath, 'utf8')
    const parsed = JSON.parse(raw)
    diskMap = parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    diskMap = {}
  }
}

function diskKey(p: string, size: IconSize): string {
  return `${size}|${p.toLowerCase()}`
}

function scheduleSave(): void {
  if (!diskPath || !diskMap) return
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    try {
      // 控制体积：最多留 4000 条，超了丢掉最早的一批
      const keys = Object.keys(diskMap!)
      if (keys.length > 4000) {
        for (const k of keys.slice(0, keys.length - 4000)) delete diskMap![k]
      }
      writeFileSync(diskPath!, JSON.stringify(diskMap))
    } catch {
      /* 写失败不影响使用 */
    }
  }, 800)
}

export type IconSize = 'normal' | 'large'

function keyOf(size: IconSize, p: string): string {
  return `${size}:${p.toLowerCase()}`
}

const PS_BODY = `param([string]$ListPath)
$ErrorActionPreference = "SilentlyContinue"
# 输出统一 UTF-8，否则中文路径会被破坏
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Drawing
$paths = [System.IO.File]::ReadAllLines($ListPath, [System.Text.Encoding]::UTF8)
$out = New-Object System.Collections.ArrayList
foreach ($p in $paths) {
  $b64 = ""
  if (-not [string]::IsNullOrWhiteSpace($p)) {
    try {
      $ic = [System.Drawing.Icon]::ExtractAssociatedIcon($p)
      if ($ic -ne $null) {
        $bmp = $ic.ToBitmap()
        $ms = New-Object System.IO.MemoryStream
        $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
        $b64 = [Convert]::ToBase64String($ms.ToArray())
        $ms.Dispose(); $bmp.Dispose(); $ic.Dispose()
      }
    } catch { }
  }
  [void]$out.Add($b64)
}
ConvertTo-Json -InputObject @($out) -Compress -Depth 3
`

let psScriptPath: string | null = null

async function ensureScript(): Promise<string> {
  if (psScriptPath) return psScriptPath
  const dir = join(tmpdir(), 'deskstation-icons')
  await mkdir(dir, { recursive: true })
  const p = join(dir, 'extract.ps1')
  // 必须带 BOM，否则 Windows PowerShell 按 GBK 读脚本，中文会坏
  await writeFile(p, '\uFEFF' + PS_BODY, 'utf8')
  psScriptPath = p
  return p
}

/** 返回与 paths 等长的 base64 数组（取不到的位置是空字符串） */
async function extractBatch(paths: string[]): Promise<string[]> {
  const empty = new Array<string>(paths.length).fill('')
  if (paths.length === 0) return empty

  let script: string
  let listFile: string
  try {
    script = await ensureScript()
    listFile = join(tmpdir(), `deskstation-icons-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`)
    await writeFile(listFile, paths.join('\r\n'), 'utf8')
  } catch {
    return empty
  }

  const stdout = await new Promise<string>((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, listFile],
      { windowsHide: true, encoding: 'utf8', timeout: 30000, maxBuffer: 32 * 1024 * 1024 },
      (err, out) => resolve(err ? '' : String(out)),
    )
  })

  if (!stdout.trim()) return empty
  try {
    const parsed = JSON.parse(stdout)
    const arr: unknown[] = Array.isArray(parsed) ? parsed : [parsed]
    return empty.map((_, i) => (typeof arr[i] === 'string' ? (arr[i] as string) : ''))
  } catch {
    return empty
  }
}

export async function getIcons(
  paths: string[],
  size: IconSize,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  const unknown: string[] = []

  for (const p of paths) {
    const k = keyOf(size, p)
    const hit = cacheGet(k)
    if (hit) out[p] = hit
    else if (!failed.has(k)) unknown.push(p)
  }
  if (unknown.length === 0) return out

  // 第二轮：磁盘缓存（校验 mtime + 大小，文件变了就当没命中）
  const stats = await Promise.all(unknown.map((p) => stat(p).catch(() => null)))
  const statOf = new Map<string, { m: number; s: number }>()
  const stillNeed: string[] = []

  unknown.forEach((p, i) => {
    const st = stats[i]
    if (!st) {
      failed.add(keyOf(size, p))
      return
    }
    statOf.set(p, { m: Math.floor(st.mtimeMs), s: st.size })
    const e = diskMap?.[diskKey(p, size)]
    if (e && e.m === Math.floor(st.mtimeMs) && e.s === st.size && e.d.length > 32) {
      const url = `data:image/png;base64,${e.d}`
      cacheSet(keyOf(size, p), url)
      out[p] = url
    } else {
      stillNeed.push(p)
    }
  })

  if (stillNeed.length === 0) return out

  // 第三轮：真正去问系统
  const batch = await extractBatch(stillNeed)
  let added = false
  for (let i = 0; i < stillNeed.length; i++) {
    const p = stillNeed[i]!
    const b64 = batch[i] ?? ''
    if (b64.length > 32) {
      const url = `data:image/png;base64,${b64}`
      cacheSet(keyOf(size, p), url)
      out[p] = url
      const st = statOf.get(p)
      if (diskMap && st) {
        diskMap[diskKey(p, size)] = { m: st.m, s: st.s, d: b64 }
        added = true
      }
    } else {
      failed.add(keyOf(size, p))
    }
  }
  if (added) scheduleSave()

  return out
}

/** 某个目录内容变化后，把它下面缓存的图标清掉 */
export function forgetIconsIn(dir: string): void {
  const prefix = dir.toLowerCase() + '\\'
  const hit = (p: string): boolean => p === dir.toLowerCase() || p.startsWith(prefix)
  for (const k of [...cache.keys()]) if (hit(k.slice(k.indexOf(':') + 1))) cache.delete(k)
  for (const k of [...failed]) if (hit(k.slice(k.indexOf(':') + 1))) failed.delete(k)
}

export function iconCacheSize(): number {
  return cache.size
}

/** 清空「取过但失败」的记忆，让下次重试（例如换了主题/装了关联程序） */
export function clearFailedIcons(): void {
  failed.clear()
}

/** 供测试用：直接告诉调用方哪些路径曾取失败 */
export function failedCount(): number {
  return failed.size
}

void stat
