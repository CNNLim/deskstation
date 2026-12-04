/**
 * 用同一套替换表清洗 git 历史里所有文本对象。
 *
 * 背景：filter-branch 在这台机器上不可用（MSYS 路径），
 * 所以走 fast-export → 改 data 块 → fast-import 的通道。
 *
 * 规则从 sanitize.mjs 复用，避免两处规则漂移。
 *
 * 用法：
 *   git fast-export --all --signed-tags=strip > /tmp/h1.fi
 *   node scripts/sanitize-history.mjs /tmp/h1.fi /tmp/h2.fi
 *   git init 新目录 && cd 新目录 && git fast-import < /tmp/h2.fi
 */
import fs from 'node:fs'
import { RULES } from './sanitize-rules.mjs'

const [, , inPath, outPath] = process.argv
if (!inPath || !outPath) {
  console.error('用法: node scripts/sanitize-history.mjs <in.fi> <out.fi>')
  process.exit(1)
}

const buf = fs.readFileSync(inPath)
const chunks = []
let i = 0
let touched = 0
let scanned = 0

while (i < buf.length) {
  const nl = buf.indexOf(0x0a, i)
  if (nl < 0) {
    chunks.push(buf.subarray(i))
    break
  }
  const line = buf.subarray(i, nl).toString('utf8')

  const dm = /^data (\d+)$/.exec(line)
  if (dm) {
    const len = Number(dm[1])
    const body = buf.subarray(nl + 1, nl + 1 + len)
    scanned += 1

    let out = body
    // 含 NUL 的当二进制，原样保留（图片等）
    if (!body.includes(0)) {
      const text = body.toString('utf8')
      let next = text
      for (const [re, to] of RULES) next = next.replace(re, to)
      if (next !== text) {
        out = Buffer.from(next, 'utf8')
        touched += 1
      }
    }

    // 只写新的 data 头；原来的头若也写进去，会出现两个头导致 fast-import 报错
    chunks.push(Buffer.from(`data ${out.length}\n`, 'utf8'))
    chunks.push(out)
    i = nl + 1 + len
    if (buf[i] === 0x0a) {
      chunks.push(buf.subarray(i, i + 1))
      i += 1
    }
    continue
  }

  chunks.push(buf.subarray(i, nl + 1))
  i = nl + 1
}

fs.writeFileSync(outPath, Buffer.concat(chunks))
console.log(`扫描 data 块: ${scanned} 个，其中被改写: ${touched} 个`)
console.log(`输入 ${(buf.length / 1024 / 1024).toFixed(1)} MB → 输出 ${(fs.statSync(outPath).size / 1024 / 1024).toFixed(1)} MB`)
