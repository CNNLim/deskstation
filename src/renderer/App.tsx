import { useCallback, useEffect, useState } from 'react'
import Tour from './components/Tour'
import { BrandMenu } from './components/BrandMenu'
import { UpdateDialog, type UpdateCheck } from './components/UpdateDialog'
import Welcome, { type FirstRunInfo } from './components/Welcome'
import { TOUR_STEPS } from './tour-steps'
import Browse from './pages/Browse'
import Organize from './pages/Organize'
import Settings from './pages/Settings'
import { useIndexState, useThemeSync, useToast } from './hooks'

type Tab = 'browse' | 'organize' | 'settings'

const TABS: { id: Tab; label: string }[] = [
  { id: 'browse', label: '浏览' },
  { id: 'organize', label: '收纳' },
  { id: 'settings', label: '设置' },
]

export default function App(): JSX.Element {
  const [tab, setTab] = useState<Tab>('browse')
  /**
   * 首启 / 重装检测 + 新手引导。
   *
   * 重装后如果发现旧数据，先问用户「继续用还是全新开始」（数据一条不删）；
   * 全新安装则直接跑一次新手引导。用户也可以从「设置 → 关于与致谢 → 重看新手引导」重看。
   */
  const [firstRun, setFirstRun] = useState<FirstRunInfo | null>(null)
  const [tourOn, setTourOn] = useState(false)
  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const st = await window.api.app.firstRun()
        if (!alive) return
        const s = await window.api.settings.get()
        const tourDone = s.tourDone ?? ''
        // 测试运行：跳过欢迎框与引导，避免全屏遮罩挡住其它用例的点击
        if (st.skipOnboarding) return
        if (st.hasLegacy && !st.freshStarted) {
          setFirstRun(st as FirstRunInfo)
        } else if (tourDone !== '1') {
          setTourOn(true)
        }
      } catch {
        /* 读不到就不打扰用户 */
      }
    })()
    return () => {
      alive = false
    }
  }, [])

  /**
   * 引导看完/跳过之后记两笔：
   *  · tourDone      —— 以后不再自动播引导
   *  · freshAskedAt  —— 别再问「要不要以全新状态开始」
   *
   * 第二个很容易漏：第一次打开时数据目录是空的，不会被判成「有旧数据」；
   * 但用过一次之后目录里就有东西了，第二次打开会被当成「重装」而弹出欢迎框。
   * 同一台机器同一次安装不该被问两遍，所以这里一并标记掉。
   */
  const finishTour = useCallback((): void => {
    setTourOn(false)
    void window.api.settings.set('tourDone', '1')
    void window.api.settings.set('freshAskedAt', new Date().toISOString())
  }, [])

  const replayTour = useCallback((): void => {
    setTab('browse')
    setTourOn(true)
  }, [])

  /**
   * 设置页点「重新观看引导」时派发这个事件。
   * 用事件而不是把 setTourOn 传下去，是因为引导的状态属于 App，
   * 设置页只是众多入口之一，不该为它加一层 prop 透传。
   */
  useEffect(() => {
    const onStart = (): void => replayTour()
    window.addEventListener('ds:start-tour', onStart)
    return () => window.removeEventListener('ds:start-tour', onStart)
  }, [replayTour])
  // 小窗点文件夹 → 主界面跳过去；n 递增保证同一路径也能再次触发
  const [goto, setGoto] = useState<{ path: string; n: number } | undefined>(undefined)
  const [query, setQuery] = useState('')
  const st = useIndexState()
  const { show, node } = useToast()
  useThemeSync()

  /**
   * 更新相关状态。
   *  - updateOpen：更新面板开合（关于已改为打开官网，不再复用这个面板）
   *  - updateResult：主进程返回的真实检查结果（available / latest / error）
   */
  const [updateOpen, setUpdateOpen] = useState(false)
  const [updateBusy, setUpdateBusy] = useState(false)
  const [updateResult, setUpdateResult] = useState<UpdateCheck | null>(null)
  const [updateInfo, setUpdateInfo] = useState<{ current: string; dir: string; url: string } | null>(null)

  const loadUpdateInfo = useCallback(async (): Promise<void> => {
    try {
      const r = (await window.api.update.info()) as {
        current: string
        dir: string
        url: string
        last: UpdateCheck | null
      }
      setUpdateInfo({ current: r.current, dir: r.dir, url: r.url })
      if (r.last) setUpdateResult(r.last)
    } catch {
      /* 读不到就显示占位，不影响主功能 */
    }
  }, [])

  useEffect(() => {
    void loadUpdateInfo()
  }, [loadUpdateInfo])

  const checkUpdate = useCallback(async (): Promise<void> => {
    setUpdateOpen(true)
    setUpdateBusy(true)
    try {
      const r = (await window.api.update.check(true)) as UpdateCheck
      setUpdateResult(r)
    } finally {
      setUpdateBusy(false)
    }
  }, [])

  /**
   * 启动后静默查一次（主进程 6 小时内不重复）。
   * 只有真的发现新版本才提示，查不到/连不上不打扰用户。
   */
  useEffect(() => {
    let alive = true
    const t = window.setTimeout(() => {
      void (async () => {
        try {
          const r = (await window.api.update.check(false)) as UpdateCheck
          if (alive && r.status === 'available') {
            setUpdateResult(r)
            show(`发现新版本 ${r.latest}，点左上角 DeskStation 查看`)
          }
        } catch {
          /* 静默失败：没网、没清单都算正常 */
        }
      })()
    }, 6000)
    return () => {
      alive = false
      window.clearTimeout(t)
    }
  }, [show])

  const runInstaller = useCallback(
    async (file: string): Promise<void> => {
      const r = (await window.api.update.install(file)) as { ok: boolean; error?: string }
      if (!r.ok) show(r.error ?? '打不开安装包')
      else show('已启动安装程序，按提示完成后重新打开即可')
    },
    [show],
  )

  const downloadUpdate = useCallback(
    async (url: string, version: string): Promise<void> => {
      show(`开始下载 ${version}…`)
      const r = (await window.api.update.download(url, version)) as { ok: boolean; file?: string; error?: string }
      if (r.ok && r.file) {
        setUpdateResult((prev) => (prev && prev.status === 'available' ? { ...prev, file: r.file as string } : prev))
        show('下载完成，可以点「运行安装包」')
      } else {
        show(r.error ?? '下载失败')
      }
    },
    [show],
  )

  const openUpdatesDir = useCallback(async (): Promise<void> => {
    const r = (await window.api.update.openDir()) as { ok: boolean; error?: string }
    if (!r.ok) show(r.error ?? '打不开文件夹')
  }, [show])

  useEffect(() => {
    if (query.trim()) setTab('browse')
  }, [query])

  useEffect(() => {
    // 减少动效同样用启动快照，避免首帧先播动画再被关掉
    document.documentElement.dataset['reduce'] = window.api.boot.reduceMotion ? '1' : '0'
  }, [])

  // 自动收纳发生时给一句不打扰的提示
  useEffect(() => {
    const off = window.api.organize.onAuto(({ moved }) => {
      show(`自动收纳了 ${moved} 个文件，可在「收纳」页还原`)
    })
    return off
  }, [show])

  // 从小窗跳过来：切到「浏览」并把路径交给 Browse
  useEffect(() => {
    const off = window.api.nav.onGoto(({ path }) => {
      setTab('browse')
      setGoto((g) => ({ path, n: (g?.n ?? 0) + 1 }))
    })
    return off
  }, [])

  const openFile = async (p: string): Promise<void> => {
    const r = await window.api.open(p)
    if (!r.ok) show(r.error ?? '打不开')
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: 'var(--bg)' }}>
      <header
        className="drag-region"
        style={{
          height: 44,
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          gap: 14,
          paddingLeft: 16,
          paddingRight: 150,
          borderBottom: '1px solid var(--stroke)',
          // 搜索框要绝对居中，所以这里当定位参照
          position: 'relative',
        }}
      >
        <BrandMenu
          version={updateInfo?.current ?? ''}
          onCheck={() => void checkUpdate()}
          onAbout={() => {
            // 「关于」不再弹更新面板（那是「检查更新」的职责），直接打开官网
            void window.api.site.open().then((r) => {
              if (!r.ok) show(r.error ?? '打不开官网')
            })
          }}
          onQuit={() => void window.api.quit()}
        />
        <span style={{ width: 1, height: 16, background: 'var(--stroke)', flexShrink: 0 }} />

        <nav
          data-tour="nav"
          className="no-drag"
          style={{ display: 'flex', height: '100%', flexShrink: 0 }}
        >
          {TABS.map((t) => {
            const active = tab === t.id
            return (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                aria-current={active ? 'page' : undefined}
                style={{
                  position: 'relative',
                  height: '100%',
                  fontSize: 12.5,
                  fontWeight: active ? 560 : 400,
                  padding: '0 12px',
                  borderRadius: 0,
                  color: active ? 'var(--text)' : 'var(--text-2)',
                  background: 'transparent',
                  transition: 'color var(--dur-fast) var(--ease)',
                }}
              >
                {t.label}
                {/* 选中态：压在下边框上的一条 2px 主色细线，比灰底块安静 */}
                {active && (
                  <span
                    aria-hidden="true"
                    style={{
                      position: 'absolute',
                      left: 10,
                      right: 10,
                      bottom: 0,
                      height: 2,
                      borderRadius: '2px 2px 0 0',
                      background: 'var(--accent)',
                    }}
                  />
                )}
              </button>
            )
          })}
        </nav>

        {/*
          搜索框绝对居中。
          原来是排在导航后面的一段 flex 流，左边有「桌面工作站 + 三个页签」，
          于是它整体被推到了偏左的位置（窗口 1280 宽时中心在 433，而窗口中心是 640）。
          改成相对顶栏做绝对定位、再用 translateX(-50%) 拉回自身一半宽度，
          这样无论左右两侧内容多宽，它都在窗口正中间。
        */}
        <input
          data-tour="search"
          className="no-drag field"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜文件、找软件…（3 个字以上更准）"
          style={{
            position: 'absolute',
            left: '50%',
            transform: 'translateX(-50%)',
            width: 340,
            maxWidth: 'calc(100% - 480px)',
            height: 28,
            fontSize: 12.5,
          }}
          spellCheck={false}
        />

        <div style={{ flex: 1 }} />

        <StatusPill phase={st.phase} seen={st.seen} total={st.total} error={st.error} />
        {/*
          新手引导入口不放在顶栏了：
          顶栏右侧已经有「已索引 N 项」徽章和刷新按钮，再加一个「?」会重叠
          （用户截图指出过）。引导入口统一放到「设置 → 关于与致谢」里，
          首次安装仍然会自动弹出。
        */}
      </header>

      <main style={{ flex: 1, minHeight: 0, position: 'relative', overflow: 'hidden' }}>
        <div key={tab} className="page-enter" style={{ height: '100%' }}>
          {tab === 'browse' && (
          <Browse query={query} onOpen={openFile} onToast={show} goto={goto} />
        )}
          {tab === 'organize' && <Organize onToast={show} />}
          {tab === 'settings' && <Settings onToast={show} />}
        </div>
      </main>

      {node}
      <UpdateDialog
        open={updateOpen}
        mode="update"
        busy={updateBusy}
        result={updateResult}
        info={updateInfo}
        onClose={() => setUpdateOpen(false)}
        onCheck={() => void checkUpdate()}
        onInstall={(f) => void runInstaller(f)}
        onDownload={(u, v) => void downloadUpdate(u, v)}
        onOpenDir={() => void openUpdatesDir()}
      />
      {firstRun && <Welcome info={firstRun} onClose={() => setFirstRun(null)} />}
      {tourOn && <Tour steps={TOUR_STEPS} onDone={finishTour} />}
    </div>
  )
}

function StatusPill({
  phase,
  seen,
  total,
  error,
}: {
  phase: string
  seen: number
  total: number
  error: string | null
}): JSX.Element {
  const map: Record<string, { text: string; color: string }> = {
    idle: { text: '索引未开始', color: 'var(--text-3)' },
    scanning: { text: `扫描中 ${seen.toLocaleString()}`, color: 'var(--warning)' },
    ready: { text: `已索引 ${total.toLocaleString()} 项`, color: 'var(--success)' },
    error: { text: `索引出错`, color: 'var(--danger)' },
  }
  const s = map[phase] ?? map['idle']!
  return (
    <span
      title={error ?? s.text}
      style={{
        fontSize: 11,
        color: s.color,
        border: '1px solid var(--stroke)',
        borderRadius: 999,
        padding: '3px 9px',
        whiteSpace: 'nowrap',
        flexShrink: 0,
      }}
    >
      {s.text}
    </span>
  )
}
