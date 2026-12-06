import { rasterizeMarks, type CutoutMark } from './cutoutMarks'

/**
 * Seeded Random Walker (Grady, 2006), solving for signed corrections to the matte.
 * Solve the weighted graph Laplacian in a bounded neighbourhood. Pixels outside
 * the neighbourhood keep their original alpha, including fine translucent strands.
 */
export function resegmentMarkedSubject(image: ImageData, prior: Uint8ClampedArray, marks: readonly CutoutMark[]) {
  if (!marks.length) throw Error('请先标记要保留或移除的区域')
  const {width, height, data} = image
  if (!width || !height || prior.length !== width * height) throw Error('标记与壁纸尺寸不符')
  const labels = rasterizeMarks(width, height, marks)
  const reach = Math.max(20, Math.min(220, Math.max(width, height) * 0.18))
  let x0 = width, y0 = height, x1 = -1, y1 = -1
  const output = prior.slice()
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x
    if (!data[i * 4 + 3]) output[i] = 0
    if (!labels[i]) continue
    x0 = Math.min(x0, x); x1 = Math.max(x1, x)
    y0 = Math.min(y0, y); y1 = Math.max(y1, y)
  }
  if (x1 < x0) return output
  x0 = Math.max(0, Math.floor(x0 - reach)); x1 = Math.min(width - 1, Math.ceil(x1 + reach))
  y0 = Math.max(0, Math.floor(y0 - reach)); y1 = Math.min(height - 1, Math.ceil(y1 + reach))
  const step = Math.max(1, Math.ceil(Math.max(x1 - x0 + 1, y1 - y0 + 1) / 320))
  const w = Math.ceil((x1 - x0 + 1) / step), h = Math.ceil((y1 - y0 + 1) / step), n = w * h
  const rgb = new Float32Array(n * 3), seeds = new Int8Array(n)
  const cells = new Uint16Array(n), vote = new Int32Array(n)
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const p = y * width + x, i = Math.floor((y - y0) / step) * w + Math.floor((x - x0) / step)
    cells[i]++
    vote[i] += labels[p]
    for (let c = 0; c < 3; c++) rgb[i*3+c] += data[p*4+c]
  }
  const distance = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) rgb[3*i+c] /= cells[i]
    seeds[i] = Math.sign(vote[i])
    distance[i] = seeds[i] ? 0 : Infinity
  }
  // Geometric distance bounds the edit even where two disconnected objects share a colour.
  for (let i = 0; i < n; i++) {
    if (i % w) distance[i] = Math.min(distance[i], distance[i-1] + 1)
    if (i >= w) distance[i] = Math.min(distance[i], distance[i-w] + 1)
  }
  for (let i = n - 1; i >= 0; i--) {
    if (i % w + 1 < w) distance[i] = Math.min(distance[i], distance[i+1] + 1)
    if (i + w < n) distance[i] = Math.min(distance[i], distance[i+w] + 1)
  }
  // Learn the colours of confident, unedited pixels. Strong colour evidence can
  // follow a fine strand even where it is narrower than a cell in the solver.
  const bins = 32, binCount = bins**3
  const fg = new Float64Array(binCount), bg = new Float64Array(binCount)
  const colourBin = (p: number) => (data[p*4] >> 3)*1024 + (data[p*4+1] >> 3)*32 + (data[p*4+2] >> 3)
  let fgCount = 0, bgCount = 0
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const p = y*width+x, i = Math.floor((y-y0)/step)*w + Math.floor((x-x0)/step)
    if (distance[i]*step < reach*0.32 || data[p*4+3] !== 255) continue
    if (prior[p] >= 247) { fg[colourBin(p)]++; fgCount++ }
    else if (prior[p] <= 8) { bg[colourBin(p)]++; bgCount++ }
  }
  const evidence = new Float32Array(binCount)
  if (fgCount >= 16 && bgCount >= 16) {
    for (let r=0; r<bins; r++) for (let g=0; g<bins; g++) for(let b=0; b<bins; b++) {
      const bin = r*1024+g*32+b
      let fore = 0, back = 0
      for (let dr=-1;dr<=1;dr++) for(let dg=-1;dg<=1;dg++) for(let db=-1;db<=1;db++) {
        if (r+dr<0 || r+dr>=bins || g+dg<0 || g+dg>=bins || b+db<0 || b+db>=bins) continue
        const k = bin+dr*1024+dg*32+db, weight = (dr ? 1:2)*(dg ? 1:2)*(db ? 1:2)
        fore += fg[k]*weight; back += bg[k]*weight
      }
      if (fore+back < 32) continue
      const f = fore/fgCount, bkg = back/bgCount
      evidence[bin]=(f-bkg)/(f+bkg)
    }
  }
  const right = new Float32Array(n), down = new Float32Array(n)
  function affinity(i: number, j: number) {
    let contrast = 0
    for (let c = 0; c < 3; c++) contrast += (rgb[i*3+c] - rgb[j*3+c]) ** 2
    return 0.0001 + Math.exp(-contrast / (3 * 2 * 18 ** 2))
  }
  const strength = new Float32Array(n), fixed = new Uint8Array(n), correction = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    if (i % w + 1 < w) right[i] = affinity(i, i + 1)
    if (i + w < n) down[i] = affinity(i, i + w)
    const fraction = distance[i] * step / reach
    strength[i] = 0.0002 + 0.12 * Math.min(1, fraction) ** 4
    correction[i] = seeds[i]
    fixed[i] = Number(!!seeds[i] || fraction >= 1)
  }
  // Red-black SOR solves the Dirichlet system without a sparse matrix or per-pixel objects.
  for (let iteration = 0; iteration < 140; iteration++) {
    let change = 0
    for (let parity = 0; parity < 2; parity++) for (let y = 0; y < h; y++) {
      for (let x = (y + parity) % 2; x < w; x += 2) {
        const i = y*w+x
        if (fixed[i]) continue
        const a = x ? right[i-1] : 0, b = right[i], c = y ? down[i-w] : 0, d = down[i]
        const sum = (x ? a * correction[i-1] : 0) + (b ? b * correction[i+1] : 0)
          + (y ? c * correction[i-w] : 0) + (d ? d * correction[i+w] : 0)
        const delta = sum / (a+b+c+d+strength[i]) - correction[i]
        correction[i] += 1.70 * delta
        change = Math.max(change, Math.abs(delta))
      }
    }
    if (change < 0.0003) break
  }
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const p = y*width+x
    if (!data[p*4+3]) continue
    if (labels[p]) { output[p] = labels[p] > 0 ? 255 : 0; continue }
    const gx = Math.max(0, (x-x0+0.5)/step-0.5), gy = Math.max(0,(y-y0+0.5)/step-0.5)
    const left = Math.floor(gx), top = Math.floor(gy), fx = gx-left, fy = gy-top
    let adjustment = 0, total = 0
    for (let dy = 0; dy <= 1; dy++) for (let dx = 0; dx <= 1; dx++) {
      const weight = (dx ? fx : 1-fx) * (dy ? fy : 1-fy)
      if (!weight) continue
      const i = Math.min(h-1,top+dy)*w+Math.min(w-1,left+dx)
      let difference = 0
      for (let c = 0; c < 3; c++) difference += (data[p*4+c] - rgb[i*3+c]) ** 2
      const bilateral = weight / (1 + difference / (3 * 18 ** 2)) ** 2
      adjustment += bilateral * correction[i]
      total += bilateral
    }
    if (total) {
      let bias = Math.max(-1, Math.min(1, 1.8 * adjustment / total))
      const support = evidence[colourBin(p)] * Math.sign(bias)
      if (support < 0) bias *= 1+support
      else {
        const local = Math.max(0,1-distance[top*w+left]*step/reach)
        const strength = Math.max(Math.abs(bias),Math.min(1,local*2)*support**3)
        bias = Math.sign(bias)*strength
      }
      if (fgCount >= 16 && bgCount >= 16 && prior[p] > 8 && prior[p] < 247)
        bias *= 0.25 + 0.75*(2*prior[p]/255-1)**2
      output[p] = prior[p] + (bias > 0 ? 255-prior[p] : prior[p]) * bias
    }
  }
  return output
}
