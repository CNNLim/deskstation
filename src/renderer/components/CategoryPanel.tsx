import { useEffect, useMemo, useRef, useState } from 'react'
import { useMenuPosition } from './useMenuPosition'

/** 只要有路径和名字就够了（候选 Cand 也满足） */
type CatItem = { path: string; name: string }

/**
 * 分类汇总小窗的**网格部分**。
 *
 * 用户要求（附参考图）：
 *   「全部一起建立小窗，不是全部一个一个建立呀，是汇总到一起的一个小窗啊，
 *     类似图二这种形式，要按我们的风格统一来」
 *
 * 注意：标题行 + 右上角「钉住 / 红 ×」由外层 MiniApp 统一渲染，
 * 这里**只负责图标网格**。
 * （之前把整块塞进 header 行，结果 height:100% 把标题行撑坏，
 *   按钮被挤到左下角 —— 布局事故，已改。）
 */
export default function CategoryPanel({
  items,
  miniKey,
  onToast,
}: {
  items: CatItem[]
  /** 小窗的 key（贴合高度时要按 key 调 IPC） */
  miniKey: string
  onToast?: (m: string) => void
}): JSX.Element {
  const [icons, setIcons] = useState<Record<string, string>>({})
  const gridRef = useRef<HTMLDivElement | null>(null)
  const fittedRef = useRef(false)
  const [menu, setMenu] = useState<{ x: number; y: number; it: CatItem } | null>(null)
  // 菜单按真实高度夹进视口（原来减 110 的估算值，项一多就被窗口裁掉）
  const menuPos = useMenuPosition(menu?.x ?? null, menu?.y ?? null)

  // 取图标：一类最多 30 个，一次就够
  useEffect(() => {
    if (items.length === 0) return
    let alive = true
    void window.api
      .icons(
        items.map((x) => x.path),
        'large',
      )
      .then((m) => {
        if (alive) setIcons(m ?? {})
      })
      .catch(() => {
        /* 取不到就用首字徽章 */
      })
    return () => {
      alive = false
    }
  }, [items])

  // 点别处关掉图标小菜单
  useEffect(() => {
    if (!menu) return
    const onDown = (e: MouseEvent): void => {
      const el = e.target as HTMLElement | null
      if (el?.closest?.('[data-catmenu]')) return
      setMenu(null)
    }
    window.addEventListener('mousedown', onDown, true)
    return () => window.removeEventListener('mousedown', onDown, true)
  }, [menu])

  /**
   * 把窗口高度收到「刚好放下这些图标」。
   *
   * 汇总窗默认 420 高，但一类只有 4~7 个文件时下面会空一大片；
   * 用户对这种「空着还占屏幕」很敏感（待办窗那次就是）。
   * 所以内容出来后量一次网格高度，让窗口贴合内容，最多到 420。
   * 只做一次：用户一旦自己拖过大小（userSized），后续不再插手。
   */
  useEffect(() => {
    if (fittedRef.current || items.length === 0) return
    const id = window.setTimeout(() => {
      const grid = gridRef.current
      if (!grid) return
      const head = document.querySelector('.mini-head')?.getBoundingClientRect().height ?? 34
      // +2 给个余量，避免出现 1px 滚动条
      const want = Math.min(420, Math.ceil(head + grid.scrollHeight + 2))
      fittedRef.current = true
      void window.api.mini.fit(miniKey, want)
    }, 260)
    return () => window.clearTimeout(id)
  }, [items, icons, miniKey])

  const gridStyle = useMemo(
    () => ({
      display: 'grid',
      // 自适应：窗口窄就 2 列、宽就 4 列以上
      gridTemplateColumns: 'repeat(auto-fill, minmax(72px, 1fr))',
      gap: 6,
      padding: '10px 10px 12px',
    }),
    [],
  )

  return (
    <>
      <div className="mini-list" style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
        {items.length === 0 && (
          <div style={{ padding: '22px 10px', fontSize: 11.5, color: 'var(--text-3)', textAlign: 'center' }}>
            这一类里没有可以显示的文件
          </div>
        )}
        <div ref={gridRef} style={gridStyle}>
          {items.map((it) => (
            <button
              key={it.path}
              className="mini-nodrag cat-cell"
              title={`${it.name}\n点一下打开`}
              onClick={() => {
                void window.api.open(it.path).then((r) => {
                  if (!r.ok) onToast?.(r.error ?? '打不开')
                })
              }}
              onContextMenu={(e) => {
                e.preventDefault()
                e.stopPropagation()
                setMenu({ x: e.clientX, y: e.clientY, it })
              }}
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 5,
                padding: '8px 3px',
                borderRadius: 8,
                background: 'transparent',
                minWidth: 0,
              }}
            >
              {icons[it.path] ? (
                <img
                  src={icons[it.path]}
                  alt=""
                  width={32}
                  height={32}
                  style={{ display: 'block', objectFit: 'contain' }}
                />
              ) : (
                <span
                  aria-hidden
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: 7,
                    display: 'grid',
                    placeItems: 'center',
                    fontSize: 12,
                    fontWeight: 600,
                    color: 'var(--text-2)',
                    background: 'color-mix(in srgb, var(--text-3) 14%, transparent)',
                  }}
                >
                  {it.name.slice(0, 1).toUpperCase()}
                </span>
              )}
              <span
                style={{
                  fontSize: 10.5,
                  lineHeight: 1.25,
                  maxWidth: '100%',
                  overflow: 'hidden',
                  display: '-webkit-box',
                  WebkitLineClamp: 2,
                  WebkitBoxOrient: 'vertical',
                  textAlign: 'center',
                  color: 'var(--text-2)',
                  wordBreak: 'break-all',
                }}
              >
                {it.name}
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* 图标右键小菜单 */}
      {menu && (
        <div
          data-catmenu="1"
          role="menu"
          className="menu"
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
          ref={menuPos.ref}
          style={{
            ...menuPos.style,
            minWidth: 176,
            padding: 4,
            borderRadius: 9,
            border: '1px solid var(--mini-stroke)',
            background: 'var(--mini-bg)',
            backdropFilter: 'blur(24px)',
            boxShadow: 'var(--shadow-md)',
          }}
        >
          {[
            {
              t: '打开',
              f: () => {
                const p = menu.it.path
                setMenu(null)
                void window.api.open(p).then((r) => {
                  if (!r.ok) onToast?.(r.error ?? '打不开')
                })
              },
            },
            {
              t: '在资源管理器中显示',
              f: () => {
                const p = menu.it.path
                setMenu(null)
                void window.api.reveal(p)
              },
            },
            {
              t: '复制路径',
              f: () => {
                const p = menu.it.path
                setMenu(null)
                void window.api.copyText(p).then(() => onToast?.('已复制路径'))
              },
            },
          ].map((m) => (
            <button
              key={m.t}
              role="menuitem"
              className="cat-menuitem"
              onClick={m.f}
              style={{
                display: 'block',
                width: '100%',
                textAlign: 'left',
                padding: '6px 9px',
                borderRadius: 6,
                fontSize: 12,
                color: 'var(--text)',
              }}
            >
              {m.t}
            </button>
          ))}
        </div>
      )}
    </>
  )
}
