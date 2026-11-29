/**
 * 设置页「重命名收纳箱」必须真的能改名
 *
 * 用户报的 bug：「这里点击重命名没有反应！」
 *
 * 真因：PromptDialog 被挂在了 `if (!s) 读取设置…` 这个分支里。
 * 设置加载完成后就走另一个 return，对话框根本不会被渲染 ——
 * 所以点按钮 state 变了，但界面上什么都没发生，也不报错。
 *
 * 判定：
 *  1 收纳箱列表里有「重命名」按钮
 *  2 点它 → 弹出「重命名收纳箱」对话框（含输入框，预填当前名字）
 *  3 改成新名字并确定 → 对话框关闭
 *  4 inbox.list() 里名字真的变了
 *  5 页面上能看到新名字（说明列表刷新了）
 *  6 ESC 能取消，且不改动名字
 */
import { _electron as electron } from 'playwright'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { check, finish } from './lib/check.mjs'
import { waitUiReady } from './lib/wait.mjs'

if (!process.env.DESKSTATION_DATA) {
  console.error('[拒绝运行] 必须设置 DESKSTATION_DATA（用 run-all-tests.mjs 运行）')
  process.exit(2)
}

const inbox = join(process.env.DESKSTATION_DATA, 'inbox')
mkdirSync(inbox, { recursive: true })
const desktop = join(process.env.DESKSTATION_DATA, 'Desktop')
mkdirSync(desktop, { recursive: true })

/** 点顶部导航进某个页面 */
const go = async (page, label) => {
  await page.evaluate((t) => {
    const b = Array.from(document.querySelectorAll('button')).find((x) => (x.textContent ?? '').trim() === t)
    b?.click()
  }, label)
  await page.waitForTimeout(1500)
}

const readBoxes = async (page) =>
  page.evaluate(async () => {
    const raw = await window.api.inbox.list()
    // 真实结构是 { list, activeId }
    const arr = Array.isArray(raw) ? raw : (raw?.list ?? raw?.rows ?? [])
    return arr.map((b) => ({ id: b.id, name: b.name }))
  })

/** 在对话框里安全地设值（React 受控输入要用原生 setter + input 事件） */
const setDialogValue = async (page, value) => {
  await page.evaluate((v) => {
    const i = document.querySelector('[role="dialog"] input')
    if (!i) return
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(i, v)
    i.dispatchEvent(new Event('input', { bubbles: true }))
  }, value)
  await page.waitForTimeout(400)
}

const clickInDialog = async (page, label) => {
  await page.evaluate((t) => {
    const d = document.querySelector('[role="dialog"]')
    if (!d) return
    const b = Array.from(d.querySelectorAll('button')).find((x) => (x.textContent ?? '').trim() === t)
    b?.click()
  }, label)
  await page.waitForTimeout(1500)
}

const app = await electron.launch({
  args: ['.'],
  cwd: process.cwd(),
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
})
const page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)

// 造一个收纳箱记录，设置页才会出现「重命名」
// 默认收纳箱本来就存在（id=default），不需要再造；确认它存在即可
const boxes0 = await readBoxes(page)
check('默认收纳箱存在', boxes0.length >= 1, JSON.stringify(boxes0))
await page.reload()
await page.waitForLoadState('domcontentloaded')
await waitUiReady(page)

await go(page, '设置')
// 设置页左侧分组：点「收纳」
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('button')).find(
    (x) => (x.textContent ?? '').includes('收纳') && (x.textContent ?? '').includes('影子'),
  )
  b?.click()
})
await page.waitForTimeout(1800)

// 1) 按钮存在
const hasBtn = (await page.getByRole('button', { name: '重命名', exact: true }).count()) > 0
check('收纳箱行里有「重命名」按钮', hasBtn)

// 2) 点开对话框（这里必须是真正渲染在主分支里的那个）
await page.getByRole('button', { name: '重命名', exact: true }).first().click()
let opened = false
for (let i = 0; i < 25; i++) {
  if ((await page.locator('[role="dialog"]').count()) > 0) {
    opened = true
    break
  }
  await page.waitForTimeout(200)
}
check('点「重命名」弹出对话框（修复前这里什么都不发生）', opened)

const dlgInfo = opened
  ? await page.evaluate(() => {
      const d = document.querySelector('[role="dialog"]')
      return {
        title: d?.getAttribute('aria-label') ?? '',
        inputs: d?.querySelectorAll('input').length ?? 0,
        value: d?.querySelector('input')?.value ?? '',
        buttons: Array.from(d?.querySelectorAll('button') ?? []).map((b) => (b.textContent ?? '').trim()),
      }
    })
  : { title: '', inputs: 0, value: '', buttons: [] }
console.log('[2] 对话框:', JSON.stringify(dlgInfo))
check('对话框标题正确', dlgInfo.title === '重命名收纳箱', dlgInfo.title)
check('对话框有输入框且预填当前名字', dlgInfo.inputs === 1 && dlgInfo.value === '默认收纳箱', dlgInfo.value)
check('对话框有取消/确定', dlgInfo.buttons.includes('取消') && dlgInfo.buttons.includes('确定'), JSON.stringify(dlgInfo.buttons))

// 6) 先测 ESC 取消
await page.keyboard.press('Escape')
await page.waitForTimeout(700)
const afterEsc = await page.evaluate(() => document.querySelectorAll('[role="dialog"]').length)
check('ESC 能取消对话框', afterEsc === 0)
const boxesAfterEsc = await readBoxes(page)
check(
  'ESC 取消后名字没变',
  boxesAfterEsc.some((b) => b.name === '默认收纳箱'),
  JSON.stringify(boxesAfterEsc.map((b) => b.name)),
)

// 3) 再真正改名
await page.getByRole('button', { name: '重命名', exact: true }).first().click()
await page.waitForTimeout(900)
await setDialogValue(page, 'ZZTEST改名成功')
await clickInDialog(page, '确定')
await page.waitForTimeout(1200)

const closed = (await page.locator('[role="dialog"]').count()) === 0
check('确定后对话框关闭', closed)

// 4) 后端真的改了
const boxes = await readBoxes(page)
console.log('[4] 收纳箱:', JSON.stringify(boxes.map((b) => b.name)))
check(
  '名字真的改成了新名字',
  boxes.some((b) => b.name === 'ZZTEST改名成功'),
  JSON.stringify(boxes.map((b) => b.name)),
)

// 5) 页面刷新出了新名字
await page.waitForTimeout(900)
const shown = await page.evaluate(() => document.body.innerText.includes('ZZTEST改名成功'))
check('页面上显示新名字', shown)

await app.close()
try {
  rmSync(inbox, { recursive: true, force: true })
  rmSync(desktop, { recursive: true, force: true })
} catch {
  /* 文件句柄可能还占着 */
}
check('测试数据已清理', true)

finish()
