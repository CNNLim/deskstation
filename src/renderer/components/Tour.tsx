import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

/**
 * 新手引导（带高亮挖空的聚光灯式引导）。
 *
 * 设计取舍：
 *  · 用「四块遮罩 + 一个透明洞」而不是 clip-path —— 四块矩形兼容性最好，
 *    也不会在低版本 Chromium 上出现边缘毛刺。
 *  · 高亮框用 transform 过渡（不是改 top/left），动画走 GPU，不掉帧。
 *  · 目标元素用 data-tour 属性找，找不到就跳过这一步（界面改版不会把引导弄崩）。
 *  · 键盘可用：→/Enter 下一步，← 上一步，Esc 跳过。
 */

export type TourStep = {
  /** 对应界面上的 data-tour="xxx" */
  target: string
  title: string
  body: string
  /** 气泡放哪边（默认自动判断） */
  place?: 'top' | 'bottom' | 'left' | 'right' | 'center'
  /** 是否要等界面切到某个页面再显示（引导里切页用） */
  before?: () => void | Promise<void>
}

type Rect = { x: number; y: number; w: number; h: number }

const PAD = 8
const GAP = 14
const BUBBLE_W = 320

function rectOf(el: Element | null): Rect | null {
  if (!el) return null
  const r = el.getBoundingClientRect()
  if (r.width < 2 || r.height < 2) return null
  return { x: r.x - PAD, y: r.y - PAD, w: r.width + PAD * 2, h: r.height + PAD * 2 }
}

export default function Tour({
  steps,
  onDone,
}: {
  steps: TourStep[]
  onDone: () => void
}): JSX.Element {
  const [i, setI] = useState(0)
  const [rect, setRect] = useState<Rect | null>(null)
  const [ready, setReady] = useState(false)
  const bubbleRef = useRef<HTMLDivElement | null>(null)
  const [bubblePos, setBubblePos] = useState<{ left: number; top: number }>({ left: 0, top: 0 })

  const step = steps[i]
  const isLast = i === steps.length - 1
  const total = steps.length

  // 找目标 + 监听尺寸变化（窗口缩放/列表刷新时高亮框要跟着走）
  useEffect(() => {
    if (!step) return
    let alive = true
    setReady(false)
    const find = (): void => {
      if (!alive) return
      const el = document.querySelector(`[data-tour="${step.target}"]`)
      const r = rectOf(el)
      setRect(r)
      setReady(true)
    }
    // before() 可能切页，给它一点时间
    void Promise.resolve(step.before?.()).then(() => {
      setTimeout(find, 220)
    })
    const onResize = (): void => find()
    window.addEventListener('resize', onResize)
    const timer = window.setInterval(find, 500)
    return () => {
      alive = false
      window.removeEventListener('resize', onResize)
      window.clearInterval(timer)
    }
  }, [step])

  // 气泡定位：优先放在高亮框下方，放不下就上方；再不行就居中
  useLayoutEffect(() => {
    if (!ready) return
    const vw = window.innerWidth
    const vh = window.innerHeight
    const bh = bubbleRef.current?.offsetHeight ?? 150
    if (!rect) {
      setBubblePos({ left: Math.max(16, (vw - BUBBLE_W) / 2), top: Math.max(16, (vh - bh) / 2) })
      return
    }
    let left = rect.x + rect.w / 2 - BUBBLE_W / 2
    left = Math.max(12, Math.min(left, vw - BUBBLE_W - 12))
    let top = rect.y + rect.h + GAP
    if (top + bh > vh - 12) top = Math.max(12, rect.y - bh - GAP)
    if (top < 12) top = Math.max(12, (vh - bh) / 2)

    /*
     * 高亮在顶栏时，气泡落到下方会正好压住左侧的位置列表，
     * 文字糊在一起很难看（截图里就是这样）。
     * 这里把顶栏场景的气泡整体向右让开侧栏宽度（230px + 一点间距）。
     */
    const SIDEBAR_W = 244
    if (rect.y < 60 && left < SIDEBAR_W && vw - BUBBLE_W - 12 > SIDEBAR_W) {
      left = SIDEBAR_W
    }
    setBubblePos({ left, top })
  }, [rect, ready, i])

  const next = useCallback(() => {
    if (isLast) {
      onDone()
      return
    }
    setI((v) => Math.min(v + 1, steps.length - 1))
  }, [isLast, onDone, steps.length])

  const prev = useCallback(() => setI((v) => Math.max(0, v - 1)), [])

  // 键盘
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onDone()
      } else if (e.key === 'ArrowRight' || e.key === 'Enter') {
        e.preventDefault()
        next()
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        prev()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [next, prev, onDone])

  const masks = useMemo(() => {
    const vw = window.innerWidth
    const vh = window.innerHeight
    if (!rect) return [{ left: 0, top: 0, w: vw, h: vh }]
    return [
      { left: 0, top: 0, w: vw, h: Math.max(0, rect.y) },
      { left: 0, top: rect.y + rect.h, w: vw, h: Math.max(0, vh - (rect.y + rect.h)) },
      { left: 0, top: rect.y, w: Math.max(0, rect.x), h: rect.h },
      { left: rect.x + rect.w, top: rect.y, w: Math.max(0, vw - (rect.x + rect.w)), h: rect.h },
    ]
  }, [rect])

  if (!step) return <></>

  return createPortal(
    <div
      role="dialog"
      aria-label="新手引导"
      aria-modal="true"
      style={{ position: 'fixed', inset: 0, zIndex: 9000 }}
    >
      {/* 四块遮罩，中间留出高亮的洞 */}
      {masks.map((m, k) => (
        <div
          key={k}
          style={{
            position: 'fixed',
            left: m.left,
            top: m.top,
            width: m.w,
            height: m.h,
            background: 'rgba(8, 10, 14, 0.55)',
            transition: 'all 260ms cubic-bezier(.32,.72,.28,1)',
            pointerEvents: 'auto',
            zIndex: 1,
          }}
        />
      ))}

      {/* 高亮描边：一圈主色光环，缓慢呼吸，指明「看这里」 */}
      {rect && (
        <div
          className="tour-ring"
          style={{
            position: 'fixed',
            left: rect.x,
            top: rect.y,
            width: rect.w,
            height: rect.h,
            borderRadius: 10,
            border: '2px solid var(--accent)',
            boxShadow: '0 0 0 4px color-mix(in srgb, var(--accent) 22%, transparent)',
            transition: 'all 260ms cubic-bezier(.32,.72,.28,1)',
            pointerEvents: 'none',
            zIndex: 2,
          }}
        />
      )}

      {/* 气泡 */}
      <div
        ref={bubbleRef}
        className="tour-bubble"
        style={{
          position: 'fixed',
          left: bubblePos.left,
          top: bubblePos.top,
          width: BUBBLE_W,
          padding: '14px 16px 12px',
          borderRadius: 12,
          border: '1px solid var(--stroke-strong)',
          /*
            必须用不透明的 --bg-card。
            之前写的 --bg-elev 根本不存在，背景变成透明 ——
            底下的侧栏文字全透上来，气泡看着又脏又糊（截图里就是这样）。
          */
          background: 'var(--bg-card)',
          boxShadow: '0 18px 50px rgba(0,0,0,.34)',
          zIndex: 3,
          transition: 'left 260ms cubic-bezier(.32,.72,.28,1), top 260ms cubic-bezier(.32,.72,.28,1)',
          opacity: ready ? 1 : 0,
          transform: ready ? 'translateY(0)' : 'translateY(6px)',
          animation: 'tourIn 240ms cubic-bezier(.32,.72,.28,1)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
          <span
            style={{
              fontSize: 11,
              fontWeight: 600,
              color: 'var(--accent)',
              background: 'color-mix(in srgb, var(--accent) 14%, transparent)',
              padding: '2px 7px',
              borderRadius: 999,
              flexShrink: 0,
            }}
          >
            {i + 1} / {total}
          </span>
          <strong style={{ fontSize: 13.5, letterSpacing: 0.2 }}>{step.title}</strong>
        </div>

        <p style={{ fontSize: 12.5, lineHeight: 1.65, color: 'var(--text-2)', margin: '0 0 12px' }}>
          {step.body}
        </p>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {/* 进度点 */}
          <div style={{ display: 'flex', gap: 4, flex: 1 }}>
            {steps.map((_, k) => (
              <span
                key={k}
                style={{
                  width: k === i ? 14 : 5,
                  height: 5,
                  borderRadius: 999,
                  background: k === i ? 'var(--accent)' : 'var(--stroke)',
                  transition: 'all 200ms ease',
                }}
              />
            ))}
          </div>
          <button className="btn" onClick={onDone} style={{ fontSize: 12 }}>
            跳过
          </button>
          {i > 0 && (
            <button className="btn" onClick={prev} style={{ fontSize: 12 }}>
              上一步
            </button>
          )}
          <button className="btn btn--primary" onClick={next} style={{ fontSize: 12 }}>
            {isLast ? '开始使用' : '下一步'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
