import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MoveRecord, OrganizeCandidate, OrganizeRules } from '../../shared/types'
import { DEFAULT_RULES } from '../../shared/types'
import ExtBadge from '../components/ExtBadge'
import FileIcon from '../components/FileIcon'
import { NewLocationDialog } from '../components/NewLocationDialog'
import { OrganizeCustomizeDialog } from '../components/OrganizeCustomizeDialog'
import {
  IconCheckAll,
  IconInbox,
  IconPlus,
  IconRefresh,
  IconSliders,
  IconSquare,
  IconSwap,
  IconUndo,
} from '../components/icons'
import type { ArchiveLocation } from '../api'
import { fmtDate, fmtSize, useFileIcons, seedIcons } from '../hooks'
import { docCategory, groupByCategory, CATEGORY_LABEL } from '../../shared/types'
import type { FileRow } from '../../shared/types'
import { Empty } from './Browse'

type Props = { onToast: (m: string) => void }

export default function Organize({ onToast }: Props): JSX.Element {
  const [cands, setCands] = useState<OrganizeCandidate[]>([])
  const [moves, setMoves] = useState<MoveRecord[]>([])
  const [undoAllArmed, setUndoAllArmed] = useState(false)
  const [undoAllBusy, setUndoAllBusy] = useState(false)
  const pendingMoves = moves.filter((m) => !m.undoneAt)
  const pendingCount = pendingMoves.length

  // 二次确认：5 秒内不再点就自动撤销，避免误触
  useEffect(() => {
    if (!undoAllArmed) return
    const t = setTimeout(() => setUndoAllArmed(false), 5000)
    return () => clearTimeout(t)
  }, [undoAllArmed])

  const doUndoAll = async (): Promise<void> => {
    if (!undoAllArmed) {
      setUndoAllArmed(true)
      return
    }
    setUndoAllArmed(false)
    setUndoAllBusy(true)
    try {
      // 只还原当前选中的位置：右栏列的就是这个位置的东西，作用域必须一致
      const r = await window.api.loc.undo(activeLoc)
      if (r.restored > 0) {
        onToast(`已还原 ${r.restored} 个文件`)
      }
      if (r.failed > 0) {
        const first = r.skipped[0]
        // 说明是「为什么跳过」，不要只丢一句英文错误码
        const why = (first?.reason ?? '').includes('EPERM')
          ? '原位置（公共桌面）没有写权限'
          : (first?.reason ?? '')
        onToast(`${r.restored} 个已还原，${r.failed} 个没还原：${first?.name ?? ''}　${why}`)
      }
      if (r.restored === 0 && r.failed === 0) {
        onToast('没有需要还原的记录')
      }
      await load()
    } catch (e) {
      onToast('还原失败：' + String(e).slice(0, 60))
    } finally {
      setUndoAllBusy(false)
    }
  }
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  /**
   * 上一次整理的结果，专为「哪些没搬成、为什么」留一条可回看的结果条。
   *
   * 只弹一个 toast 的问题：用户关掉之后，失败项在列表里跟没试过的一模一样，
   * 再也找不到是哪些文件。所以把 details 留在界面上。
   */
  const [lastResult, setLastResult] = useState<{
    blocked: number
    failed: number
    deferred: number
    items: { path: string; error?: string }[]
  } | null>(null)
  // 用户勾选要整理的条目（默认全选可整理的）：先选再整理，而不是整理完再还原
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [inbox, setInbox] = useState('')
  // 收纳位置：名称 + 来源文件夹 + 自己的收纳箱
  const [locs, setLocs] = useState<ArchiveLocation[]>([])
  const [activeLoc, setActiveLoc] = useState('')
  const [rules, setRules] = useState<OrganizeRules>(DEFAULT_RULES)
  const [rulesOpen, setRulesOpen] = useState(false)
  /**
   * 排序方式。
   * 注意：排序只在「同一类别内部」发生 —— 类别分组是前提，
   * 不能为了排序把文档和图片混在一起（用户明确要求先分类再排序）。
   */
  const [sortKey, setSortKey] = useState<'name' | 'mtime' | 'size' | 'type'>('name')
  const [sortDesc, setSortDesc] = useState(false)
  const sortLoaded = useRef(false)

  // 读上次的排序方式
  useEffect(() => {
    void window.api.settings.get().then((s) => {
      const raw = (s as { organizeSort?: string }).organizeSort
      if (!raw) {
        sortLoaded.current = true
        return
      }
      const [k, dir] = raw.split(':')
      if (k && ['name', 'mtime', 'size', 'type'].includes(k)) {
        setSortKey(k as 'name' | 'mtime' | 'size' | 'type')
      }
      setSortDesc(dir === 'desc')
      sortLoaded.current = true
    })
  }, [])

  /**
   * 记住排序方式。
   * 必须等「读完」再允许写，而且只在用户主动改过之后写：
   * 否则读取还没回来时，这个 effect 会先用默认值写一次，
   * 把上次的选择覆盖掉（表现就是「重启后排序没记住」）。
   */
  const sortTouched = useRef(false)
  useEffect(() => {
    if (!sortTouched.current) return
    void window.api.settings.set('organizeSort', sortKey + (sortDesc ? ':desc' : ':asc'))
  }, [sortKey, sortDesc])
  // 自定义整理范围（二级界面）：整类排除 + 逐项「永不整理」
  const [customOpen, setCustomOpen] = useState(false)
  const [prefDisabled, setPrefDisabled] = useState<string[]>([])
  const [prefExcluded, setPrefExcluded] = useState<string[]>([])
  const [newOpen, setNewOpen] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    /**
     * 只有「切换了收纳位置」才清空勾选/列表/账本。
     *
     * 这里原来是无条件清空 —— 而 load() 会被「任何桌面文件变动(fs.onChange)」、
     * 手动刷新、规则变更调用，于是用户勾上的项过一会就被清掉，
     * 表现为「勾选了却整理不了、已勾选一直是 0」。
     */
    const locChanged = lastLocRef.current !== '' && lastLocRef.current !== activeLoc
    lastLocRef.current = activeLoc
    if (locChanged) {
      setSelected(new Set())
      setCands([])
      setMoves([])
    }
    try {
      const [list, m, r] = await Promise.all([
        window.api.loc.list(),
        window.api.loc.moves(activeLoc || 'desktop'),
        window.api.organize.getRules(),
      ])
      setLocs(list)
      setInbox(list.find((x) => x.id === 'desktop')?.inbox ?? '')
      setRules({ ...DEFAULT_RULES, ...r })
      const target = list.some((x) => x.id === activeLoc) ? activeLoc : (list[0]?.id ?? 'desktop')
      setActiveLoc(target)
      setCands(await window.api.loc.candidates(target))
      const pr = await window.api.loc.prefs(target)
      setPrefDisabled(pr.disabledCategories)
      setPrefExcluded(pr.excluded)
      setMoves(m)
    } finally {
      setLoading(false)
    }
    // 候选变了：默认勾上所有「可整理」的，用户想留哪个就取消勾选
  }, [activeLoc])

  /**
   * 位置被删除/新增/重命名时（可能发生在浏览页的右键菜单里），
   * 本页必须跟着走：当前选中的位置没了就切回默认，并清空旧内容。
   */
  useEffect(() => {
    const off = window.api.loc.onChanged(() => {
      void (async () => {
        const list = await window.api.loc.list()
        setLocs(list)
        const stillThere = list.some((x) => x.id === activeLoc)
        if (!stillThere) {
          const fallback = list[0]?.id ?? 'desktop'
          setSelected(new Set())
          setCands([])
          setMoves([])
          setActiveLoc(fallback)
          setCands(await window.api.loc.candidates(fallback))
          setMoves(await window.api.loc.moves(fallback))
        } else {
          await load()
        }
      })()
    })
    return off
  }, [activeLoc, load])

  /**
   * 磁盘/账本有变化就重新读一次（主进程整理完会广播）。
   * 这样不管是本页点的整理、还是别的窗口/别处触发的整理，
   * 右栏「已收纳」和左栏清单都会立刻跟上，不会停在旧数据上。
   */
  useEffect(() => {
    const off = window.api.fs.onChange(() => {
      void load()
    })
    return off
  }, [load])

  /**
  /**
   * 勾选状态维护（这块反复出过问题，现在只保留一条规则：**从不自动勾选**）。
   *
   * 历史教训：
   *  · 最早「默认全选」，用户一点「整理勾选的」就把整个桌面搬空 —— 出过事
   *  · 后来改成「首次不勾、新出现的自动勾」，结果位置没变也被判成「首次」，
   *    用户勾上以后过一会就被清空，表现是「勾选了却整理不了、已勾选一直是 0」
   *
   * 现在：勾选**完全由用户决定**，程序只在两种情况下动它：
   *  1 切换收纳位置 → 清空（换了地方，之前的勾选没意义）
   *  2 某项已经不在清单里 → 剔除（文件被移走或删了，留着会让计数虚高）
   * 新出现的文件默认**不勾**，想整理就自己勾或点「全选」。
   */
  // 记住上一次加载用的位置：只有真的换了位置才清空勾选
  const lastLocRef = useRef<string>('')

  useEffect(() => {
    if (cands.length === 0) return
    const alive = new Set(cands.map((c) => c.path))
    setSelected((prev) => {
      // 只剔除消失的，不添加任何东西
      const next = new Set<string>()
      let dropped = false
      for (const p of prev) {
        if (alive.has(p)) next.add(p)
        else dropped = true
      }
      return dropped ? next : prev
    })
  }, [cands])

  useEffect(() => {
    void load()
  }, [load])

  /**
   * 自动对账：用户可能在资源管理器里自己把文件搬回去了、或者删了。
   * 切回窗口 / 每隔几秒重新读一次账本，界面就不会一直挂「待还原」。
   */
  useEffect(() => {
    let alive = true
    const sync = async (): Promise<void> => {
      if (!alive) return
      try {
        const [m, c] = await Promise.all([
          window.api.loc.moves(activeLoc || 'desktop'),
          window.api.loc.candidates(activeLoc || 'desktop'),
        ])
        if (!alive) return
        setMoves(m)
        setCands(c)
      } catch {
        /* 忽略：下一次再试 */
      }
    }
    const onFocus = (): void => void sync()
    window.addEventListener('focus', onFocus)
    // 应用内切页回来时也刷一次
    const timer = window.setInterval(() => void sync(), 6000)
    return () => {
      alive = false
      window.removeEventListener('focus', onFocus)
      window.clearInterval(timer)
    }
  }, [activeLoc])

  const movable = cands.filter((c) => (c.decision === 'move' || c.decision === 'hide'))
  const candIcons = useFileIcons(cands.slice(0, 120).map((c) => c.path), 'normal')

  const [apps, setApps] = useState<FileRow[]>([])
  const [appIcons, setAppIcons] = useState<Record<string, string>>({})

  useEffect(() => {
    let alive = true
    void window.api.apps.list().then((res) => {
      if (!alive) return
      seedIcons(res.icons)
      setApps(res.apps)
      setAppIcons(res.icons)
    })
    return () => {
      alive = false
    }
  }, [])

  /**
   * 类别分组 + 组内排序。
   * 分组是前提（文档/图片/视频…各自成组），排序只在每组内部生效：
   * 这样「按修改时间排」不会把文档和图片混在一起。
   */
  const groups = useMemo(() => {
    const gs = groupByCategory(cands)
    const cmp = (a: OrganizeCandidate, b: OrganizeCandidate): number => {
      let r = 0
      if (sortKey === 'name') {
        r = a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true })
      } else if (sortKey === 'mtime') {
        r = (a.mtime ?? 0) - (b.mtime ?? 0)
      } else if (sortKey === 'size') {
        r = (a.size ?? 0) - (b.size ?? 0)
      } else {
        // 按类型：先比扩展名，同扩展名再比名字
        r = a.ext.localeCompare(b.ext) || a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true })
      }
      return sortDesc ? -r : r
    }
    return gs.map((g) => ({ ...g, items: [...g.items].sort(cmp) }))
  }, [cands, sortKey, sortDesc])

  const picked = cands.filter((c) => selected.has(c.path))

  const doApply = async (retryPaths?: string[]): Promise<void> => {
    // retryPaths：结果条上的「只重试这些」按钮直接指定要搬的文件
    const targets = retryPaths ?? picked.map((c) => c.path)
    if (targets.length === 0) {
      onToast('还没有勾选任何要整理的项目')
      return
    }
    setBusy(true)
    try {
      const r = await window.api.loc.organize(activeLoc, targets)
      const blocked = (r as { blockedReason?: string }).blockedReason
      // 失败要说清「几个、为什么」，只报一个数字用户没法自己解决
      const nBlocked = (r as { blocked?: number }).blocked ?? 0
      const nDeferred = (r as { deferred?: number }).deferred ?? 0
      const reasons = (r as { reasons?: { reason: string; hint: string }[] }).reasons ?? []
      const top = reasons[0]
      const why = top ? `${top.reason}${top.hint ? `，${top.hint}` : ''}` : ''
      const parts: string[] = []
      if (r.moved > 0) parts.push(`收纳了 ${r.moved} 个`)
      if (nBlocked > 0) parts.push(`${nBlocked} 个正在使用或没权限，先跳过了`)
      if (r.failed > 0) parts.push(`${r.failed} 个没成功`)
      if (nDeferred > 0) parts.push(`还有 ${nDeferred} 个下次再搬`)
      onToast(
        blocked
          ? blocked
          : parts.length > 0
            ? parts.join('，') + (why && (nBlocked > 0 || r.failed > 0) ? `（${why}）` : '')
            : '一个都没搬动',
      )
      setLastResult({
        blocked: nBlocked,
        failed: r.failed,
        deferred: nDeferred,
        items: (r.details ?? []).filter((d) => !d.ok),
      })
      await load()
    } finally {
      setBusy(false)
    }
  }

  const doUndo = async (id: number): Promise<void> => {
    const r = await window.api.organize.undo(id)
    const extra = (r as { error?: string }).error
    // 写回原位置失败时会被兜底放到「你的桌面」，也要如实告诉用户放哪了
    onToast(r.ok ? (extra ?? '已还原到桌面') : (extra ?? '还原失败'))
    await load()
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      {/* 收纳位置：每个位置 = 名称 + 来源文件夹 + 自己的收纳箱 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '9px 14px',
          borderBottom: '1px solid var(--stroke)',
          flexWrap: 'wrap',
          flexShrink: 0,
        }}
      >
        <strong style={{ fontSize: 12.5 }}>收纳位置</strong>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {locs.map((l) => {
            const active = l.id === activeLoc
            return (
              <button
                key={l.id}
                className="tab"
                data-on={active ? '1' : '0'}
                onClick={() => setActiveLoc(l.id)}
                title={'来源：' + l.source + '\n收纳箱：' + l.inbox}
                style={active ? undefined : { color: 'var(--text-2)' }}
              >
                {/* 蓝色高亮的那个才是「当前正在被修改」的工作区 */}
                {active && (
                  <span
                    aria-hidden
                    style={{
                      display: 'inline-block',
                      width: 5,
                      height: 5,
                      borderRadius: 999,
                      background: 'currentColor',
                      marginRight: 6,
                      verticalAlign: 'middle',
                      opacity: 0.9,
                    }}
                  />
                )}
                {l.name}
              </button>
            )
          })}
          <button className="btn btn--ghost btn--sm" onClick={() => setNewOpen(true)}>
            <IconPlus size={14} className="icon icon--sm" />
            新建收纳位置
          </button>
        </div>
        <div style={{ flex: 1 }} />
        <button
          className="btn btn--sm"
          onClick={() => setCustomOpen(true)}
          title="选择哪些类别/文件可以整理，哪些永远不动"
        >
          <IconSliders size={14} className="icon icon--sm" />
          自定义范围
        </button>
        <button className="btn btn--sm" onClick={() => setRulesOpen((v) => !v)} title="快捷方式/文件夹/程序 三类总开关">
          <IconSliders size={14} className="icon icon--sm" />
          {rulesOpen ? '收起规则' : '整理规则'}
        </button>
      </div>


      {/* 整理规则面板（从设置搬过来，就近调整，不用来回跑设置页） */}
      {rulesOpen && (
        <div
          style={{
            padding: '10px 14px',
            borderBottom: '1px solid var(--stroke)',
            background: 'var(--bg-sub)',
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))',
            gap: '10px 18px',
            flexShrink: 0,
          }}
        >
          {(
            [
              ['文件夹也整理', 'organizeFolders', '关掉后文件夹留在原处'],
              ['快捷方式也整理', 'organizeShortcuts', '.lnk/.url 收进软件/游戏栏'],
              ['程序文件也整理', 'organizePrograms', '.exe/.msi 等'],
            ] as [string, 'organizeFolders' | 'organizeShortcuts' | 'organizePrograms', string][]
          ).map(([label, key, hint]) => (
            <label
              key={key}
              style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}
              title={hint}
            >
              <input
                type="checkbox"
                checked={!!rules[key]}
                onChange={async (e) => {
                  const next = { ...rules, [key]: e.target.checked } as OrganizeRules
                  setRules(next)
                  await window.api.organize.setRules(next)
                  await load()
                }}
              />
              <span>{label}</span>
            </label>
          ))}

          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
            <span style={{ color: 'var(--text-2)', whiteSpace: 'nowrap' }}>不整理的文件夹</span>
            <button
              className="btn"
              onClick={async () => {
                const dir = await window.api.pickFolder()
                if (!dir) return
                const next = { ...rules, excludeDirs: [...rules.excludeDirs, dir] }
                setRules(next)
                await window.api.organize.setRules(next)
                await load()
              }}
            >
              ＋ 浏览添加
            </button>
            <span style={{ color: 'var(--text-3)', fontSize: 11 }}>{rules.excludeDirs.length} 个</span>
          </label>

          {rules.excludeDirs.map((dir, i) => (
            <div
              key={dir}
              style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--text-2)' }}
              title={dir}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                🚫 {dir}
              </span>
              <button
                className="btn"
                style={{ padding: '0 6px' }}
                onClick={async () => {
                  const next = { ...rules, excludeDirs: rules.excludeDirs.filter((_, k) => k !== i) }
                  setRules(next)
                  await window.api.organize.setRules(next)
                  await load()
                }}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
      {/* 左：当前区域清单 */}
      <section
        style={{
          flex: 1,
          minWidth: 0,
          display: 'flex',
          flexDirection: 'column',
          borderRight: '1px solid var(--stroke)',
        }}
      >
        {/*
          顶栏布局：分两段，窄了就整体换行。

          原来是一条 flex 单行，把所有东西（标题、计数、方向提示、排序、
          全选/全不选/反选/刷新、整理按钮）都挤在一行。
          窗口一窄就全糊在一起：标题被拆成两行、计数换行、
          提示被截成「勾选 → 整…」，非常难看。

          现在：
            · 左边一组只放「标题 + 计数」，不参与挤压
            · 右边一组放所有操作，flexWrap 允许整体掉到第二行
            · 去掉那句「勾选 → 整理」提示 —— 主按钮已经写着「整理勾选的 N 个」，
              留着只是占地方、还会被截断
        */}
        <header
          data-tour="organize-toolbar"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 8,
            rowGap: 8,
            padding: '10px 14px',
            borderBottom: '1px solid var(--stroke)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0, flex: '0 1 auto' }}>
            <strong className="panel-title" style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>
              {(locs.find((l) => l.id === activeLoc)?.name ?? '桌面') + ' 里现在有什么'}
            </strong>
            <span className="panel-count" style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>
              共 {cands.length} 项 · 已勾选 {picked.length} 项
            </span>
          </div>

          {/* 操作区：窄了整体换到下一行，而不是把每个按钮压扁 */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              flexWrap: 'wrap',
              rowGap: 6,
              marginLeft: 'auto',
              justifyContent: 'flex-end',
            }}
          >
            {/* 排序：只在每个类别内部生效，类别分组不会被拆开 */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
              <span style={{ fontSize: 11, color: 'var(--text-3)', whiteSpace: 'nowrap' }}>排序</span>
              <select
                className="field"
                value={sortKey + (sortDesc ? ':desc' : ':asc')}
                onChange={(e) => {
                  const [k, dir] = e.target.value.split(':')
                  sortTouched.current = true
                  setSortKey(k as 'name' | 'mtime' | 'size' | 'type')
                  setSortDesc(dir === 'desc')
                }}
                aria-label="排序方式"
                style={{ fontSize: 11.5, padding: '3px 6px', width: 126 }}
              >
                <option value="name:asc">名称 A → Z</option>
                <option value="name:desc">名称 Z → A</option>
                <option value="mtime:desc">修改时间 新 → 旧</option>
                <option value="mtime:asc">修改时间 旧 → 新</option>
                <option value="size:desc">大小 大 → 小</option>
                <option value="size:asc">大小 小 → 大</option>
                <option value="type:asc">类型</option>
              </select>
            </div>

            {/* 勾选相关：四个按钮绑在一起换行，不会拆散 */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
              <button
                className="btn btn--sm"
                onClick={() => setSelected(new Set(cands.filter((c) => (c.decision === 'move' || c.decision === 'hide')).map((c) => c.path)))}
                disabled={busy || loading}
                title="勾选所有可整理的项目"
              >
                <IconCheckAll size={14} className="icon icon--sm" />
                全选
              </button>
              <button
                className="btn btn--sm"
                onClick={() => setSelected(new Set())}
                disabled={busy || loading || picked.length === 0}
                title="一个都不勾"
              >
                <IconSquare size={14} className="icon icon--sm" />
                全不选
              </button>
              <button
                className="btn btn--sm"
                onClick={() => {
                  const all = cands.map((c) => c.path)
                  const cur = new Set(selected)
                  setSelected(cur.size === all.length ? new Set() : new Set(all))
                }}
                disabled={busy || loading || cands.length === 0}
                title="把勾选状态反过来（保留的也能勾上一起整理）"
              >
                <IconSwap size={14} className="icon icon--sm" />
                反选
              </button>
              <button
                className="btn btn--sm btn--icon"
                onClick={() => void load()}
                disabled={busy || loading}
                title="重新检查"
              >
                <IconRefresh size={14} className="icon icon--sm" />
              </button>
            </div>

            <button
              className="btn btn--primary"
              onClick={() => void doApply()}
              disabled={busy || picked.length === 0}
              style={{ flexShrink: 0, whiteSpace: 'nowrap' }}
            >
              {busy ? '正在搬…' : `整理勾选的 ${picked.length} 个`}
            </button>
          </div>
        </header>

        {lastResult && (lastResult.items.length > 0 || lastResult.deferred > 0) ? (
          <div
            style={{
              margin: '0 8px 8px',
              padding: '8px 10px',
              borderRadius: 10,
              border: '1px solid var(--line)',
              background: 'var(--surface-2)',
              flexShrink: 0,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 12.5, fontWeight: 600 }}>
                上次整理：{lastResult.blocked + lastResult.failed} 个没搬走
                {lastResult.deferred > 0 ? `，还有 ${lastResult.deferred} 个下次再搬` : ''}
              </span>
              {lastResult.items.length > 0 ? (
                <button
                  className="btn btn--sm"
                  onClick={() => void doApply(lastResult.items.map((x) => x.path))}
                  disabled={busy}
                  title="关掉占用的程序之后再点这里"
                >
                  只重试这些
                </button>
              ) : null}
              <button className="btn btn--sm" onClick={() => setLastResult(null)}>
                知道了
              </button>
            </div>
            {lastResult.items.length > 0 ? (
              <div style={{ marginTop: 6, display: 'grid', gap: 2 }}>
                {lastResult.items.slice(0, 6).map((it) => (
                  <div
                    key={it.path}
                    style={{ fontSize: 11.5, color: 'var(--text-2)', display: 'flex', gap: 6 }}
                  >
                    <span style={{ flexShrink: 0, maxWidth: '55%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {it.path.split(/[\\/]/).pop()}
                    </span>
                    <span style={{ color: 'var(--text-3)' }}>{it.error}</span>
                  </div>
                ))}
                {lastResult.items.length > 6 ? (
                  <div style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
                    另有 {lastResult.items.length - 6} 个，原因相同
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        <div style={{ flex: 1, overflowY: 'auto', padding: 8 }}>
          {loading && <div style={{ padding: 24, color: 'var(--text-2)', fontSize: 12.5 }}>正在读取…</div>}

          {!loading && cands.length === 0 && (
            <Empty title="这里没有东西" desc="这个文件夹是空的，没什么可整理的。" />
          )}

          {!loading &&
            groups.map((grp) => (
              <div key={grp.category} data-group={grp.category}>
                {/* 分组标题：类别是前提，排序只在组内生效 */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '8px 8px 4px',
                    fontSize: 11.5,
                    fontWeight: 600,
                    color: 'var(--text-2)',
                  }}
                >
                  <span>{grp.label}</span>
                  <span style={{ color: 'var(--text-3)', fontWeight: 400 }}>
                    {grp.items.length}
                  </span>
                  <div style={{ flex: 1, height: 1, background: 'var(--stroke)' }} />
                  <button
                    className="btn btn--sm btn--ghost"
                    onClick={() => {
                      const movable = grp.items.filter((c) => (c.decision === 'move' || c.decision === 'hide')).map((c) => c.path)
                      const allOn = movable.length > 0 && movable.every((p) => selected.has(p))
                      setSelected((prev) => {
                        const next = new Set(prev)
                        for (const p of movable) {
                          if (allOn) next.delete(p)
                          else next.add(p)
                        }
                        return next
                      })
                    }}
                    title={grp.label + ' 整组勾选/取消'}
                    style={{ fontSize: 10.5 }}
                  >
                    {grp.items.filter((c) => (c.decision === 'move' || c.decision === 'hide')).every((c) => selected.has(c.path)) &&
                    grp.items.some((c) => (c.decision === 'move' || c.decision === 'hide'))
                      ? '整组取消'
                      : '整组勾选'}
                  </button>
                </div>

                {grp.items.map((c) => {
                  const canMove = (c.decision === 'move' || c.decision === 'hide')
                  const on = selected.has(c.path)
                  return (
                    <div
                      key={c.path}
                      className="org-row"
                      data-on={on ? '1' : '0'}
                      data-off={on ? '0' : '1'}
                      data-can={canMove ? '1' : '0'}
                      data-group={grp.category}
                      style={canMove ? undefined : { opacity: 0.55, cursor: 'default' }}
                      onClick={() => {
                        // 标为「保留」的项（本程序自己的文件等）不允许勾选
                        if (!canMove) return
                        setSelected((prev) => {
                          const next = new Set(prev)
                          if (next.has(c.path)) next.delete(c.path)
                          else next.add(c.path)
                          return next
                        })
                      }}
                      title={c.path}
                    >
                      <input
                        type="checkbox"
                        className="check"
                        checked={on}
                        disabled={!canMove}
                        readOnly
                        aria-label={'选择 ' + c.name}
                      />
                      <FileIcon
                        url={candIcons[c.path]}
                        ext={c.ext}
                        isDir={c.isDir}
                        size={22}
                        path={c.path}
                      />
                      <div style={{ minWidth: 0 }}>
                        <div className="org-name">{c.name}</div>
                        <div className="org-meta">
                          {c.reason}
                          {(sortKey === 'mtime' || sortKey === 'size') && (
                            <span style={{ color: 'var(--text-3)' }}>
                              {' · '}
                              {sortKey === 'mtime'
                                ? new Date(c.mtime).toLocaleString('zh-CN', {
                                    month: 'numeric',
                                    day: 'numeric',
                                    hour: '2-digit',
                                    minute: '2-digit',
                                  })
                                : fmtSize(c.size)}
                            </span>
                          )}
                        </div>
                      </div>
                      <span className={'pill' + (on ? ' pill--on' : canMove ? '' : ' pill--muted')}>
                        {on ? '整理' : canMove ? '可整理' : '保留'}
                      </span>
                    </div>
                  )
                })}
              </div>
            ))}
        </div>

        <footer
          style={{
            padding: '8px 14px',
            borderTop: '1px solid var(--stroke)',
            fontSize: 11,
            color: 'var(--text-3)',
          }}
        >
          收纳箱：<span className="mono">{inbox || '—'}</span>
        </footer>
      </section>

      {/* 右：账本 */}
      <section style={{ width: 380, flexShrink: 0, display: 'flex', flexDirection: 'column' }}>
        <header
          style={{
            padding: '10px 14px',
            borderBottom: '1px solid var(--stroke)',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <strong style={{ fontSize: 13, whiteSpace: 'nowrap', flexShrink: 0 }}>已收纳</strong>
          <span style={{ fontSize: 11.5, color: 'var(--text-3)', whiteSpace: 'nowrap', flexShrink: 0 }}>
            {pendingCount} 个
          </span>
          <span
            style={{
              fontSize: 11,
              color: 'var(--text-3)',
              whiteSpace: 'nowrap',
              flexShrink: 0,
              display: 'none',
            }}
          >
            点「还原」搬回原位置
          </span>
          <div style={{ flex: 1 }} />
          {pendingCount > 0 && (
            <button
              className="btn"
              style={undoAllArmed ? { borderColor: 'var(--danger)', color: 'var(--danger)' } : undefined}
              disabled={undoAllBusy}
              title="把账本里所有还没还原的记录一次性搬回原处；不会覆盖原位置已有的同名文件"
              onClick={() => void doUndoAll()}
            >
              {undoAllBusy
                ? '正在还原…'
                : undoAllArmed
                  ? `再点一次确认还原 ${pendingCount} 个`
                  : `全部还原（${pendingCount}）`}
            </button>
          )}
        </header>
        <div style={{ padding: '6px 14px', fontSize: 11, color: 'var(--text-3)' }}>
          点每条的「还原」就搬回原位置，或点右上「全部还原」
        </div>
        <div style={{ flex: 1, overflowY: 'auto', padding: 8 }}>
          {/*
            * 只列「还没还原」的记录。
            *
            * 之前把 undoneAt 有值的也渲染了（灰掉 + 按钮禁用），结果标题写着
            * 「已收纳 0 个」而下面挂着一长串「已还原」的条目 ——
            * 用户看到的就是「数字和列表对不上，而且删不掉、关不掉」。
            * 已还原的记录没有任何可操作价值，直接从界面移除。
            */}
          {pendingMoves.length === 0 && (
            <div style={{ padding: 20, fontSize: 12.5, color: 'var(--text-2)', lineHeight: 1.7 }}>
              还没有搬过任何文件。左边的清单里，凡是标「将收纳」的都能搬，标「保留」的不会被碰。
            </div>
          )}
          {pendingMoves.map((m) => (
            <div
              key={m.id}
              style={{
                padding: '8px 10px',
                borderRadius: 8,
                marginBottom: 4,
                background: m.undoneAt ? 'transparent' : 'var(--bg-sub)',
                opacity: m.undoneAt ? 0.55 : 1,
              }}
            >
              <div style={{ fontSize: 12.5, wordBreak: 'break-all' }}>{m.name}</div>
              <div style={{ fontSize: 10.5, color: 'var(--text-3)', marginTop: 3 }}>
                {fmtDate(m.createdAt)} · {fmtSize(m.size)}
                {m.undoneAt ? ' · 已还原' : ''}
              </div>
              <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                <button
                  className="btn"
                  style={{ height: 24, fontSize: 11.5, padding: '0 9px' }}
                  disabled={!!m.undoneAt}
                  onClick={() => void doUndo(m.id)}
                >
                  还原
                </button>
                <button
                  className="btn"
                  style={{ height: 24, fontSize: 11.5, padding: '0 9px' }}
                  onClick={() => void window.api.reveal(m.dstPath)}
                >
                  在收纳箱中显示
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>
      </div>
      <OrganizeCustomizeDialog
        open={customOpen}
        cands={cands}
        initialDisabled={prefDisabled}
        initialExcluded={prefExcluded}
        onCancel={() => setCustomOpen(false)}
        onSave={async (p) => {
          setCustomOpen(false)
          const r = await window.api.loc.setPrefs(activeLoc, p)
          if (r.ok) {
            setPrefDisabled(r.disabledCategories)
            setPrefExcluded(r.excluded)
            setCands(await window.api.loc.candidates(activeLoc))
            setSelected(new Set())
            onToast('已保存自定义范围：' + r.disabledCategories.length + ' 类不整理、' + r.excluded.length + ' 项永不整理')
          } else {
            onToast('保存失败')
          }
        }}
      />

      <NewLocationDialog
        open={newOpen}
        source=""
        onCancel={() => setNewOpen(false)}
        onConfirm={async (name, inbox, source) => {
          setNewOpen(false)
          const r = await window.api.loc.add(name, source, inbox)
          if (!r.ok) {
            onToast(r.error ?? '创建失败')
            return
          }
          const list = await window.api.loc.list()
          setLocs(list)
          if (r.id) setActiveLoc(r.id)
          await load()
          onToast('已创建「' + name + '」')
        }}
      />
    </div>
  )
}
