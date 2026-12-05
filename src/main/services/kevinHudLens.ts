import { spawn, type ChildProcess } from 'node:child_process'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import type { KevinHudFrame } from '@shared/kevinHud'
import { hudLensGeometry, DEFAULT_CRYSTAL_REFRACTION } from '@shared/hudOptics'
import { log } from './logger'

/** Owns only the OS-composited optical underlay of this single HUD window. */
export class KevinHudLens {
  private child?: ChildProcess
  private key = ''

  sync(win: BrowserWindow, frame: KevinHudFrame) {
    const faces = frame.themeSkin?.facets
    const opacity = Math.round(frame.config.backgroundOpacity * 255)
    const refraction = frame.themeSkin?.optics?.refraction ?? DEFAULT_CRYSTAL_REFRACTION
    if (
      process.platform !== 'win32' ||
      !faces?.length ||
      !opacity ||
      frame.phase === 'exit' ||
      !win.isVisible()
    ) {
      this.close()
      return
    }
    const geometry = hudLensGeometry(faces, refraction)
    const key = [opacity, geometry].join('/')
    if (key === this.key) return
    this.close()
    this.key = key
    try {
      const handle = win.getNativeWindowHandle()
      const hwnd = handle.length === 8 ? handle.readBigUInt64LE() : BigInt(handle.readUInt32LE())
      const child = spawn(join(__dirname, '../native/KevinHudLens.exe'), ['--lens', String(hwnd), String(process.pid), String(opacity), geometry],
        {windowsHide:true, stdio:['pipe','ignore','ignore']})
      this.child = child
      child.on('error', error => { if (this.child === child) log('kevin hud: refraction unavailable', error) })
      child.on('exit', code => {
        if (this.child !== child) return
        this.child = undefined
        if (code) log('kevin hud: refraction unavailable', code)
      })
    } catch (error) { log('kevin hud: cannot initialize refraction', error) }
  }

  close() {
    this.key = ''
    const child = this.child
    this.child = undefined
    // The helper also sees EOF on a launcher crash. Explicit shutdown destroys
    // the native window immediately when a theme is switched or the HUD exits.
    if (child) { child.stdin?.end(); child.kill() }
  }
}
