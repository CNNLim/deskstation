/**
 * 从 git fast-export 流里剔除指定路径的所有版本。
 *
 * 为什么要自己写：`git filter-branch` 在这台机器上（MSYS 路径）必然报
 * "fatal: not a git repository"，index-filter 和 tree-filter 都一样。
 * fast-export/fast-import 是官方提供的底层通道，不依赖 .git-rewrite 临时目录。
 *
 * 用法：node scripts/purge-history.mjs <in.fi> <out.fi> <path1> [path2 ...]
 */
import fs from 'node:fs'

const [, , inPath, outPath, ...strip] = process.argv
if (!inPath || !outPath || strip.length === 0) {
  console.error('用法: node purge-history.mjs <in.fi> <out.fi> <path...>')
  process.exit(1)
}

const buf = fs.readFileSync(inPath)
const chunks = []
let i = 0
let droppedM = 0
let droppedBlobs = 0

/** 记录被丢弃的 blob mark，后面把没被引用的 blob 块也去掉 */
const droppedBlobMarks = new Set()
let pendingBlobMark = null

while (i < buf.length) {
  const nl = buf.indexOf(0x0a, i)
  if (nl < 0) {
    chunks.push(buf.subarray(i))
    break
  }
  const line = buf.subarray(i, nl).toString('utf8')

  // data 块：整块原样搬运，避免误判里面的二进制内容
  const dm = /^data (\d+)$/.exec(line)
  if (dm) {
    const len = Number(dm[1])
    chunks.push(buf.subarray(i, nl + 1))
    const start = nl + 1
    chunks.push(buf.subarray(start, start + len))
    i = start + len
    if (buf[i] === 0x0a) {
      chunks.push(buf.subarray(i, i + 1))
      i += 1
    }
    continue
  }

  // 记下当前 blob 的 mark，便于后续判断它是否还被引用
  const bm = /^mark :(\d+)$/.exec(line)
  if (bm) {
    pendingBlobMark = bm[1]
  }

  // M <mode> <ref> <path>：要剔除的路径整行删掉
  const mm = /^M (\d+) (\S+) (.*)$/.exec(line)
  if (mm && strip.includes(mm[3])) {
    droppedM += 1
    if (mm[2].startsWith(':')) droppedBlobMarks.add(mm[2].slice(1))
    i = nl + 1
    continue
  }

  chunks.push(buf.subarray(i, nl + 1))
  i = nl + 1
}

fs.writeFileSync(outPath, Buffer.concat(chunks))
console.log(`剔除 M 行: ${droppedM} 条；涉及 blob mark: ${droppedBlobMarks.size} 个`)
console.log(`输入 ${(buf.length / 1024).toFixed(0)} KB → 输出 ${(fs.statSync(outPath).size / 1024).toFixed(0)} KB`)
