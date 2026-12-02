import type { BrowserWindow } from 'electron'

/**
 * 冻结窗口的「缩放」。
 *
 * 用户反馈：「笔记本上鼠标长按拖动小窗，小窗会自动缩放变大」。
 *
 * 小窗的几何是主进程用 setBounds 精确控制的 —— 拖动通道里只有 setPosition，
 * 不可能改尺寸。所以「内容看着变大」只可能来自 Chromium 自己的缩放通道：
 *
 *  · 触摸板双指捏合（视觉缩放，默认允许 1~3 倍）
 *  · Ctrl + 滚轮（页面缩放）
 *  · Ctrl + / - / 0
 *
 * 笔记本上用触摸板「按住拖」时，手掌/第二根手指很容易蹭到触摸板，
 * 系统就当成捏合手势 → 整页放大。桌面台式机用鼠标永远不会触发，
 * 所以本机一直复现不出来。
 *
 * 这里把三条通道全部关掉：视觉缩放锁 1~1、页面缩放锁 1、
 * 键盘缩放组合键拦截。窗口尺寸再也不可能被「缩放」改掉。
 */
export function lockWindowZoom(win: BrowserWindow): void {
  const wc = win.webContents

  const reset = (): void => {
    try {
      wc.setZoomFactor(1)
      wc.setZoomLevel(0)
    } catch {
      /* 窗口没了就算了 */
    }
  }

  try {
    // 1 = 只允许 1 倍，捏合手势直接无效
    void wc.setVisualZoomLevelLimits(1, 1).catch(() => {})
  } catch {
    /* 个别环境不支持就算了 */
  }

  reset()

  // 触摸板捏合：Chromium 会抛 zoom-changed，这里把倍率按回 1
  wc.on('zoom-changed', () => {
    reset()
  })

  wc.on('did-finish-load', reset)

  // Ctrl + 滚轮 / Ctrl + +/- / Ctrl+0 是最后两条通道
  wc.on('before-input-event', (event, input) => {
    if (!input.control || input.alt || input.meta) return
    const key = input.key
    const zoomKey = key === '+' || key === '=' || key === '-' || key === '_' || key === '0'
    if (input.type === 'keyDown' && zoomKey) {
      event.preventDefault()
      reset()
    }
  })

  // 兜底：某些版本只会发 mouseWheel 而不再给 zoom-changed
  wc.on('before-input-event', (event, input) => {
    if (input.type === 'mouseWheel' && input.control) {
      event.preventDefault()
      reset()
    }
  })
}
