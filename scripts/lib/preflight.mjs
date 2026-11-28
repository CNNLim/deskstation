/**
 * 启动预检：确认应用能被正常拉起并把界面渲染出来。
 * 只负责「能不能启动」，不测任何功能。
 */
import { _electron as electron } from 'playwright'

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
try {
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const ok = await page
    .evaluate(() => {
      const t = document.body.innerText || ''
      return t.includes('浏览') && t.includes('设置')
    })
    .catch(() => false)
  await app.close()
  process.exit(ok ? 0 : 1)
} catch {
  try {
    await app.close()
  } catch {
    /* ignore */
  }
  process.exit(1)
}