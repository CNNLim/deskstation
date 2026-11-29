import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { mkdir, readdir, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * Office 文档（Word / Excel / PowerPoint）→ PDF 预览的转换层。
 *
 * 为什么要转成 PDF：应用里 PDF 预览走的是 Chromium 自带的阅读器，
 * 效果稳定、能翻页能缩放。Office 格式没有可靠的纯前端渲染方案，
 * 而 Windows 上装了 Office 就有官方的 COM 导出能力，转成 PDF 就能复用同一套预览。
 *
 * 几个必须注意的点（都是踩过的）：
 *  - COM 调用必须走**独立的 .ps1 脚本文件**，不能拼内联命令：
 *    内联时位置参数会被 PowerShell 当成 object，直接报类型错或者干脆卡死。
 *  - PowerPoint 的 Open 第 4 个参数 WithWindow 必须是 false，否则会弹出窗口并卡住。
 *  - 转换很慢（实测 2~4 秒），必须缓存结果，key = 路径 + 修改时间 + 大小。
 *  - 失败要能降级：没装 Office、文件损坏、超时，都返回 null 让上层给友好提示。
 */

export type OfficeKind = 'word' | 'excel' | 'ppt'

const EXT_KIND: Record<string, OfficeKind> = {
  '.doc': 'word',
  '.docx': 'word',
  '.rtf': 'word',
  '.xls': 'excel',
  '.xlsx': 'excel',
  '.xlsm': 'excel',
  '.csv': 'excel',
  '.ppt': 'ppt',
  '.pptx': 'ppt',
  '.pptm': 'ppt',
}

/** 这个扩展名是不是 Office 文档；是的话返回类别 */
export function officeKind(ext: string): OfficeKind | null {
  return EXT_KIND[ext.toLowerCase()] ?? null
}

/** 转换超时：Office 冷启动 + 大文件可能慢，但也不能无限等 */
const TIMEOUT_MS = 45_000

/** 正在进行的转换（同一个文件并发请求只转一次） */
const inflight = new Map<string, Promise<string | null>>()

let cacheDir = ''

/** 设置缓存目录（<数据目录>/office-cache） */
export function initOfficeCache(dir: string): void {
  cacheDir = dir
}

function keyOf(srcPath: string): string {
  try {
    const st = statSync(srcPath)
    const h = createHash('sha1')
      .update(srcPath.toLowerCase())
      .update('|')
      .update(String(st.size))
      .update('|')
      .update(String(Math.floor(st.mtimeMs)))
      .digest('hex')
    return h.slice(0, 20)
  } catch {
    return ''
  }
}

function scriptFor(kind: OfficeKind): string {
  const name = kind === 'word' ? 'office2pdf-word.ps1' : kind === 'excel' ? 'office2pdf-excel.ps1' : 'office2pdf-ppt.ps1'
  /**
   * 脚本可能在三个地方，按优先级找：
   *  1) 环境变量指定的目录（测试/排查时用）
   *  2) 安装后的 resources/scripts（electron-builder 的 extraResources 放在 asar 外）
   *  3) 开发时的项目根 scripts/
   * 脚本必须能被 powershell 直接执行，所以在 asar 外面。
   */
  const candidates = [
    process.env['DESKSTATION_SCRIPT_DIR'],
    process.resourcesPath ? join(process.resourcesPath, 'scripts') : '',
    join(process.cwd(), 'scripts'),
  ].filter((x): x is string => !!x)
  for (const base of candidates) {
    const full = join(base, name)
    if (existsSync(full)) return full
  }
  return join(candidates[candidates.length - 1] ?? 'scripts', name)
}

function runPs(script: string, src: string, dst: string): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    const done = (ok: boolean, why?: string): void => {
      if (settled) return
      settled = true
      if (!ok && why) console.warn('[office2pdf]', why)
      resolve(ok)
    }
    let child
    try {
      child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Src', src, '-Dst', dst],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
      )
    } catch (e) {
      done(false, 'spawn 失败: ' + String(e))
      return
    }
    let out = ''
    child.stdout?.on('data', (b: Buffer) => {
      out += b.toString('utf8')
    })
    child.stderr?.on('data', (b: Buffer) => {
      out += b.toString('utf8')
    })
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        /* 已经退了 */
      }
      done(false, '转换超时: ' + src)
    }, TIMEOUT_MS)
    child.on('error', (e) => {
      clearTimeout(timer)
      done(false, '子进程错误: ' + String(e))
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      const ok = code === 0 && existsSync(dst)
      done(ok, ok ? undefined : 'exit=' + code + ' out=' + out.slice(0, 300))
    })
  })
}

/**
 * 把 Office 文档转成 PDF，返回 PDF 路径；失败返回 null。
 * 结果按「路径+修改时间+大小」缓存，重复预览同一个文件几乎是瞬时的。
 */
export async function officeToPdf(srcPath: string, ext: string): Promise<string | null> {
  const kind = officeKind(ext)
  if (!kind || !cacheDir) return null

  const key = keyOf(srcPath)
  if (!key) return null

  const dst = join(cacheDir, key + '.pdf')
  // 命中缓存直接返回
  if (existsSync(dst)) return dst

  const running = inflight.get(dst)
  if (running) return running

  const task = (async (): Promise<string | null> => {
    try {
      await mkdir(cacheDir, { recursive: true })
      const script = scriptFor(kind)
      if (!existsSync(script)) {
        console.warn('[office2pdf] 缺少转换脚本:', script)
        return null
      }
      const ok = await runPs(script, srcPath, dst)
      if (ok && existsSync(dst)) return dst
      // 失败时清掉半截文件，别让下次误当缓存命中
      try {
        await unlink(dst)
      } catch {
        /* 本来就没有 */
      }
      return null
    } catch (e) {
      console.warn('[office2pdf] 转换异常:', String(e))
      return null
    } finally {
      inflight.delete(dst)
    }
  })()

  inflight.set(dst, task)
  return task
}

/** 清掉过期的转换缓存（超过 maxFiles 个时按时间删最旧的） */
export async function pruneOfficeCache(maxFiles = 200): Promise<void> {
  if (!cacheDir || !existsSync(cacheDir)) return
  try {
    const names = await readdir(cacheDir)
    if (names.length <= maxFiles) return
    const items: { p: string; t: number }[] = []
    for (const n of names) {
      const p = join(cacheDir, n)
      try {
        const st = await stat(p)
        items.push({ p, t: st.mtimeMs })
      } catch {
        /* 跳过 */
      }
    }
    items.sort((a, b) => a.t - b.t)
    for (const it of items.slice(0, items.length - maxFiles)) {
      try {
        await unlink(it.p)
      } catch {
        /* 跳过 */
      }
    }
  } catch {
    /* 清理失败不影响使用 */
  }
}
