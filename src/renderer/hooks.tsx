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
  // 初始就是「加载中」：否则首帧会先渲染一次「这个文件夹是空的」，
  // 再过半秒被真实列表替换——用户看到的就是「刷新了一下」。
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)

  const refresh = useCallback(() => setNonce((n) => n + 1), [])

  useEffect(() => {
    let alive = true
    const q = query.trim()
    if (!q && !parent) {
      // 目录还没确定（启动瞬间）：保持「加载中」，让骨架屏撑着，
      // 不要把 loading 置 false，否则会先闪一帧空状态
      setItems([])
      return
    }
    setLoading(true)
    setError(null)
    const run = async (): Promise<void> => {
      try {
        if (q) {
          const data = await window.api.search(q)
          if (alive) {
            setItems(data as Item[])
            setLoading(false)
          }
        } else {
          const res = await window.api.listDir(parent as string)
          // 列表与图标一起到达：先把图标灌进缓存，再一次性渲染，
          // 这样首帧就有图标，不会出现「先出列表、再一块块补图标」的跳变
          seedIcons(res.icons)
          if (alive) {
            setItems(res.rows as Item[])
            setLoading(false)
          }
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
    // 启动快照里已经带了主题：先同步落地，页面首帧就是对的颜色，
    // 不再「先白后黑」闪一下；之后只跟随系统变化。
    document.documentElement.dataset['theme'] = window.api.boot.theme
    const off = window.api.theme.onChange(({ resolved }) => {
      document.documentElement.dataset['theme'] = resolved
    })
    return off
  }, [])
}

// ── 系统真实图标 ─────────────────────────────
/**
 * 渲染进程的图标缓存，同样必须封顶。
 *
 * 每个条目是 base64 data URL（1~20KB），而且 key 带尺寸前缀。
 * 之前没有上限：用户一个目录一个目录翻下去，内存只涨不降，
 * 开久了整机都受影响（和主进程那处是同一个问题）。
 */
const ICON_CACHE_MAX = 600
const iconCache = new Map<string, string>()
const iconTried = new Set<string>()
const ICON_TRIED_MAX = 4000

function iconSet(k: string, v: string): void {
  if (iconCache.has(k)) iconCache.delete(k)
  iconCache.set(k, v)
  while (iconCache.size > ICON_CACHE_MAX) {
    const oldest = iconCache.keys().next().value
    if (oldest === undefined) break
    iconCache.delete(oldest)
  }
}

function triedAdd(k: string): void {
  iconTried.add(k)
  if (iconTried.size > ICON_TRIED_MAX) {
    const drop = iconTried.size - ICON_TRIED_MAX
    let i = 0
    for (const k2 of iconTried) {
      if (i++ >= drop) break
      iconTried.delete(k2)
    }
  }
}

/** 把「某目录的图标」一次性灌入缓存（列表接口会连图标一起返回） */
export function seedIcons(map: Record<string, string> | undefined): void {
  if (!map) return
  for (const [p, url] of Object.entries(map)) {
    if (url) iconSet(`normal:${p}`, url)
  }
}

/**
 * 批量取系统图标。
 * 关键点：命中缓存的部分在**渲染期**直接返回，不等 effect，
 * 这样首帧就带图标；只有未命中的才异步补。
 */
export function useFileIcons(paths: string[], size: 'normal' | 'large'): Record<string, string> {
  const [extra, setExtra] = useState<Record<string, string>>({})
  const key = `${size}|${paths.join('\u0000')}`

  const merged = useMemo(() => {
    const m: Record<string, string> = {}
    for (const p of paths) {
      const v = iconCache.get(`${size}:${p}`)
      if (v) m[p] = v
    }
    return { ...m, ...extra }
  }, [key, extra, size])

  useEffect(() => {
    let alive = true
    const need: string[] = []
    for (const p of paths) {
      const k = `${size}:${p}`
      if (!iconCache.has(k) && !iconTried.has(k)) need.push(p)
    }
    if (need.length === 0) return

    void (async () => {
      for (let i = 0; i < need.length; i += 40) {
        const chunk = need.slice(i, i + 40)
        for (const p of chunk) triedAdd(`${size}:${p}`)
        try {
          const got = await window.api.icons(chunk, size)
          for (const [p, v] of Object.entries(got)) iconSet(`${size}:${p}`, v)
          if (!alive) return
          if (Object.keys(got).length > 0) setExtra((m) => ({ ...m, ...got }))
        } catch {
          /* 忽略，继续下一片 */
        }
      }
    })()

    return () => {
      alive = false
    }
  }, [key, size])

  return merged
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
