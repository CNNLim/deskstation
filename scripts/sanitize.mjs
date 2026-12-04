/**
 * 脱敏：把仓库文本文件里的个人信息替换成中性占位。
 *
 * 只处理「被 git 跟踪的文本文件」（含 NUL 的二进制跳过），
 * 替换表集中在下面，改一处即可复用。
 *
 * 用法：
 *   node scripts/sanitize.mjs --dry     # 只看会改哪些文件
 *   node scripts/sanitize.mjs           # 真正写入
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'

const DRY = process.argv.includes('--dry')

/** 替换表：顺序有意义（先长后短，避免半截匹配） */
export const RULES = [
  // Windows 用户目录 → 中性占位（文档里读起来仍然像真实路径）
  [/C:\\Users\\<用户名>/gi, 'C:\\Users\\<用户名>'],
  [/C:\/Users\/<用户名>/gi, 'C:/Users/<用户名>'],
  [/\/c\/Users\/<用户名>/gi, '/c/Users/<用户名>'],
  // 双反斜杠写法（JS 字符串里常见：'C:\\Users\\<用户名>'）
  [/Users(\\\\|\\|\/|\/)CNNLim/gi, 'Users$1<用户名>'],
  // 用户真实的文件夹名（曾被当成测试路径）
  [/示例项目/g, '示例项目'],
  // QQ 邮箱
  [/<QQ号>@qq\.com/gi, 'feedback@example.com'],
  [/<QQ号>/g, '<QQ号>'],
  // 个人文件名（曾作为测试数据的真实文档）
  [/示例文档/g, '示例文档'],
  [/示例演示/gi, '示例演示'],
  [/示例简历/gi, '示例简历'],
]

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
      hits.push(`${m.length}×${re.source.slice(0, 22)}`)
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
