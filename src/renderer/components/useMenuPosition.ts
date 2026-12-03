import { useLayoutEffect, useRef } from 'react'
import type { CSSProperties, RefObject } from 'react'

/**
 * 右键菜单定位：落在鼠标位置，再按菜单**真实尺寸**夹回视口内。
 *
 * 三次踩坑记在这里，别再走回头路：
 *
 * 1) 最初写的是 `top: Math.min(menu.y, window.innerHeight - 190)`，
 *    190 是拍脑袋的估算高度。菜单项一多（收纳箱里会多出「还原到原位置」等），
 *    实际高度 213px，底部就被窗口边缘切掉 —— 用户看到的「右键菜单显示不全」。
 *    现在用 offsetWidth/offsetHeight 量真实尺寸再夹取。
 *
 * 2) 光夹数值还不够：菜单若处在带 transform / filter / backdrop-filter 的祖先里，
 *    浏览器会把 position:fixed 的包含块换成那个祖先，「设定 top=601」实际画在 645，
 *    底部照样出窗。所以要读 getBoundingClientRect() 把差值补回去。
 *
 * 3) 补差不能用 requestAnimationFrame：窗口被遮挡时 Chromium 会节流甚至暂停动画帧，
 *    同一个操作时而夹取成功、时而完全没生效（实测在 601 和 759 之间飘）。
 *    改成 useLayoutEffect 同步测量并直接写 style，就没有时序依赖了。
 *    代价是 left/top 不走 React style 属性（否则重渲染会覆盖掉），由这里直接写 DOM。
 */
export function useMenuPosition(
  x: number | null,
  y: number | null,
  opts: { margin?: number; maxHeightRatio?: number } = {},
): { ref: RefObject<HTMLDivElement | null>; style: CSSProperties } {
  const margin = opts.margin ?? 8
  const ratio = opts.maxHeightRatio ?? 1
  const ref = useRef<HTMLDivElement | null>(null)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el || x === null || y === null) return

    // 先摆在鼠标处，量到真实宽高
    el.style.left = `${x}px`
    el.style.top = `${y}px`
    const w = el.offsetWidth
    const h = el.offsetHeight

    const wantLeft = Math.max(margin, Math.min(x, Math.max(margin, window.innerWidth - w - margin)))
    const wantTop = Math.max(margin, Math.min(y, Math.max(margin, window.innerHeight - h - margin)))

    el.style.left = `${wantLeft}px`
    el.style.top = `${wantTop}px`

    // 包含块可能不是视口（祖先带 transform），把偏差补回来
    const r = el.getBoundingClientRect()
    const dx = wantLeft - r.left
    const dy = wantTop - r.top
    if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1) {
      el.style.left = `${Math.round(wantLeft + dx)}px`
      el.style.top = `${Math.round(wantTop + dy)}px`
    }
  }, [x, y, margin])

  return {
    ref,
    style: {
      position: 'fixed',
      zIndex: 200,
      // 菜单再长也不出屏幕：超出就内部滚动，而不是被窗口边缘切掉
      maxHeight: `calc(${Math.round(ratio * 100)}vh - ${margin * 2}px)`,
      overflowY: 'auto',
      overflowX: 'hidden',
    },
  }
}
