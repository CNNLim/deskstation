/**
 * 小窗搜索框自动收起 验证
 *
 * 本人反馈：「一点能搜，但不搜那个搜索框不会自己缩小了」
 * 期望：搜索框在「不搜索」的状态下自动缩回搜索图标（不是一直挂着）。
 *
 * 判定项：
 *  1. 默认是收起的（只有搜索图标，没有输入框）
 *  2. 点搜索图标 → 展开输入框并自动聚焦
 *  3. 失焦且内容为空 → 自动缩回收起态
 *  4. 有内容时失焦 → 保持展开（不能把用户正在搜的内容弄没）
 *  5. 有内容时点「清空」→ 内容清空且仍聚焦
 *  6. Esc：先清内容，再按一次收起
 */
import { _electron as electron } from 'playwright'
import { check, finish } from './lib/check.mjs'

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
const main = await app.firstWindow()
await main.waitForLoadState('domcontentloaded')
await main.waitForTimeout(3200)

const panel = app.windows().find((w) => w.url().includes('mini.html') && !w.url().includes('folder='))
check('找到默认小窗', !!panel)
if (!panel) {
  await app.close()
  finish()
}

// 小窗是 showInactive（不抢焦点），测试里先确保它可见
await app.evaluate(({ BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows().find(
    (x) => x.webContents.getURL().includes('mini.html') && !x.webContents.getURL().includes('folder='),
  )
  w?.showInactive()
})
await main.waitForTimeout(800)

const readState = () =>
  panel.evaluate(() => ({
    hasInput: !!document.querySelector('.mini-search input'),
    hasIcon: !!document.querySelector('button[aria-label="搜索"]'),
    value: document.querySelector('.mini-search input')?.value ?? '',
    focused: document.activeElement?.tagName === 'INPUT',
    hasClear: !!document.querySelector('button[aria-label="清空搜索"]'),
  }))

// 1. 默认收起
let st = await readState()
console.log('[1] 默认:', JSON.stringify(st))
check('默认收起（没有输入框）', st.hasInput === false, JSON.stringify(st))
check('默认有搜索图标', st.hasIcon === true)

// 2. 点图标展开并聚焦
await panel.locator('button[aria-label="搜索"]').click()
await main.waitForTimeout(500)
st = await readState()
console.log('[2] 点击后:', JSON.stringify(st))
check('点图标后出现输入框', st.hasInput === true)
check('展开后自动聚焦', st.focused === true, JSON.stringify(st))

// 3. 失焦且为空 → 自动缩回
await panel.evaluate(() => document.activeElement && document.activeElement.blur && document.activeElement.blur())
await main.waitForTimeout(500)
st = await readState()
console.log('[3] 失焦(空):', JSON.stringify(st))
check('失焦且内容为空 → 自动缩回收起态', st.hasInput === false, JSON.stringify(st))

// 4. 有内容时失焦 → 保持展开
await panel.locator('button[aria-label="搜索"]').click()
await main.waitForTimeout(400)
await panel.locator('.mini-search input').fill('pdf')
await main.waitForTimeout(700)
await panel.evaluate(() => document.activeElement && document.activeElement.blur && document.activeElement.blur())
await main.waitForTimeout(500)
st = await readState()
console.log('[4] 失焦(有内容):', JSON.stringify(st))
check('有内容时失焦仍保持展开', st.hasInput === true, JSON.stringify(st))
check('内容没被清掉', st.value === 'pdf', st.value)
check('有内容时出现清空按钮', st.hasClear === true)

// 5. 点清空 → 内容清空且保持展开（焦点回到输入框）
await panel.locator('button[aria-label="清空搜索"]').click()
await main.waitForTimeout(500)
st = await readState()
console.log('[5] 清空后:', JSON.stringify(st))
check('点清空后内容为空', st.value === '', st.value)
check('清空后仍在搜索态（没被误收起）', st.hasInput === true, JSON.stringify(st))

// 6. Esc：空内容时直接收起
await panel.locator('.mini-search input').press('Escape')
await main.waitForTimeout(500)
st = await readState()
console.log('[6] Esc 后:', JSON.stringify(st))
check('空内容时按 Esc 收起到图标', st.hasInput === false, JSON.stringify(st))

await app.close()
finish()
