import type {
  FileRow,
  IndexState,
  MoveRecord,
  OrganizeCandidate,
  SearchHit,
  AppSettings,
} from '../shared/types'

export type Api = {
  paths: () => Promise<{ desktop: string; dataDir: string; inbox: string }>
  index: {
    state: () => Promise<IndexState>
    start: () => Promise<IndexState>
    count: () => Promise<number>
    onProgress: (cb: (s: IndexState) => void) => () => void
  }
  search: (q: string) => Promise<SearchHit[]>
  listDir: (parent: string) => Promise<FileRow[]>
  recent: () => Promise<FileRow[]>
  open: (p: string) => Promise<{ ok: boolean; error?: string }>
  reveal: (p: string) => Promise<{ ok: boolean }>
  organize: {
    candidates: () => Promise<OrganizeCandidate[]>
    apply: (only?: string[]) => Promise<{
      moved: number
      failed: number
      skipped: number
      details: { path: string; ok: boolean; dst?: string; error?: string }[]
    }>
    list: () => Promise<MoveRecord[]>
    undo: (id: number) => Promise<{ ok: boolean; error?: string }>
  }
  settings: {
    get: () => Promise<AppSettings>
    set: (k: string, v: unknown) => Promise<{ ok: boolean }>
  }
  theme: {
    set: (v: string) => Promise<{ ok: boolean }>
    resolved: () => Promise<'light' | 'dark'>
    onChange: (cb: (s: { resolved: 'light' | 'dark' }) => void) => () => void
  }
}

declare global {
  interface Window {
    api: Api
  }
}

export {}
