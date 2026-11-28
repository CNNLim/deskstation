import { useEffect, useMemo, useState } from 'react'
import type { FileRow, SearchHit } from '../../shared/types'
import ExtBadge from '../components/ExtBadge'
import { useList, fmtSize, fmtDate } from '../hooks'

type Props = {
  query: string
  onOpen: (p: string) => void
  onToast: (m: string) => void
}

const rowStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '26px 1fr 92px 104px',
  alignItems: 'center',
  gap: 12,
  padding: '9px 12px',
  borderRadius: 8,
  cursor: 'pointer',
  border: '1px solid transparent',
}

/** 一次最多渲染多少行。超过就提示用搜索，避免超大目录把界面拖死 */
const ROW_CAP = 400

export default function Browse({ query, onOpen, onToast }: Props): JSX.Element {
  const [paths, setPaths] = useState<{ desktop: string; inbox: string } | null>(null)
  const [stack, setStack] = useState<string[]>([])
  const [selected, setSelected] = useState<number>(-1)

  useEffect(() => {
    void window.api.paths().then((p) => {
      setPaths(p)
      setStack([p.desktop])
    })
  }, [])

  const parent = stack.length > 0 ? stack[stack.length - 1] : null
  const { items, loading, error, refresh } = useList(query.trim() ? null : (parent ?? null), query)

  // 监测到目录变化时自动刷新当前视图（事件已由主进程合并，不会刷屏）
  useEffect(() => {
    const off = window.api.fs.onChange(() => refresh())
    return off
  }, [refresh])

  const locations = useMemo(() => {
    if (!paths) return []
    return [
      { label: '桌面', path: paths.desktop },
      { label: '收纳箱', path: paths.inbox },
      { label: '文献库 C:\\File', path: 'C:\\File' },
      { label: '下载', path: 'C:\\Users\\<用户名>\\Downloads' },
      { label: 'C 盘根目录', path: 'C:\\' },
    ]
  }, [paths])

  useEffect(() => setSelected(-1), [items.length, query, parent])

  const handleClick = async (it: FileRow | SearchHit): Promise<void> => {
    if (it.isDir) {
      setStack((s) => [...s, it.path])
      return
    }
    const r = await window.api.open(it.path)
    if (!r.ok) onToast(r.error ?? '打不开这个文件')
  }

  const back = (): void => setStack((s) => (s.length > 1 ? s.slice(0, -1) : s))

  return (
    <div style={{ display: 'flex', height: '100%', minHeight: 0 }}>
      {/* 位置树 */}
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
          位置
        </div>
        {locations.map((l) => {
          const active = parent === l.path
          return (
            <button
              key={l.path}
              onClick={() => setStack([l.path])}
              title={l.path}
              style={{
                display: 'block',
                width: '100%',
                textAlign: 'left',
                padding: '7px 8px',
                borderRadius: 6,
                fontSize: 12.5,
                color: active ? 'var(--text)' : 'var(--text-2)',
                background: active ? 'var(--bg-active)' : 'transparent',
                marginBottom: 1,
              }}
            >
              {l.label}
            </button>
          )
        })}
      </aside>

      {/* 列表 */}
      <section style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '10px 14px',
            borderBottom: '1px solid var(--stroke)',
            flexShrink: 0,
          }}
        >
          <button className="btn" onClick={back} disabled={stack.length <= 1} title="返回上级">
            ←
          </button>
          <div
            className="mono"
            style={{
              fontSize: 11.5,
              color: 'var(--text-2)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              flex: 1,
            }}
          >
            {query.trim() ? `搜索：${query.trim()}` : parent ?? '—'}
          </div>
          <button className="btn" onClick={refresh}>
            刷新
          </button>
          <span style={{ fontSize: 11.5, color: 'var(--text-3)' }}>{items.length} 项</span>
        </div>

        <div className="scroll-area" style={{ flex: 1, padding: 8 }}>
          {loading && <Skeleton />}

          {!loading && error && (
            <Empty title="读取失败" desc={error} action={{ label: '重试', onClick: refresh }} />
          )}

          {!loading && !error && items.length === 0 && (
            <Empty
              title={query.trim() ? '没有匹配的文件' : '这个文件夹是空的'}
              desc={
                query.trim()
                  ? '换个关键词试试。1–2 个字走模糊匹配，3 个字以上走全文索引，都可以搜。'
                  : '索引里还没有这个目录的内容。可能尚未扫描到，或该目录不可访问。'
              }
            />
          )}

          {!loading &&
            !error &&
            items.slice(0, ROW_CAP).map((it, i) => (
              <div
                key={it.path}
                className="list-row"
                onClick={() => void handleClick(it)}
                onMouseEnter={() => setSelected(i)}
                onMouseLeave={() => setSelected(-1)}
                style={{
                  ...rowStyle,
                  background: selected === i ? 'var(--bg-card-hover)' : 'transparent',
                  borderColor: selected === i ? 'var(--stroke)' : 'transparent',
                }}
                title={it.path}
              >
                <ExtBadge ext={it.ext} isDir={it.isDir} />
                <div style={{ minWidth: 0 }}>
                  <div
                    style={{
                      fontSize: 13,
                      lineHeight: 1.35,
                      overflow: 'hidden',
                      display: '-webkit-box',
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: 'vertical',
                      wordBreak: 'break-all',
                    }}
                  >
                    {it.name}
                  </div>
                  <div
                    className="mono"
                    style={{
                      fontSize: 10.5,
                      color: 'var(--text-3)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      marginTop: 2,
                    }}
                  >
                    {it.parent}
                  </div>
                </div>
                <span style={{ fontSize: 11, color: 'var(--text-3)', textAlign: 'right' }}>
                  {it.isDir ? '文件夹' : fmtSize(it.size)}
                </span>
                <span style={{ fontSize: 11, color: 'var(--text-3)', textAlign: 'right' }}>
                  {fmtDate(it.mtime)}
                </span>
              </div>
            ))}

          {!loading && !error && items.length > ROW_CAP && (
            <div style={{ padding: '12px 14px', fontSize: 11.5, color: 'var(--text-3)' }}>
              只显示前 {ROW_CAP} 项（共 {items.length} 项）。用顶部搜索框缩小范围会更快。
            </div>
          )}
        </div>
      </section>
    </div>
  )
}

function Skeleton(): JSX.Element {
  return (
    <div style={{ padding: 8 }}>
      {Array.from({ length: 8 }).map((_, i) => (
        <div
          key={i}
          style={{
            height: 44,
            marginBottom: 6,
            borderRadius: 8,
            background: 'var(--bg-sub)',
            opacity: 0.8 - i * 0.06,
          }}
        />
      ))}
    </div>
  )
}

export function Empty({
  title,
  desc,
  action,
}: {
  title: string
  desc: string
  action?: { label: string; onClick: () => void }
}): JSX.Element {
  return (
    <div
      style={{
        height: '100%',
        minHeight: 240,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        padding: 24,
        textAlign: 'center',
      }}
    >
      <div style={{ fontSize: 15, fontWeight: 500 }}>{title}</div>
      <div style={{ fontSize: 12.5, color: 'var(--text-2)', maxWidth: 420, lineHeight: 1.65 }}>{desc}</div>
      {action && (
        <button className="btn" style={{ marginTop: 6 }} onClick={action.onClick}>
          {action.label}
        </button>
      )}
    </div>
  )
}
