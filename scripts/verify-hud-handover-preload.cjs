'use strict'

// Dedicated bridge for scripts/verify-hud-handover.cjs. It is intentionally not
// the production preload: the verifier owns an isolated offscreen window and
// only needs the narrow frame channel.
const { ipcRenderer } = require('electron')

window.kevinHud = {
  onFrame(listener) {
    const handler = (_event, frame) => listener(frame)
    ipcRenderer.on('kevinHud:frame', handler)
    return () => ipcRenderer.removeListener('kevinHud:frame', handler)
  },
  ready() {
    return Promise.resolve(null)
  }
}
