import { shell } from 'electron'
import { execFile } from 'node:child_process'
import { stat, writeFile, mkdir } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { tmpdir } from 'node:os'

/**
 * 取文件的系统真实图标。
 *
 * 两个坑，都实测过：
 *  1. Electron 的 app.getFileIcon 对三个不同的 .exe 返回了**同一个通用图标**
 *     （dataURL 的 sha1 完全一致），它按文件类型给图标，不按文件本身。
 *  2. PowerShell 用 `-Command` + `$args[0]` 传参拿不到路径，必须写成临时 .ps1 用 `-File` 调。
 *
 * 所以：临时 .ps1（UTF-8 BOM）+ 临时清单文件 + -File，用 ExtractAssociatedIcon
 * 读可执行文件里真实的图标资源。实测三个快捷方式返回三个不同图标。
 */
const cache = new Map<string, string>()
const failed = new Set<string>()

export type IconSize = 'normal' | 'large'

function keyOf(size: IconSize, p: string): string {
  return `${size}:${p.toLowerCase()}`
}

function resolveShortcutTarget(p: string): string | null {
  try {
    if (extname(p).toLowerCase() !== '.lnk') return null
    const link = shell.readShortcutLink(p)
    return link.target || null
  } catch {
    return null
  }
}

const PS_BODY = `param([string]$ListPath)
$ErrorActionPreference = "SilentlyContinue"
Add-Type -AssemblyName System.Drawing
$paths = [System.IO.File]::ReadAllLines($ListPath, [System.Text.Encoding]::UTF8)
$out = New-Object System.Collections.ArrayList
foreach ($p in $paths) {
  if ([string]::IsNullOrWhiteSpace($p)) { continue }
  try {
    $ic = [System.Drawing.Icon]::ExtractAssociatedIcon($p)
    if ($ic -ne $null) {
      $bmp = $ic.ToBitmap()
      $ms = New-Object System.IO.MemoryStream
      $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
      [void]$out.Add([pscustomobject]@{ p = $p; d = [Convert]::ToBase64String($ms.ToArray()) })
      $ms.Dispose(); $bmp.Dispose(); $ic.Dispose()
    }
  } catch { }
}
$out | ConvertTo-Json -Compress -Depth 3
`

let psScriptPath: string | null = null

async function ensureScript(): Promise<string> {
  if (psScriptPath) return psScriptPath
  const dir = join(tmpdir(), 'deskstation-icons')
  await mkdir(dir, { recursive: true })
  const p = join(dir, 'extract.ps1')
  // 必须带 BOM，否则 Windows PowerShell 按 GBK 读，中文路径会坏
  await writeFile(p, '\uFEFF' + PS_BODY, 'utf8')
  psScriptPath = p
  return p
}

async function extractBatch(paths: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  if (paths.length === 0) return out

  let script: string
  let listFile: string
  try {
    script = await ensureScript()
    listFile = join(tmpdir(), `deskstation-icons-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`)
    await writeFile(listFile, paths.join('\r\n'), 'utf8')
  } catch {
    return out
  }

  const stdout = await new Promise<string>((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, listFile],
      { windowsHide: true, encoding: 'utf8', timeout: 30000, maxBuffer: 32 * 1024 * 1024 },
      (err, out) => resolve(err ? '' : String(out)),
    )
  })

  if (stdout.trim()) {
    try {
      const parsed = JSON.parse(stdout)
      const arr = Array.isArray(parsed) ? parsed : [parsed]
      for (const item of arr) {
        if (item && typeof item.p === 'string' && typeof item.d === 'string' && item.d.length > 32) {
          out[item.p] = `data:image/png;base64,${item.d}`
        }
      }
    } catch {
      /* 解析失败当没取到 */
    }
  }
  return out
}

export async function getIcons(
  paths: string[],
  size: IconSize,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  const need: { original: string; candidates: string[] }[] = []

  for (const p of paths) {
    const k = keyOf(size, p)
    const hit = cache.get(k)
    if (hit) {
      out[p] = hit
      continue
    }
    if (failed.has(k)) continue
    const target = resolveShortcutTarget(p)
    // .lnk 本身就能取到目标图标；取不到再退回目标程序
    need.push({ original: p, candidates: target ? [p, target] : [p] })
  }

  if (need.length === 0) return out

  // 第一轮：用原路径
  const firstPass = need.map((n) => n.candidates[0]!)
  const uniq = [...new Set(firstPass)]
  const got = await extractBatch(uniq)

  const missing: { original: string; candidates: string[] }[] = []
  for (const item of need) {
    const url = got[item.candidates[0]!]
    if (url) {
      cache.set(keyOf(size, item.original), url)
      out[item.original] = url
    } else {
      missing.push(item)
    }
  }

  // 第二轮：对没取到的，试试它指向的程序
  if (missing.length > 0) {
    const second = [...new Set(missing.map((m) => m.candidates[1]).filter((x): x is string => !!x))]
    const got2 = await extractBatch(second)
    for (const item of missing) {
      const alt = item.candidates[1]
      const url = alt ? got2[alt] : undefined
      if (url) {
        cache.set(keyOf(size, item.original), url)
        out[item.original] = url
      } else {
        failed.add(keyOf(size, item.original))
      }
    }
  }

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
