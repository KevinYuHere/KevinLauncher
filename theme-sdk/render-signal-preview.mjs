import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { deflateSync, crc32 } from 'node:zlib'

// A deterministic, dependency-free cover for the redesigned Signal Deck:
// square geometry, one left light and a fixed slow binary rain.
const root = fileURLToPath(new URL('./creators.signal-deck/', import.meta.url))
const W = 1200, H = 600
const A = [23, 70, 140]
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t))
const clamp = v => Math.max(0, Math.min(255, Math.round(v)))
const hash = n => {
  const x = Math.sin(n * 193.93 + 19.3) * 41891.114
  return x - Math.floor(x)
}
const rows = Buffer.alloc(H * (1 + W * 3))
for (let y = 0; y < H; y++) {
  const row = y * (1 + W * 3)
  rows[row] = 0
  for (let x = 0; x < W; x++) {
    const u = x / W, v = y / H
    let color = mix([5, 11, 23], [9, 26, 49], 1 - v)
    // Thin geometric grid.
    if (x % 64 === 0 || y % 48 === 0) color = mix(color, A, 0.18)
    // Fixed slow rain: only short vertical bits, never a wave.
    const column = Math.floor(x / 19)
    const phase = hash(column + 3)
    const travel = (v * H + phase * H) % 22
    if (x % 19 < 2 && travel < 8 && hash(column * 31 + Math.floor(y / 11)) > 0.42) {
      const fade = 1 - travel / 8
      color = mix(color, A, 0.22 + fade * 0.38)
      if (travel < 2) color = mix(color, [210, 235, 255], 0.62)
    }
    // One bright left line with an inward gradient inside its own rectangle.
    if (x >= 56 && x < 59) color = mix(color, [210, 235, 255], 0.9)
    else if (x >= 59 && x < 150) color = mix(color, A, 0.34 * (1 - (x - 59) / 91))
    // Square wireframe and corner ticks.
    const inset = 154, top = 76, right = W - 154, bottom = H - 76
    if ((x >= inset && x <= right && (Math.abs(y - top) < 1 || Math.abs(y - bottom) < 1)) ||
        (y >= top && y <= bottom && (Math.abs(x - inset) < 1 || Math.abs(x - right) < 1))) {
      color = mix(color, A, 0.62)
    }
    if ((x === inset || x === right) && (y === top || y === bottom)) color = [210, 235, 255]
    // Subtle vignette so the square frame reads first.
    const edge = Math.min(u, 1 - u, v, 1 - v)
    color = mix([2, 5, 11], color, Math.max(0, Math.min(1, edge * 7)))
    const i = row + 1 + x * 3
    rows[i] = clamp(color[0])
    rows[i + 1] = clamp(color[1])
    rows[i + 2] = clamp(color[2])
  }
}
function chunk(name, data) {
  const out = Buffer.alloc(data.length + 12)
  out.writeUInt32BE(data.length)
  out.write(name, 4)
  data.copy(out, 8)
  out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4)
  return out
}
const header = Buffer.alloc(13)
header.writeUInt32BE(W, 0)
header.writeUInt32BE(H, 4)
header[8] = 8
header[9] = 2
await writeFile(
  root + 'preview.png',
  Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0))
  ])
)
console.log('Rendered creators.signal-deck/preview.png')
