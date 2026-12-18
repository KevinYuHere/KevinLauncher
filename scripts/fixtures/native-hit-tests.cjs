'use strict'

const { screen } = require('electron')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const assert = require('node:assert/strict')

// DOM clicks bypass the frameless window's native title-bar hit test.
async function nativeHitTests(win, boxes, expected) {
  if (process.platform !== 'win32') return
  const bounds = win.getContentBounds()
  const handle = win.getNativeWindowHandle()
  const hwnd = handle.length === 8 ? handle.readBigUInt64LE() : handle.readUInt32LE()
  const coordinates = boxes.map(box => {
    const point = screen.dipToScreenPoint({
      x: bounds.x + Math.round(box.x + box.width / 2),
      y: bounds.y + Math.round(box.y + box.height / 2)
    })
    return (point.y << 16) | (point.x & 0xffff)
  })
  const script = `Add-Type -Namespace Fixture -Name Window -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr SendMessageW(System.IntPtr h, uint m, System.IntPtr w, System.IntPtr l);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr SetThreadDpiAwarenessContext(System.IntPtr value);'
[void][Fixture.Window]::SetThreadDpiAwarenessContext([IntPtr](-4))
$h=[IntPtr]::new([Int64]${hwnd})
foreach ($point in @(${coordinates.join(',')})) {
  [Fixture.Window]::SendMessageW($h, 132, [IntPtr]::Zero, [IntPtr]::new([Int64]$point)).ToInt64()
}`
  const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide:true })
  const results = stdout.trim().split(/\s+/).map(Number)
  for (const [index, box] of boxes.entries()) assert.equal(results[index], expected, box.name + ' native hit test')
}

module.exports = nativeHitTests
