import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, RefObject } from 'react'

/**
 * 右键菜单定位：先落在鼠标位置，再按菜单**真实尺寸**夹回视口内。
 *
 * 两个踩过的坑：
 *
 * 1) 原来写的是 `top: Math.min(menu.y, window.innerHeight - 190)`，
 *    190 是拍脑袋的估算高度。菜单项一多（收纳箱里会多出「还原到原位置」等），
 *    实际高度超过 190，底部就被窗口裁掉 —— 用户看到「右键菜单显示不全」。
 *    现在用 offsetWidth/offsetHeight 量真实尺寸再夹。
 *
 * 2) 只改夹取还不够：菜单若处在带 transform / filter / backdrop-filter 的祖先里，
 *    浏览器会把 position:fixed 的包含块变成那个祖先，于是「设定 top=601」
 *    实际画在 645（差了一个顶栏的高度）—— 用户看到的还是超出窗口。
 *    所以这里再测量一次真实位置，把差值补回到 left/top 上（一步就收敛）。
 */
export function useMenuPosition(
  x: number | null,
  y: number | null,
  opts: { margin?: number; maxHeightRatio?: number } = {},
): { ref: RefObject<HTMLDivElement | null>; style: CSSProperties } {
  const margin = opts.margin ?? 8
  const ratio = opts.maxHeightRatio ?? 1
  const ref = useRef<HTMLDivElement | null>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(
    x === null || y === null ? null : { left: x, top: y },
  )

  useEffect(() => {
    if (x === null || y === null) {
      setPos(null)
      return
    }
    setPos({ left: x, top: y })
    let raf2 = 0
    const raf1 = requestAnimationFrame(() => {
      const el = ref.current
      if (!el) return
      const w = el.offsetWidth
      const h = el.offsetHeight
      const wantLeft = Math.max(margin, Math.min(x, Math.max(margin, window.innerWidth - w - margin)))
      const wantTop = Math.max(margin, Math.min(y, Math.max(margin, window.innerHeight - h - margin)))

      raf2 = requestAnimationFrame(() => {
        const cur = ref.current
        if (!cur) return
        const r = cur.getBoundingClientRect()
        // 实测位置与设定位置的差值（祖先有 transform 时不为 0），补进去
        const dx = wantLeft - r.left
        const dy = wantTop - r.top
        setPos((prev) => {
          const base = prev ?? { left: x, top: y }
          const left = Math.round(base.left + dx)
          const top = Math.round(base.top + dy)
          return prev && prev.left === left && prev.top === top ? prev : { left, top }
        })
      })
    })
    return () => {
      cancelAnimationFrame(raf1)
      cancelAnimationFrame(raf2)
    }
  }, [x, y, margin])

  return {
    ref,
    style: {
      position: 'fixed',
      left: pos?.left ?? x ?? 0,
      top: pos?.top ?? y ?? 0,
      zIndex: 200,
      // 菜单再长也不出屏幕：超出就内部滚动，而不是被窗口边缘切掉
      maxHeight: `calc(${Math.round(ratio * 100)}vh - ${margin * 2}px)`,
      overflowY: 'auto',
      overflowX: 'hidden',
    },
  }
}
