import type { AppEntry, GachaPoolStat, GachaRecord } from '@shared/types'
import { bitmap } from './annualSnapshot'
import { backgroundUrl, defaultIconUrl, iconUrl } from './media'

/** Four geometric print treatments share the surrounding card's appearance tokens. */
function stamp(ctx: CanvasRenderingContext2D, motif: string, ink: string) {
  ctx.save()
  ctx.translate(1060, 284)
  ctx.strokeStyle = ctx.fillStyle = ink
  ctx.lineWidth = 1.5
  ctx.globalAlpha = .78
  if (motif === 'grid') {
    for (let i = -6; i <= 6; ++i) {
      for (let j = -6; j <= 6; ++j) {
        const r = Math.abs(i) + Math.abs(j)
        ctx.globalAlpha = r === 6 || r === 5 ? .96 : r > 7 ? .14 : .36
        ctx.fillRect(i * 13 - 4, j * 13 - 4, 8, 8)
      }
    }
  } else if (motif === 'prism') {
    for (let i = 0; i < 6; i++) {
      ctx.rotate(Math.PI / 3)
      ctx.beginPath()
      ctx.moveTo(0, -90)
      ctx.lineTo(28, -36)
      ctx.lineTo(-23, -35)
      ctx.closePath()
      ctx.stroke()
      ctx.globalAlpha = .08 + i * .045
      ctx.fill()
      ctx.globalAlpha = .85
    }
  } else if (motif === 'constellation') {
    for (let i = 0; i < 6; i++) {
      ctx.rotate(Math.PI / 3)
      ctx.beginPath()
      ctx.moveTo(0, -86)
      ctx.lineTo(74.5, -43)
      ctx.lineTo(0, 0)
      ctx.stroke()
      ctx.beginPath()
      ctx.arc(0, -86, 5, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.rotate(-.45)
    ctx.beginPath()
    ctx.ellipse(0, 0, 99, 30, 0, 0, Math.PI * 2)
    ctx.stroke()
  } else {
    for (const angle of [-.6, .6, Math.PI / 2]) {
      ctx.beginPath()
      ctx.ellipse(0, 0, 87, 39, angle, 0, Math.PI * 2)
      ctx.stroke()
    }
  }
  ctx.restore()
}

export async function paintTicket(canvas: HTMLCanvasElement, entry: AppEntry, pool: GachaPoolStat,
  row: GachaRecord, serial: number, signal: AbortSignal, picture?: string) {
  const ctx = canvas.getContext('2d')!
  const wall = picture ?? backgroundUrl(entry.wallpapers[entry.wallpaperIndex]?.file ?? null)
  const [image, icon] = await Promise.all([
    wall ? bitmap(wall, !picture, signal).catch(() => null) : null,
    bitmap(iconUrl(entry.iconFile) ?? defaultIconUrl(), false, signal).catch(() => null)
  ])
  try {
    signal.throwIfAborted()
    const style = getComputedStyle(canvas)
    const motif = style.getPropertyValue('--ticket-emblem').trim()
    const accent = style.getPropertyValue('--draw-color').trim() || entry.themeColor || '#697aea'
    const foil = style.color
    const angular = motif === 'grid' || motif === 'prism'
    ctx.reset()
    const grad = ctx.createLinearGradient(0, 0, 1160, 720)
    grad.addColorStop(0, '#10132b')
    grad.addColorStop(.92, accent)
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, 1200, 720)
    if (image) {
      const scale = Math.max(1200 / image.width, 720 / image.height)
      const w = image.width * scale, h = image.height * scale
      ctx.drawImage(image, (1200 - w) / 2, (720 - h) / 2, w, h)
    }
    const shade = ctx.createLinearGradient(0, 510, 1100, 20)
    shade.addColorStop(0, 'rgba(10, 14, 35, .98)')
    shade.addColorStop(.55, 'rgba(11, 13, 32, .59)')
    shade.addColorStop(1, 'rgba(13, 15, 38, .18)')
    ctx.fillStyle = shade
    ctx.fillRect(0, 0, 1200, 720)
    ctx.strokeStyle = foil
    ctx.lineWidth = 1.6
    ctx.globalAlpha = .68
    ctx.beginPath()
    ctx.roundRect(28, 28, 1144, 664, angular ? 0 : 26)
    ctx.stroke()
    if (motif === 'grid') {
      for (let i = 0; i < 28; i++) ctx.strokeRect(780 + i*4, 465 - i*14, 42, 1)
      ctx.fillStyle = foil
      for (let x = 80; x < 440; x += 12) ctx.fillRect(x, 644, 5, 4)
    } else {
      ctx.globalAlpha = image ? .17 : .36
      ctx.save()
      ctx.translate(746, 366)
      for (let i = 0; i < 3; i++) {
        ctx.beginPath()
        if (motif === 'prism') {
          ctx.rotate(.46)
          ctx.moveTo(0, -258)
          ctx.lineTo(222, 129)
          ctx.lineTo(-222, 129)
          ctx.closePath()
        } else ctx.ellipse(0, 0, 256, 52 + i*22, -.37 - i*.4, 0, Math.PI * 2)
        ctx.stroke()
      }
      ctx.restore()
      ctx.fillStyle = foil
      for (let i = 0; i < 36; i++) {
        const size = i % 7 === 0 ? 4 : 2
        ctx.fillRect(458 + i * 91 % 418, 75 + i * i * 83 % 571, size, size)
      }
    }
    ctx.globalAlpha = 1
    ctx.fillStyle = '#13192eaa'
    ctx.fillRect(948, 0, 252, 720)
    ctx.setLineDash([5, 9])
    ctx.beginPath()
    ctx.moveTo(948, 30); ctx.lineTo(948, 690); ctx.stroke()
    ctx.setLineDash([])
    if (icon) {
      ctx.save()
      ctx.beginPath()
      ctx.roundRect(80, 78, 70, 70, 18); ctx.clip()
      ctx.drawImage(icon, 80, 78, 70, 70)
      ctx.restore()
    }
    const label = (s: string, x: number, y: number, font: string, color = '#fff9ec', width = 810) => {
      ctx.font = font
      ctx.fillStyle = color
      ctx.fillText(s, x, y, width)
    }
    label(entry.name, icon ? 172 : 80, 124, 'bold 32px sans-serif', undefined, 712)
    label('✦   M E M O R Y    T I C K E T', 80, 264, 'bold 20px sans-serif', foil)
    label(row.itemName || row.itemId || '未记录名称', 76, 394, angular ? 'bold 96px sans-serif' : 'bold 100px SimSun, serif')
    const unit = pool.unit === 'claim' ? '次申领' : '抽'
    const interval = row.pityAtPull ? '   /   记录内第 ' + row.pityAtPull + ' ' + unit : ''
    label(pool.bannerName + interval, 82, 467, '32px sans-serif')
    label(row.time, 82, 613, '30px monospace')
    ctx.textAlign = 'center'
    label('相遇纪念', 1060, 119, 'bold 26px sans-serif')
    stamp(ctx, motif, foil)
    label('✦', 1060, 305, '64px serif', foil)
    label(pool.game === 'zzz' ? 'S 级' : (pool.game === 'arknights' ? 6 : pool.topRank) + ' 星',
      1060, 420, 'bold 36px sans-serif', foil)
    label('Nº ' + String(serial).padStart(4, '0'), 1060, 535, 'bold 24px monospace')
    label('KevinLauncher', 1060, 615, 'bold 20px sans-serif')
    ctx.textAlign = 'start'
    return !!image
  } finally {
    image?.close()
    icon?.close()
  }
}
