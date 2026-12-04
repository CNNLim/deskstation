/**
 * 工作区脱敏：把被 git 跟踪的文本文件里的个人信息换成中性占位。
 *
 * 规则在 sanitize-rules.mjs，历史清洗（sanitize-history.mjs）共用同一份。
 *
 * 用法：
 *   node scripts/sanitize.mjs --dry     # 只预演，不写
 *   node scripts/sanitize.mjs           # 真正写入
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { RULES } from './sanitize-rules.mjs'

const DRY = process.argv.includes('--dry')

const files = execFileSync('git', ['ls-files', '-z'], { maxBuffer: 1 << 28 })
  .toString()
  .split('\0')
  .filter(Boolean)

let changed = 0
const report = []

for (const f of files) {
  let buf
  try {
    buf = fs.readFileSync(f)
  } catch {
    continue
  }
  // 二进制跳过（含 NUL 字节）
  if (buf.includes(0)) continue

  const before = buf.toString('utf8')
  let after = before
  const hits = []
  for (const [re, to] of RULES) {
    const m = after.match(re)
    if (m) {
      hits.push(`${m.length}×${String(re).slice(1, 20)}`)
      after = after.replace(re, to)
    }
  }
  if (after === before) continue

  changed += 1
  report.push(`${f}  →  ${hits.join(', ')}`)
  if (!DRY) fs.writeFileSync(f, after, 'utf8')
}

console.log(DRY ? '【预演】将修改以下文件：' : '已修改以下文件：')
for (const r of report) console.log('  ' + r)
console.log(`\n共 ${changed} 个文件`)
