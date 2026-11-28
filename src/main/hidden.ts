import { execFile } from 'node:child_process'
import { join } from 'node:path'

/**
 * 读取目录里带「隐藏」或「系统」属性的条目。
 *
 * 为什么需要它：Node 的 fs 不暴露 Windows 文件属性，隐藏文件用 fs 是看不见的，
 * 只能问系统。这里用一次 PowerShell（一个目录一次），结果落库缓存，之后就不再问。
 *
 * 只在「要显示」的目录上调用（桌面、浏览页当前目录、搜索结果所在目录、收纳候选），
 * 不在全盘扫描里逐个目录调用——那是几千次进程启动，得不偿失。
 */
const doneDirs = new Set<string>()

function psQuote(s: string): string {
  return s.replace(/'/g, "''")
}

export function detectHidden(dir: string): Promise<string[]> {
  const key = dir.toLowerCase()
  if (doneDirs.has(key)) return Promise.resolve([])

  const script = [
    '[Console]::OutputEncoding=[Text.Encoding]::UTF8;',
    `Get-ChildItem -LiteralPath '${psQuote(dir)}' -Force -ErrorAction SilentlyContinue |`,
    "Where-Object { $_.Attributes -band [IO.FileAttributes]::Hidden -or $_.Attributes -band [IO.FileAttributes]::System } |",
    'ForEach-Object { $_.FullName }',
  ].join(' ')

  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, encoding: 'utf8', timeout: 15000, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout) => {
        if (err) {
          // 拿不到就当没有隐藏项，绝不因为一次探测失败而让界面空白
          doneDirs.add(key)
          resolve([])
          return
        }
        const lines = String(stdout)
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean)
          .map((p) => p.replace(/\\+$/, ''))
        doneDirs.add(key)
        resolve(lines)
      },
    )
  })
}

/** 清空「已探测过」的记忆，用于目录内容变化后重新探测 */
export function forgetHidden(dir: string): void {
  doneDirs.delete(dir.toLowerCase())
}

export function hiddenChildPath(dir: string, name: string): string {
  return join(dir, name)
}
