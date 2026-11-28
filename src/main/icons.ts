import { execFile } from 'node:child_process'
import { stat, writeFile, mkdir } from 'node:fs/promises'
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
const cache = new Map<string, string>()
const failed = new Set<string>()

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
  const need: string[] = []

  for (const p of paths) {
    const k = keyOf(size, p)
    const hit = cache.get(k)
    if (hit) out[p] = hit
    else if (!failed.has(k)) need.push(p)
  }
  if (need.length === 0) return out

  const batch = await extractBatch(need)

  for (let i = 0; i < need.length; i++) {
    const p = need[i]!
    const b64 = batch[i] ?? ''
    if (b64.length > 32) {
      const url = `data:image/png;base64,${b64}`
      cache.set(keyOf(size, p), url)
      out[p] = url
    } else {
      failed.add(keyOf(size, p))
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

/** 清空「取过但失败」的记忆，让下次重试（例如换了主题/装了关联程序） */
export function clearFailedIcons(): void {
  failed.clear()
}

/** 供测试用：直接告诉调用方哪些路径曾取失败 */
export function failedCount(): number {
  return failed.size
}

void stat
