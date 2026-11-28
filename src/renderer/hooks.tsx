import { useCallback, useEffect, useMemo, useState } from 'react'
import type { FileRow, IndexState, SearchHit } from '../shared/types'

export function fmtSize(n: number): string {
  if (!n) return '—'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
}

export function fmtDate(ms: number): string {
  if (!ms) return '—'
  const d = new Date(ms)
  const now = new Date()
  const sameDay = d.toDateString() === now.toDateString()
  const pad = (x: number): string => String(x).padStart(2, '0')
  if (sameDay) return `今天 ${pad(d.getHours())}:${pad(d.getMinutes())}`
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function extIcon(ext: string, isDir: boolean): string {
  if (isDir) return '📁'
  const m: Record<string, string> = {
    '.pdf': '📄',
    '.doc': '📝',
    '.docx': '📝',
    '.xls': '📊',
    '.xlsx': '📊',
    '.ppt': '📽',
    '.pptx': '📽',
    '.png': '🖼',
    '.jpg': '🖼',
    '.jpeg': '🖼',
    '.gif': '🖼',
    '.mp4': '🎬',
    '.mp3': '🎵',
    '.zip': '🗜',
    '.rar': '🗜',
    '.7z': '🗜',
    '.exe': '⚙',
    '.lnk': '↗',
    '.txt': '📃',
    '.md': '📃',
  }
  return m[ext] ?? '📃'
}

type Item = FileRow | SearchHit

export type UseListResult = {
  items: Item[]
  loading: boolean
  error: string | null
  refresh: () => void
}

/** 统一的列表取数：空查询走目录列举，有查询走搜索 */
export function useList(parent: string | null, query: string): UseListResult {
  const [items, setItems] = useState<Item[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)

  const refresh = useCallback(() => setNonce((n) => n + 1), [])

  useEffect(() => {
    let alive = true
    const q = query.trim()
    if (!q && !parent) {
      setItems([])
      return
    }
    setLoading(true)
    setError(null)
    const run = async (): Promise<void> => {
      try {
        const data = q ? await window.api.search(q) : await window.api.listDir(parent as string)
        if (alive) {
          setItems(data as Item[])
          setLoading(false)
        }
      } catch (e) {
        if (alive) {
          setError(String(e))
          setLoading(false)
        }
      }
    }
    const t = setTimeout(() => void run(), q ? 90 : 0)
    return () => {
      alive = false
      clearTimeout(t)
    }
  }, [parent, query, nonce])

  return { items, loading, error, refresh }
}

export function useIndexState(): IndexState {
  const [st, setSt] = useState<IndexState>({
    phase: 'idle',
    seen: 0,
    total: 0,
    startedAt: null,
    finishedAt: null,
    error: null,
  })
  useEffect(() => {
    void window.api.index.state().then(setSt)
    const off = window.api.index.onProgress(setSt)
    return off
  }, [])
  return st
}

export function useThemeSync(): void {
  useEffect(() => {
    let alive = true
    const apply = (resolved: 'light' | 'dark'): void => {
      document.documentElement.dataset['theme'] = resolved
    }
    void window.api.theme.resolved().then((r) => {
      if (alive) apply(r)
    })
    const off = window.api.theme.onChange(({ resolved }) => apply(resolved))
    return () => {
      alive = false
      off()
    }
  }, [])
}

// ── 系统真实图标 ─────────────────────────────
const iconCache = new Map<string, string>()
const iconTried = new Set<string>()

/**
 * 批量取系统图标（快捷方式会是它指向的程序图标）。
 * 分片请求，先到的先显示，拿不到的保持未命中、由扩展名徽章兜底。
 */
export function useFileIcons(paths: string[], size: 'normal' | 'large'): Record<string, string> {
  const [map, setMap] = useState<Record<string, string>>({})
  const key = `${size}|${paths.join('\u0000')}`

  useEffect(() => {
    let alive = true
    const hit: Record<string, string> = {}
    const need: string[] = []
    for (const p of paths) {
      const k = `${size}:${p}`
      const v = iconCache.get(k)
      if (v) hit[p] = v
      else if (!iconTried.has(k)) need.push(p)
    }
    if (Object.keys(hit).length > 0) setMap((m) => ({ ...m, ...hit }))
    if (need.length === 0) return

    void (async () => {
      for (let i = 0; i < need.length; i += 40) {
        const chunk = need.slice(i, i + 40)
        for (const p of chunk) iconTried.add(`${size}:${p}`)
        try {
          const got = await window.api.icons(chunk, size)
          for (const [p, v] of Object.entries(got)) iconCache.set(`${size}:${p}`, v)
          if (!alive) return
          if (Object.keys(got).length > 0) setMap((m) => ({ ...m, ...got }))
        } catch {
          /* 忽略，继续下一片 */
        }
      }
    })()

    return () => {
      alive = false
    }
  }, [key, size])

  return map
}

export function useToast(): {
  toast: string | null
  show: (m: string) => void
  node: JSX.Element | null
} {
  const [toast, setToast] = useState<string | null>(null)
  const timer = useMemo(() => ({ id: 0 as number }), [])
  const show = useCallback(
    (m: string) => {
      setToast(m)
      window.clearTimeout(timer.id)
      timer.id = window.setTimeout(() => setToast(null), 2600)
    },
    [timer],
  )
  const node = toast ? (
    <div
      style={{
        position: 'fixed',
        left: '50%',
        bottom: 28,
        transform: 'translateX(-50%)',
        background: 'var(--text)',
        color: 'var(--bg)',
        padding: '9px 16px',
        borderRadius: 8,
        fontSize: 12.5,
        boxShadow: 'var(--shadow-md)',
        zIndex: 50,
        pointerEvents: 'none',
        animation: 'toastIn 240ms cubic-bezier(0.2,0,0,1)',
      }}
    >
      {toast}
    </div>
  ) : null
  return { toast, show, node }
}
