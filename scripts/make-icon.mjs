/**
 * 生成应用图标：无第三方依赖，纯 Node 手写 PNG + ICO。
 * 产物：build/icon.png（256）、build/icon.ico（16/24/32/48/64/128/256 多尺寸）
 *
 * 设计：夜空到天蓝的对角渐变圆角方块 + 三层白色卡片条（隐喻「一层收纳、逐层可见」）
 * 小尺寸下三层横条仍可辨认，不会糊成一团。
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
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0
  const raw = Buffer.alloc((size * 4 + 1) * size)
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0 // filter none
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4)
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const lerp = (a, b, t) => a + (b - a) * t
const mix = (c1, c2, t) => [lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t)]

// 圆角矩形覆盖率（4x4 超采样抗锯齿）
function coverage(x, y, w, h, r, px, py) {
  let hit = 0
  for (let sy = 0; sy < 4; sy++) {
    for (let sx = 0; sx < 4; sx++) {
      const X = px + (sx + 0.5) / 4
      const Y = py + (sy + 0.5) / 4
      if (X < x || X > x + w || Y < y || Y > y + h) continue
      const dx = Math.max(x + r - X, 0, X - (x + w - r))
      const dy = Math.max(y + r - Y, 0, Y - (y + h - r))
      if (dx * dx + dy * dy <= r * r) hit++
    }
  }
  return hit / 16
}

function draw(size) {
  const px = new Uint8Array(size * size * 4)
  const S = size
  const pad = Math.round(S * 0.06)
  const box = S - pad * 2
  const radius = Math.round(S * 0.22)

  // 对齐用户提供的 App 图标：蓝色圆角方块 + 三条等宽白色横条
  const c0 = [86, 141, 230]
  const c1 = [52, 104, 200]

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

  // 三条等宽白条，垂直居中均分（对齐用户提供的 App 图标）
  const barH = Math.max(Math.round(S * 0.095), S >= 24 ? 3 : 1)
  const barR = barH / 2
  const gap = Math.max(Math.round(S * 0.075), 2)
  const groupH = barH * 3 + gap * 2
  const firstY = Math.round((S - groupH) / 2)
  const bars = [0, 1, 2].map((i) => ({
    wRatio: 0.54,
    yRatio: (firstY + i * (barH + gap)) / S,
    alpha: 0.97,
  }))

  for (const bar of bars) {
    const bw = Math.round(S * bar.wRatio)
    const bh = barH
    const bx = Math.round((S - bw) / 2)
    const by = Math.round(S * bar.yRatio)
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
  }
  return Buffer.from(px)
}

function ico(sizes) {
  const images = sizes.map((s) => ({ s, png: encodePng(s, draw(s)) }))
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(images.length, 4)
  let offset = 6 + images.length * 16
  const entries = []
  for (const img of images) {
    const e = Buffer.alloc(16)
    e[0] = img.s >= 256 ? 0 : img.s
    e[1] = img.s >= 256 ? 0 : img.s
    e[2] = 0
    e[3] = 0
    e.writeUInt16LE(1, 4)
    e.writeUInt16LE(32, 6)
    e.writeUInt32LE(img.png.length, 8)
    e.writeUInt32LE(offset, 12)
    offset += img.png.length
    entries.push(e)
  }
  return Buffer.concat([header, ...entries, ...images.map((i) => i.png)])
}

mkdirSync('build', { recursive: true })
const png256 = encodePng(256, draw(256))
writeFileSync('build/icon.png', png256)
writeFileSync('build/icon.ico', ico([16, 24, 32, 48, 64, 128, 256]))
console.log('icon.png:', png256.length, 'bytes')
console.log('icon.ico:', (await import('node:fs')).statSync('build/icon.ico').size, 'bytes')
