import { useEffect, useState } from 'react'
import type { OrganizeRules } from '../../shared/types'
import { DEFAULT_RULES } from '../../shared/types'
import type { AppSettings, IndexScope } from '../../shared/types'
import type { IndexState } from '../../shared/types'
import { fmtSize, useIndexState } from '../hooks'

type Props = { onToast: (m: string) => void }

type SectionId = 'appearance' | 'index' | 'organize' | 'storage' | 'about'

const THEMES: { id: 'light' | 'dark' | 'system'; label: string }[] = [
  { id: 'light', label: '浅色' },
  { id: 'dark', label: '深色' },
  { id: 'system', label: '跟随系统' },
]

/** 反馈邮箱：所有用户的意见都汇到这里 */
const FEEDBACK_EMAIL = 'feedback@example.com'

const SECTIONS: { id: SectionId; label: string; desc: string }[] = [
  { id: 'appearance', label: '外观', desc: '主题、动效' },
  { id: 'index', label: '索引', desc: '范围、速度、监测' },
  { id: 'organize', label: '收纳', desc: '影子 / 自动' },
  { id: 'storage', label: '存储与卸载', desc: '你的文件在哪' },
  { id: 'about', label: '关于与致谢', desc: '反馈、致谢、恢复默认' },
]

/** 数据没读完时给个占位，避免布局跳动 */
const EMPTY_STATS = { rows: 0, fts: 0, dirs: 0, lastScanMs: 0, lastScanMode: '', cores: 0 }

export default function Settings({ onToast }: Props): JSX.Element {
  const [s, setS] = useState<AppSettings | null>(null)
  const [paths, setPaths] = useState<{ desktop: string; dataDir: string; inbox: string } | null>(null)
  const [rules, setRules] = useState<OrganizeRules>(DEFAULT_RULES)
  const [inboxes, setInboxes] = useState<{ id: string; name: string; path: string }[]>([])
  const [activeId, setActiveId] = useState('')
  // 版本号从主进程读（app.getVersion），与安装包一致，不在界面里硬编码
  const [appVersion, setAppVersion] = useState('')

  /** 重新读收纳箱列表（新建/切换/改名/移除之后都要刷） */
  const reloadInboxes = async (): Promise<void> => {
    const st = await window.api.inbox.list()
    setInboxes(st.list)
    setActiveId(st.activeId)
    void window.api.paths().then(setPaths)
  }

  /** 保存整理规则：先更新界面，再写库 */
  const saveRules = async (next: OrganizeRules): Promise<void> => {
    setRules(next)
    await window.api.organize.setRules(next)
  }
  const [count, setCount] = useState<number>(0)
  const [stats, setStats] = useState<typeof EMPTY_STATS | null>(null)
  const [section, setSection] = useState<SectionId>(() => {
    const saved = localStorage.getItem('settingsTab')
    return (SECTIONS.some((x) => x.id === saved) ? saved : 'appearance') as SectionId
  })
  const st: IndexState = useIndexState()

  const load = async (): Promise<void> => {
    const [settings, p, c, s2] = await Promise.all([
      window.api.settings.get(),
      window.api.paths(),
      window.api.index.count(),
      window.api.index.stats(),
    ])
    setS(settings)
    setPaths(p)
    setCount(c)
    setStats(s2)
    // 整理规则与收纳箱列表（多收纳箱 + 不整理文件夹）
    const r = await window.api.organize.getRules()
    setRules({ ...DEFAULT_RULES, ...r })
    await reloadInboxes()
    void window.api.version().then((v) => setAppVersion(v.version))
  }

  useEffect(() => {
    void load()
  }, [])

  useEffect(() => {
    void window.api.index.count().then(setCount)
    if (st.phase === 'ready') void window.api.index.stats().then(setStats)
  }, [st.phase, st.seen])

  const goto = (id: SectionId): void => {
    setSection(id)
    localStorage.setItem('settingsTab', id)
  }

  const setTheme = async (v: 'light' | 'dark' | 'system'): Promise<void> => {
    await window.api.theme.set(v)
    setS((old) => (old ? { ...old, theme: v } : old))
    onToast(`主题：${THEMES.find((t) => t.id === v)?.label}`)
  }

  if (!s) {
    return (
      <div style={{ height: '100%', display: 'flex' }}>
        <aside style={{ width: 210, borderRight: '1px solid var(--stroke)' }} />
        <div style={{ padding: 24, color: 'var(--text-2)' }}>读取设置…</div>
      </div>
    )
  }

  return (
    <div style={{ display: 'flex', height: '100%', minHeight: 0 }}>
      {/* 左：分类导航 */}
      <aside
        style={{
          width: 210,
          flexShrink: 0,
          borderRight: '1px solid var(--stroke)',
          padding: '10px 8px',
          overflowY: 'auto',
        }}
      >
        <div style={{ fontSize: 11, color: 'var(--text-3)', padding: '4px 8px 8px', letterSpacing: 0.4 }}>
          设置
        </div>
        {SECTIONS.map((sec) => {
          const active = section === sec.id
          return (
            <button
              key={sec.id}
              onClick={() => goto(sec.id)}
              aria-current={active ? 'page' : undefined}
              style={{
                display: 'block',
                width: '100%',
                textAlign: 'left',
                padding: '8px 10px',
                borderRadius: 7,
                marginBottom: 2,
                color: active ? 'var(--text)' : 'var(--text-2)',
                background: active ? 'var(--bg-active)' : 'transparent',
                transition: 'background-color var(--dur-fast) var(--ease)',
              }}
            >
              <div style={{ fontSize: 12.5, fontWeight: active ? 500 : 400 }}>{sec.label}</div>
              <div style={{ fontSize: 10.5, color: 'var(--text-3)', marginTop: 1 }}>{sec.desc}</div>
            </button>
          )
        })}
      </aside>

      {/* 右：内容 */}
      <section className="scroll-area" style={{ flex: 1, minWidth: 0, padding: '4px 20px 28px' }}>
        <div key={section} className="page-enter">
          {section === 'appearance' && (
            <>
              <Head title="外观" desc="纯白 / 纯黑，切换立即生效，不需要重启" />
              <Group>
                <Row label="主题" desc="跟随系统时会随 Windows 深浅色自动切换">
                  <Segmented
                    value={s.theme}
                    options={THEMES}
                    onChange={(v) => void setTheme(v as 'light' | 'dark' | 'system')}
                  />
                </Row>
                <Row label="减少动效" desc="关掉所有过渡动画，适合对闪烁敏感的眼睛">
                  <Toggle
                    on={s.reduceMotion}
                    onChange={async (v) => {
                      await window.api.settings.set('reduceMotion', v)
                      document.documentElement.dataset['reduce'] = v ? '1' : '0'
                      setS({ ...s, reduceMotion: v })
                    }}
                  />
                </Row>
                <Row
                  label="桌面小窗"
                  desc="常驻在屏幕右侧的小面板：搜文件、看最近动过、打开常用软件。Ctrl+Shift+D 随时显隐"
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <button
                      className="btn"
                      onClick={async () => {
                        await window.api.settings.set('miniResetPos', true)
                        onToast('小窗位置已复位到右侧中部')
                      }}
                      title="把被拖到屏幕外的小窗拉回默认位置"
                    >
                      位置复位
                    </button>
                    <Toggle
                      on={s.miniEnabled}
                      onChange={async (v) => {
                        await window.api.settings.set('miniEnabled', v)
                        setS({ ...s, miniEnabled: v })
                      }}
                    />
                  </div>
                </Row>
              </Group>
            </>
          )}

          {section === 'index' && (
            <>
              <Head title="索引" desc="决定它扫哪里、扫多快、什么时候扫" />

              <Group>
                <Row
                label="索引范围"
                desc={
                  s.indexScope === 'common'
                    ? '只扫桌面、下载、文档、图片、视频、音乐和 C:\\File。首扫十几秒，弱机器也扛得住'
                    : s.indexScope === 'full'
                      ? '整盘 C:（跳过系统目录）。条目多、首扫久，建议性能好的机器再用'
                      : '只用你下面填的路径'
                }
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-end' }}>
                  <Segmented
                    value={s.indexScope}
                    options={[
                      { id: 'common', label: '常用目录' },
                      { id: 'full', label: '整盘' },
                      { id: 'custom', label: '自定义' },
                    ]}
                    onChange={async (v) => {
                      await window.api.settings.set('indexScope', v)
                      setS({ ...s, indexScope: v as IndexScope })
                      onToast('范围已改，点「增量刷新」生效')
                    }}
                  />
                  {s.indexScope === 'custom' && (
                    <input
                      className="field mono"
                      style={{ width: 360, fontSize: 11.5 }}
                      placeholder="每行一个路径，例如 C:\工作"
                      value={s.customPaths}
                      onChange={(e) => setS({ ...s, customPaths: e.target.value })}
                      onBlur={async () => {
                        await window.api.settings.set('customPaths', s.customPaths)
                        onToast('自定义路径已保存')
                      }}
                    />
                  )}
                </div>
              </Row>

              <Row
                label="扫描降载"
                desc={`按 CPU 核数自动降低并发与批量，扫描时把磁盘让给别的程序。本机 ${stats?.cores ?? '—'} 核`}
              >
                <Segmented
                  value={s.scanThrottle}
                  options={[
                    { id: 'auto', label: '自动（推荐）' },
                    { id: 'off', label: '全速' },
                  ]}
                  onChange={async (v) => {
                    await window.api.settings.set('scanThrottle', v)
                    setS({ ...s, scanThrottle: v as 'auto' | 'off' })
                  }}
                />
              </Row>

              <Row
                label="桌面实时监测"
                desc="只盯桌面 / 下载 / 文献库三个目录，每个一个句柄，事件合并 1.5 秒。不做全盘递归监测"
              >
                <Toggle
                  on={s.watchDesktop}
                  onChange={async (v) => {
                    await window.api.settings.set('watchDesktop', v)
                    setS({ ...s, watchDesktop: v })
                    onToast(v ? '已开启实时监测（只盯三个目录）' : '已关闭实时监测')
                  }}
                />
              </Row>

              <Row
                label="索引状态"
                desc={
                  st.phase === 'scanning'
                    ? `正在扫描，已看过 ${st.seen.toLocaleString()} 项，可以边扫边搜`
                    : st.phase === 'ready'
                      ? `已完成，共 ${st.total.toLocaleString()} 项`
                      : st.error === '已暂停'
                        ? '已暂停。点「继续」会做一次增量，只补变化的目录'
                        : st.phase === 'error'
                          ? `出错：${st.error ?? ''}`
                          : '尚未开始'
                }
              >
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: 13, marginBottom: 4 }}>{count.toLocaleString()} 条已入库</div>
                  {stats && (
                    <div style={{ fontSize: 11, color: 'var(--text-3)', marginBottom: 6, lineHeight: 1.7 }}>
                      目录台账 {stats.dirs.toLocaleString()} 层 · 全文索引 {stats.fts.toLocaleString()} 条
                      {stats.lastScanMs > 0
                        ? ` · 上轮 ${stats.lastScanMode || ''} ${(stats.lastScanMs / 1000).toFixed(1)}s`
                        : ''}
                    </div>
                  )}
                  <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                    {st.phase === 'scanning' ? (
                      <button
                        className="btn"
                        onClick={() => void window.api.index.pause().then(() => onToast('已暂停扫描'))}
                      >
                        暂停
                      </button>
                    ) : (
                      <button
                        className="btn"
                        onClick={() =>
                          void window.api.index
                            .start('incremental')
                            .then(() => onToast('开始增量刷新（只重读有变化的目录）'))
                        }
                      >
                        增量刷新
                      </button>
                    )}
                    <button
                      className="btn"
                      onClick={() => void window.api.index.start('full').then(() => onToast('开始全量重建（会慢一些）'))}
                    >
                      全量重建
                    </button>
                    <ResetButton onToast={onToast} />
                  </div>
                </div>
              </Row>
              </Group>
            </>
          )}

          {section === 'organize' && (
            <>
              <Head title="收纳" desc="决定它会不会真的动手搬你的桌面文件" />
              <Group>
                <Row
                label="收纳模式"
                desc={
                  s.organizeMode === 'shadow'
                    ? '影子模式：只列出「我打算搬这些」，一个都不动。适合先观察它判断得准不准'
                    : '自动模式：桌面上符合白名单的文件会被直接搬进收纳箱，每次搬运都可在「收纳」页还原'
                }
              >
                <Segmented
                  value={s.organizeMode}
                  options={[
                    { id: 'shadow', label: '影子（只列清单）' },
                    { id: 'auto', label: '自动' },
                  ]}
                  onChange={async (v) => {
                    await window.api.settings.set('organizeMode', v)
                    setS({ ...s, organizeMode: v as 'shadow' | 'auto' })
                  }}
                />
              </Row>
              <Row
                label="文件夹也整理"
                desc="关掉后，桌面上的文件夹会留在原位（默认开着：新电脑上的文件夹也能被分类）"
              >
                <Toggle
                  on={rules.organizeFolders}
                  onChange={(v) => void saveRules({ ...rules, organizeFolders: v })}
                />
              </Row>
              <Row label="快捷方式也整理" desc=".lnk / .url 收进「软件」「游戏」栏；关掉则留在桌面">
                <Toggle
                  on={rules.organizeShortcuts}
                  onChange={(v) => void saveRules({ ...rules, organizeShortcuts: v })}
                />
              </Row>
              <Row label="程序文件也整理" desc=".exe / .msi 等；关掉则留在桌面不搬">
                <Toggle
                  on={rules.organizePrograms}
                  onChange={(v) => void saveRules({ ...rules, organizePrograms: v })}
                />
              </Row>
              <Row
                label="不整理的名字关键词"
                desc="名字里包含这些词就留在原处，多个用逗号分隔。例如：项目, 正在用"
              >
                <input
                  className="input"
                  style={{ width: 260 }}
                  defaultValue={rules.excludeNames.join(', ')}
                  placeholder="例如：项目, 正在用"
                  onBlur={(e) => {
                    const list = e.target.value
                      .split(/[,，]/)
                      .map((x) => x.trim())
                      .filter(Boolean)
                    void saveRules({ ...rules, excludeNames: list })
                  }}
                />
              </Row>
              <Row
                label="不整理的扩展名"
                desc="这些类型留在原处，多个用逗号分隔。例如：.tmp, .log"
              >
                <input
                  className="input"
                  style={{ width: 260 }}
                  defaultValue={rules.excludeExts.join(', ')}
                  placeholder="例如：.tmp, .log"
                  onBlur={(e) => {
                    const list = e.target.value
                      .split(/[,，]/)
                      .map((x) => x.trim())
                      .filter(Boolean)
                    void saveRules({ ...rules, excludeExts: list })
                  }}
                />
              </Row>
              <Row label="单文件大小上限" desc="超过这个大小的文件不整理；0 表示不限（默认不限）">
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <input
                    className="input"
                    type="number"
                    min={0}
                    style={{ width: 90 }}
                    defaultValue={rules.maxSizeMB}
                    onBlur={(e) => {
                      const n = Number(e.target.value)
                      void saveRules({ ...rules, maxSizeMB: Number.isFinite(n) && n >= 0 ? n : 0 })
                    }}
                  />
                  <span style={{ fontSize: 11.5, color: 'var(--text-3)' }}>MB</span>
                </div>
              </Row>
              </Group>

              <Group>
                <Row
                  label="收纳箱管理"
                  desc="可以建多个收纳箱，各自独立命名与位置。整理时搬到「当前」这个箱里"
                >
                  <button
                    className="btn"
                    onClick={async () => {
                      const dir = await window.api.pickFolder()
                      if (!dir) return
                      const auto = '收纳箱 ' + (inboxes.length + 1)
                      const r = await window.api.inbox.add(auto, dir)
                      if (r.ok && r.id) {
                        await window.api.inbox.setActive(r.id)
                        await reloadInboxes()
                      }
                    }}
                  >
                    ＋ 新建收纳箱（浏览选择位置）
                  </button>
                </Row>

                {inboxes.map((box) => (
                  <Row key={box.id} label={box.id === activeId ? '✓ ' + box.name : box.name} desc={box.path}>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      {box.id === activeId ? (
                        <span style={{ fontSize: 11, color: 'var(--accent)' }}>当前使用</span>
                      ) : (
                        <button
                          className="btn"
                          onClick={async () => {
                            await window.api.inbox.setActive(box.id)
                            await reloadInboxes()
                          }}
                        >
                          切换到这里
                        </button>
                      )}
                      <button
                        className="btn"
                        onClick={async () => {
                          const next = window.prompt('重命名收纳箱', box.name)
                          if (!next) return
                          await window.api.inbox.rename(box.id, next)
                          await reloadInboxes()
                        }}
                      >
                        重命名
                      </button>
                      <button
                        className="btn"
                        title="只在列表里移除，磁盘上的文件不会删"
                        onClick={async () => {
                          const r = await window.api.inbox.remove(box.id)
                          if (!r.ok) window.alert(r.error ?? '删不掉')
                          else await reloadInboxes()
                        }}
                      >
                        移除
                      </button>
                    </div>
                  </Row>
                ))}

                <Row label="备份收纳箱到桌面" desc="把当前收纳箱的全部内容复制一份到桌面，卸载前可留底">
                  <button
                    className="btn"
                    onClick={async () => {
                      const r = await window.api.inbox.backupToDesktop()
                      window.alert(r.ok ? '已备份到\n' + (r.path ?? '') : (r.error ?? '备份失败'))
                    }}
                  >
                    立即备份一份
                  </button>
                </Row>
              </Group>

              <Group>
                <Row
                  label="不整理的文件夹"
                  desc="这些文件夹里的东西一律不动；直接浏览选择，不用手打关键词"
                >
                  <button
                    className="btn"
                    onClick={async () => {
                      const dir = await window.api.pickFolder()
                      if (!dir) return
                      await saveRules({ ...rules, excludeDirs: [...rules.excludeDirs, dir] })
                    }}
                  >
                    ＋ 添加文件夹
                  </button>
                </Row>
                {rules.excludeDirs.length === 0 && (
                  <Row label="（还没有）" desc="默认不设置，桌面上的东西都会参与整理">
                    <span style={{ fontSize: 11, color: 'var(--text-3)' }}>—</span>
                  </Row>
                )}
                {rules.excludeDirs.map((dir, i) => (
                  <Row key={dir} label={dir.split(/[\\/]/).pop() || dir} desc={dir}>
                    <button
                      className="btn"
                      onClick={() =>
                        void saveRules({
                          ...rules,
                          excludeDirs: rules.excludeDirs.filter((_, k) => k !== i),
                        })
                      }
                    >
                      不再排除
                    </button>
                  </Row>
                ))}
              </Group>
            </>
          )}

          {section === 'storage' && (
            <>
              <Head title="存储与卸载" desc="三层分离——卸载不会带走你的东西" />
              <Group>
                <Row label="你的文件在哪" desc="这三层物理分开，卸载只删最后一层">
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, width: '100%' }}>
                    {[
                      ['你的文件（永不随卸载删除）', paths?.dataDir ?? '—'],
                      ['收纳箱', paths?.inbox ?? '—'],
                      ['桌面（唯一允许写入的用户目录）', paths?.desktop ?? '—'],
                      ['程序本体（卸载只删这层）', '%LOCALAPPDATA%\\Programs\\DeskStation'],
                    ].map(([k, v]) => (
                      <div key={k} style={{ display: 'flex', gap: 10, fontSize: 11, color: 'var(--text-2)' }}>
                        <span style={{ width: 190, flexShrink: 0 }}>{k}</span>
                        <span className="mono" style={{ wordBreak: 'break-all', textAlign: 'right', flex: 1 }}>
                          {v}
                        </span>
                      </div>
                    ))}
                  </div>
                </Row>
              <Row label="卸载后会怎样" desc="删掉程序本体；你的文件、收纳箱、索引库都留在原处">
                <div style={{ fontSize: 11.5, color: 'var(--text-2)', textAlign: 'right', lineHeight: 1.9 }}>
                  设置 → 应用 → DeskStation → 卸载
                </div>
              </Row>
              <Row label="版本" desc="零联网 · 不收集任何数据 · 元数据全部留在本机">
                <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-2)' }}>
                  {appVersion || '读取中…'}
                </span>
              </Row>
              <Row label="索引库体积" desc="路径与元数据，不含文件内容">
                <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-2)' }}>
                  {fmtSize(0)} · {count.toLocaleString()} 条
                </span>
              </Row>

              <Row
                label="卸载本程序"
                desc="只删程序本体。你的文件、收纳箱、索引库都会留在原处；想彻底清干净，卸载后再手动删 DeskStation 文件夹"
              >
                <UninstallButton onToast={onToast} />
              </Row>
              </Group>
            </>
          )}

          {section === 'about' && (
            <>
              <Head title="关于与致谢" desc="它是谁做的、怎么反馈、以及该感谢谁" />

              <Group>
                <Row label="桌面管理工作站" desc="只归置桌面、只读全盘的 Windows 桌面工具">
                  <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-2)' }}>
                    {appVersion || '读取中…'}
                  </span>
                </Row>

                <Row
                  label="反馈意见"
                  desc="遇到问题、想要什么功能、或者哪个地方用着别扭，都欢迎写信。你的反馈会直接决定下一版做什么"
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                    <span className="mono" style={{ fontSize: 12, color: 'var(--text)' }}>
                      {FEEDBACK_EMAIL}
                    </span>
                    <button
                      className="btn"
                      onClick={async () => {
                        await window.api.copyText(FEEDBACK_EMAIL)
                        onToast('邮箱已复制')
                      }}
                    >
                      复制
                    </button>
                    <button
                      className="btn"
                      onClick={async () => {
                        await window.api.openExternal(
                          `mailto:${FEEDBACK_EMAIL}?subject=${encodeURIComponent('桌面管理工作站 反馈')}`,
                        )
                      }}
                    >
                      写邮件
                    </button>
                  </div>
                </Row>

                <Row label="隐私" desc="零联网、不收集、不上传。索引只存路径与元数据，从不读取文件内容">
                  <span style={{ fontSize: 11.5, color: 'var(--text-2)', textAlign: 'right' }}>
                    无任何网络请求
                  </span>
                </Row>

                <Row
                  label="恢复默认设置"
                  desc="把主题、索引范围、视图、收纳模式、侧栏位置等全部恢复为出厂值。不会删除你的文件，也不会清空索引"
                >
                  <ResetSettingsButton
                    onToast={onToast}
                    onDone={async () => {
                      await load()
                      document.documentElement.dataset['reduce'] = '0'
                    }}
                  />
                </Row>
              </Group>

              <div className="set-head" style={{ paddingTop: 22 }}>
                <div style={{ fontSize: 15, fontWeight: 600 }}>致谢</div>
                <div style={{ fontSize: 11.5, color: 'var(--text-2)', marginTop: 3 }}>
                  这个软件站在这些开源项目的肩膀上
                </div>
              </div>

              <div
                style={{
                  border: '1px solid var(--stroke)',
                  borderRadius: 10,
                  padding: '14px 16px',
                  fontSize: 11.5,
                  lineHeight: 2,
                  color: 'var(--text-2)',
                }}
              >
                {[
                  ['Electron', '桌面外壳、系统托盘、文件图标'],
                  ['React', '界面'],
                  ['Vite / electron-vite', '构建与热更新'],
                  ['TypeScript', '类型安全'],
                  ['SQLite（Node 内置 node:sqlite）', '索引与全文搜索，含 FTS5 trigram'],
                  ['electron-builder', 'Windows 安装包'],
                  ['Playwright', '端到端测试'],
                ].map(([name, role]) => (
                  <div key={name} style={{ display: 'flex', gap: 12 }}>
                    <span style={{ width: 260, flexShrink: 0, color: 'var(--text)' }}>{name}</span>
                    <span>{role}</span>
                  </div>
                ))}
                <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--stroke)' }}>
                  以及 Windows 提供的原生能力：ExtractAssociatedIcon、文件系统变更通知、Mica 材质。
                </div>
              </div>
            </>
          )}
        </div>
      </section>
    </div>
  )
}

function UninstallButton({ onToast }: { onToast: (m: string) => void }): JSX.Element {
  const [armed, setArmed] = useState(false)
  const [info, setInfo] = useState<{ packaged: boolean; uninstaller: string | null } | null>(null)

  useEffect(() => {
    void window.api.uninstall.info().then((i) => setInfo({ packaged: i.packaged, uninstaller: i.uninstaller }))
  }, [])

  useEffect(() => {
    if (!armed) return
    const t = setTimeout(() => setArmed(false), 5000)
    return () => clearTimeout(t)
  }, [armed])

  const unavailable = !info?.uninstaller

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
      {unavailable && info && (
        <span style={{ fontSize: 11, color: 'var(--text-3)' }}>开发模式下没有安装包</span>
      )}
      <button
        className="btn"
        disabled={unavailable}
        style={armed ? { borderColor: 'var(--danger)', color: 'var(--danger)' } : undefined}
        title="会关闭本程序并启动卸载向导"
        onClick={async () => {
          if (!armed) {
            setArmed(true)
            return
          }
          setArmed(false)
          const r = await window.api.uninstall.run()
          if (!r.ok) onToast(r.error ?? '无法启动卸载程序')
        }}
      >
        {armed ? '再点一次确认卸载' : '卸载'}
      </button>
    </div>
  )
}

function ResetSettingsButton({
  onToast,
  onDone,
}: {
  onToast: (m: string) => void
  onDone: () => void | Promise<void>
}): JSX.Element {
  const [armed, setArmed] = useState(false)

  useEffect(() => {
    if (!armed) return
    const t = setTimeout(() => setArmed(false), 4000)
    return () => clearTimeout(t)
  }, [armed])

  return (
    <button
      className="btn"
      style={armed ? { borderColor: 'var(--danger)', color: 'var(--danger)' } : undefined}
      title="只改设置，不删文件、不清索引"
      onClick={async () => {
        if (!armed) {
          setArmed(true)
          return
        }
        setArmed(false)
        const r = await window.api.settings.reset()
        if (r.ok) {
          onToast('已恢复默认设置（你的文件和索引都还在）')
          await onDone()
        } else {
          onToast('恢复失败')
        }
      }}
    >
      {armed ? '再点一次确认恢复' : '恢复默认设置'}
    </button>
  )
}

function ResetButton({ onToast }: { onToast: (m: string) => void }): JSX.Element {
  const [armed, setArmed] = useState(false)

  useEffect(() => {
    if (!armed) return
    const t = setTimeout(() => setArmed(false), 4000)
    return () => clearTimeout(t)
  }, [armed])

  return (
    <button
      className="btn"
      style={armed ? { borderColor: 'var(--danger)', color: 'var(--danger)' } : undefined}
      onClick={async () => {
        if (!armed) {
          setArmed(true)
          return
        }
        setArmed(false)
        await window.api.index.reset()
        onToast('索引已清空，正在按当前范围重建（不碰你的文件）')
      }}
      title="只清索引元数据，不删除任何用户文件"
    >
      {armed ? '再点一次确认清空' : '清空并重建'}
    </button>
  )
}

function Head({ title, desc }: { title: string; desc: string }): JSX.Element {
  return (
    <div className="set-head">
      <div style={{ fontSize: 15, fontWeight: 600 }}>{title}</div>
      <div style={{ fontSize: 11.5, color: 'var(--text-2)', marginTop: 3 }}>{desc}</div>
    </div>
  )
}

/** 一组设置项：包成一张卡片，卡片边界就是标题区与功能区的分界 */
function Group({ children }: { children: React.ReactNode }): JSX.Element {
  return <div className="set-group">{children}</div>
}

function Row({
  label,
  desc,
  children,
}: {
  label: string
  desc: string
  children: React.ReactNode
}): JSX.Element {
  return (
    <div className="set-row">
      <div className="set-label">
        <div style={{ fontSize: 13, fontWeight: 500 }}>{label}</div>
        <div style={{ fontSize: 11.5, color: 'var(--text-2)', marginTop: 3, lineHeight: 1.6 }}>{desc}</div>
      </div>
      <div className="set-control">{children}</div>
    </div>
  )
}

function Segmented({
  value,
  options,
  onChange,
}: {
  value: string
  options: { id: string; label: string }[]
  onChange: (v: string) => void
}): JSX.Element {
  return (
    <div
      style={{
        display: 'inline-flex',
        padding: 3,
        gap: 2,
        borderRadius: 8,
        background: 'var(--bg-sub)',
        border: '1px solid var(--stroke)',
      }}
    >
      {options.map((o) => {
        const active = o.id === value
        return (
          <button
            key={o.id}
            onClick={() => onChange(o.id)}
            aria-pressed={active}
            style={{
              padding: '5px 12px',
              borderRadius: 6,
              fontSize: 12.5,
              color: active ? 'var(--text)' : 'var(--text-2)',
              background: active ? 'var(--bg-card)' : 'transparent',
              boxShadow: active ? 'var(--shadow-sm)' : 'none',
              transition: 'background-color var(--dur-fast) var(--ease)',
            }}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}

function Toggle({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }): JSX.Element {
  return (
    <button
      role="switch"
      aria-checked={on}
      onClick={() => onChange(!on)}
      style={{
        width: 42,
        height: 24,
        borderRadius: 999,
        background: on ? 'var(--accent)' : 'var(--bg-active)',
        border: '1px solid var(--stroke)',
        position: 'relative',
        transition: 'background-color var(--dur-fast) var(--ease)',
      }}
    >
      <span
        style={{
          position: 'absolute',
          top: 2,
          left: on ? 20 : 2,
          width: 18,
          height: 18,
          borderRadius: 999,
          background: '#fff',
          boxShadow: '0 1px 2px rgba(0,0,0,0.25)',
          transition: 'left var(--dur-base) var(--ease)',
        }}
      />
    </button>
  )
}
