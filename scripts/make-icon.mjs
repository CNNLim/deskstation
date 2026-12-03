/**
 * 生成应用图标：无第三方依赖，纯 Node 手写 PNG / BMP / ICO。
 * 产物：build/icon.png（256）、build/icon.ico（16/20/24/32/40/48/64/128/256）
 *
 * 设计（与 v0.1.98 一致，别擅自改）：
 *   深靛蓝 → 天蓝的对角渐变圆角方块，叠三条**由短到长、由浅到白**的圆角横条
 *   ——「层层收纳、越往下越清楚」的隐喻，也是用户认可的那版形象。
 *
 * 质量要点（这次专门加强的）：
 *   1) 8×8 超采样抗锯齿（原来 4×4，边缘在 16/24px 下会发毛）
 *   2) 每个尺寸单独渲染，条高/间距按整数取整，避免半像素模糊
 *   3) 小尺寸（≤48）用 BMP 帧而不是 PNG：Windows 资源管理器对小图标
 *      优先用 32 位位图帧，PNG 帧在部分场景会被缩放，看着发糊
 */
import { writeFileSync, mkdirSync } from 'node:fs'
import { deflateSync } from 'node:zlib'

const CRC = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}

function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size)
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4)
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

/** 32 位 BMP（ICO 内嵌格式）：BITMAPINFOHEADER + BGRA 自下而上 + AND 掩码 */
function encodeBmp(size, rgba) {
  const header = Buffer.alloc(40)
  header.writeUInt32LE(40, 0)
  header.writeInt32LE(size, 4)
  header.writeInt32LE(size * 2, 8) // XOR + AND 两张图叠起来算高度
  header.writeUInt16LE(1, 12)
  header.writeUInt16LE(32, 14)
  header.writeUInt32LE(0, 16)
  const xorSize = size * size * 4
  const maskRow = Math.ceil(size / 32) * 4
  const andSize = maskRow * size
  header.writeUInt32LE(xorSize + andSize, 20)

  const xor = Buffer.alloc(xorSize)
  for (let y = 0; y < size; y++) {
    const srcRow = size - 1 - y // 自下而上
    for (let x = 0; x < size; x++) {
      const si = (srcRow * size + x) * 4
      const di = (y * size + x) * 4
      xor[di] = rgba[si + 2] // B
      xor[di + 1] = rgba[si + 1] // G
      xor[di + 2] = rgba[si] // R
      xor[di + 3] = rgba[si + 3] // A
    }
  }

  // AND 掩码：32 位图里其实不看它，但格式要求存在；不透明处填 0
  const and = Buffer.alloc(andSize)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const a = rgba[((size - 1 - y) * size + x) * 4 + 3]
      if (a < 128) {
        const byte = y * maskRow + (x >> 3)
        and[byte] |= 0x80 >> (x & 7)
      }
    }
  }

  return Buffer.concat([header, xor, and])
}

const lerp = (a, b, t) => a + (b - a) * t
const mix = (c1, c2, t) => [lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t)]

/** 圆角矩形覆盖率（8×8 超采样抗锯齿） */
function coverage(x, y, w, h, r, px, py) {
  const N = 8
  let hit = 0
  for (let sy = 0; sy < N; sy++) {
    for (let sx = 0; sx < N; sx++) {
      const X = px + (sx + 0.5) / N
      const Y = py + (sy + 0.5) / N
      if (X < x || X > x + w || Y < y || Y > y + h) continue
      const dx = Math.max(x + r - X, 0, X - (x + w - r))
      const dy = Math.max(y + r - Y, 0, Y - (y + h - r))
      if (dx * dx + dy * dy <= r * r) hit++
    }
  }
  return hit / (N * N)
}

function draw(size) {
  const S = size
  const px = new Uint8Array(S * S * 4)
  const pad = Math.max(Math.round(S * 0.06), S >= 32 ? 2 : 1)
  const box = S - pad * 2
  const radius = Math.max(S * 0.22, 1)

  // 深靛蓝 → 天蓝（与 v0.1.98 一致）
  const c0 = [28, 42, 77]
  const c1 = [74, 159, 224]

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = (y * S + x) * 4
      const cov = coverage(pad, pad, box, box, radius, x, y)
      if (cov <= 0) continue
      const t = (x / S) * 0.45 + (y / S) * 0.55
      const [r, g, b] = mix(c0, c1, t)
      px[i] = Math.round(r)
      px[i + 1] = Math.round(g)
      px[i + 2] = Math.round(b)
      px[i + 3] = Math.round(255 * cov)
    }
  }

  /*
   * 三条横条：由短到长、由浅到白。
   *
   * 小尺寸专门处理：16px 上 0.085 条高只有 1.4px，四舍五入会变成 1px 的灰糊，
   * 所以小图标把条高抬到 2px、间距抬到 2px，并让整体垂直居中取整。
   */
  const barH = Math.max(Math.round(S * 0.085), S >= 24 ? 2 : 1)
  const barR = barH / 2
  const tapered = [
    { wRatio: 0.32, alpha: 0.48 },
    { wRatio: 0.44, alpha: 0.72 },
    { wRatio: 0.56, alpha: 0.98 },
  ]
  const gap = Math.max(Math.round(S * 0.06), S >= 24 ? 2 : 1)
  const groupH = barH * 3 + gap * 2
  const top = Math.round((S - groupH) / 2)

  tapered.forEach((bar, idx) => {
    const bw = Math.round(S * bar.wRatio)
    const bh = barH
    const bx = Math.round((S - bw) / 2)
    const by = top + idx * (barH + gap)
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        if (x < bx - 1 || x > bx + bw + 1 || y < by - 1 || y > by + bh + 1) continue
        const cov = coverage(bx, by, bw, bh, barR, x, y)
        if (cov <= 0) continue
        const i = (y * S + x) * 4
        const a = cov * bar.alpha
        const dstA = px[i + 3] / 255
        const outA = a + dstA * (1 - a)
        if (outA <= 0) continue
        for (let k = 0; k < 3; k++) {
          const src = 255
          px[i + k] = Math.round((src * a + px[i + k] * dstA * (1 - a)) / outA)
        }
        px[i + 3] = Math.round(outA * 255)
      }
    }
  })

  return Buffer.from(px)
}

/** 组 ICO：≤48 用 BMP 帧，≥64 用 PNG 帧（Windows 各场景都清晰） */
function ico(sizes) {
  const images = sizes.map((s) => {
    const rgba = draw(s)
    return s <= 48 ? { s, data: encodeBmp(s, rgba) } : { s, data: encodePng(s, rgba) }
  })
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(images.length, 4)

  let offset = 6 + 16 * images.length
  const entries = []
  for (const img of images) {
    const e = Buffer.alloc(16)
    e[0] = img.s >= 256 ? 0 : img.s
    e[1] = img.s >= 256 ? 0 : img.s
    e[2] = 0
    e[3] = 0
    e.writeUInt16LE(1, 4)
    e.writeUInt16LE(32, 6)
    e.writeUInt32LE(img.data.length, 8)
    e.writeUInt32LE(offset, 12)
    entries.push(e)
    offset += img.data.length
  }
  return Buffer.concat([header, ...entries, ...images.map((i) => i.data)])
}

mkdirSync('build', { recursive: true })
const big = draw(256)
writeFileSync('build/icon.png', encodePng(256, big))
const SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256]
writeFileSync('build/icon.ico', ico(SIZES))

// 顺带导出各尺寸 PNG，方便肉眼检查小图标是否清晰
mkdirSync('build/icon-sizes', { recursive: true })
for (const s of SIZES) writeFileSync(`build/icon-sizes/${s}.png`, encodePng(s, draw(s)))

console.log('icon.png:', encodePng(256, big).length, 'bytes')
console.log('icon.ico:', ico(SIZES).length, 'bytes | 尺寸:', SIZES.join(','))
