import { watch, type FSWatcher } from 'node:fs'

/**
 * 轻量目录监测。
 *
 * 为什么不做全盘 recursive watch：
 *   Windows 上 recursive watch 会给每个子目录挂句柄，几十万个目录就是灾难，
 *   这正是「实时监测导致卡顿」的根源。这里只盯你指定的几个目录，
 *   每个目录一个句柄，事件合并后再处理，开销可以忽略。
 */
export type WatchHandle = { close: () => void }

export function watchDir(
  dir: string,
  onChange: (dir: string) => void,
  debounceMs = 1500,
): WatchHandle | null {
  let w: FSWatcher
  let timer: NodeJS.Timeout | null = null

  try {
    w = watch(dir, { persistent: false }, () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        onChange(dir)
      }, debounceMs)
    })
  } catch {
    return null
  }

  w.on('error', () => {
    /* 目录被删/被占用时静默失效，不影响主流程 */
  })

  return {
    close: () => {
      if (timer) clearTimeout(timer)
      try {
        w.close()
      } catch {
        /* ignore */
      }
    },
  }
}

export function watchMany(
  dirs: string[],
  onChange: (dir: string) => void,
  debounceMs = 1500,
): WatchHandle {
  const handles = dirs.map((d) => watchDir(d, onChange, debounceMs)).filter(Boolean) as WatchHandle[]
  return {
    close: () => handles.forEach((h) => h.close()),
  }
}
