import { useEffect } from 'react'

/**
 * 统一的「点别处关闭菜单」逻辑。
 *
 * 踩过的坑：用 window 上的 mousedown 关闭菜单，但菜单容器只拦了 onClick。
 * 结果鼠标一按下菜单就被卸载、按钮从 DOM 消失，click 永远不触发 ——
 * 表现就是「右键菜单里点什么都没反应」。
 *
 * 约定：
 *  - 菜单容器必须有 className 含 `menu`（本 hook 据此判断点击是否落在菜单内）
 *  - 关闭监听挂在 document 的 mousedown（捕获阶段不拦，冒泡即可）
 *  - 任何在 .menu 内部的 mousedown 都不关闭
 */
export function useDismissMenu(open: unknown, onClose: () => void): void {
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      const el = e.target as HTMLElement | null
      // 点在菜单自己（或它的子元素）上：不关，让 item 的 click 正常触发
      if (el?.closest?.('.menu, [role="menu"]')) return
      onClose()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('mousedown', onDown, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [open, onClose])
}
