/**
 * 等界面真正可用，而不是固定 sleep 几秒。
 *
 * 隔离数据目录下首次启动要扫一遍索引（约 10 秒），固定等待很容易在
 * 界面还没渲染完时就去点击，导致 locator.click 30 秒超时。
 */

/** 等到侧栏出现、且至少有一个位置按钮可以点 */
export async function waitUiReady(page, maxMs = 60000) {
  const t0 = Date.now()
  while (Date.now() - t0 < maxMs) {
    const ok = await page
      .evaluate(() => {
        const aside = document.querySelector('aside')
        if (!aside) return false
        const btns = aside.querySelectorAll('button')
        return btns.length > 0 && (aside.textContent ?? '').length > 0
      })
      .catch(() => false)
    if (ok) return true
    await page.waitForTimeout(400)
  }
  return false
}
