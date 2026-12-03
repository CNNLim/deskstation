/**
 * 0.1.98 视觉收口补丁（Browse.tsx）：
 *  · 两个分段控件改用「凹槽色」并去掉描边，让它们看起来是一组
 *  · 刷新 / 预览 改成无边框的次要按钮
 */
import fs from 'node:fs'

const file = 'src/renderer/pages/Browse.tsx'
let s = fs.readFileSync(file, 'utf8')
const before = s
let hits = 0

function rep(a, b) {
  if (!s.includes(a)) {
    console.log('MISS:', JSON.stringify(a.slice(0, 60)))
    return
  }
  s = s.split(a).join(b)
  hits++
}

// 1) 视图切换（缩进 14 空格：display → padding → gap → radius → bg → border）
rep(
  `              display: 'inline-flex',
              padding: 2,
              gap: 1,
              borderRadius: 7,
              background: 'var(--bg-sub)',
              border: '1px solid var(--stroke)',
            }}`,
  `              display: 'inline-flex',
              padding: 2,
              gap: 1,
              borderRadius: 8,
              background: 'var(--bg-trough)',
            }}`,
)

// 2) 图标尺寸切换（缩进 16 空格：display → gap → padding → radius → bg → border）
rep(
  `                display: 'inline-flex',
                gap: 1,
                padding: 2,
                borderRadius: 7,
                background: 'var(--bg-sub)',
                border: '1px solid var(--stroke)',
                flexShrink: 0,`,
  `                display: 'inline-flex',
                gap: 1,
                padding: 2,
                borderRadius: 8,
                background: 'var(--bg-trough)',
                flexShrink: 0,`,
)

// 3) 刷新 / 预览 变次要按钮
rep(`          <button className="btn" onClick={refresh}>`, `          <button className="btn btn--ghost" onClick={refresh}>`)
rep(`          <button
            className="btn"
            onClick={async () => {
              const next = !previewOn`, `          <button
            className="btn btn--ghost"
            onClick={async () => {
              const next = !previewOn`)

fs.writeFileSync(file, s)
console.log('替换成功条数:', hits, '| 文件变化:', before !== s)
