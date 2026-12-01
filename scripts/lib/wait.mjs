/**
 * 等界面真正可用，而不是固定 sleep 几秒。
 *
 * 隔离数据目录下首次启动要扫一遍索引（约 10 秒），固定等待很容易在
 * 界面还没渲染完时就去点击，导致 locator.click 30 秒超时。
 *
 * ⚠ 曾经在这里加过「等索引 phase 变成 ready 再返回」，结果是**帮了倒忙**：
 * 索引收尾阶段 phase 并不总是变成 ready，于是一路等到超时，
 * 后面的交互全部在另一种时序下发生，反而让「拖标题栏」「贴边收起」这类
 * 时序敏感的用例开始失败（实测 2 套由通过变失败）。
 * 所以这里保持轻量：只等界面可用，不额外等待索引。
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
