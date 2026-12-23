// Offline component acceptance. No live profile, network, tray or visible windows.
const electron = require('electron')
const { buildSync } = require('esbuild')
const { mkdtempSync, rmSync, writeFileSync, readFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { tmpdir } = require('node:os')
const assert = require('node:assert/strict')
// Run with node so the profile can be removed after Chromium releases its file locks.
if (!process.versions.electron) {
  const dir = mkdtempSync(join(tmpdir(), 'kl-reminder-layout-'))
  try {
    const result = require('node:child_process').spawnSync(electron, [__filename, dir],
      { stdio: 'inherit', timeout: 75000, windowsHide: true })
    if (result.error) throw result.error
    process.exitCode = result.status ?? 1
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
  return
}
const { app, BrowserWindow } = electron
const dir = process.argv[2]
const root = resolve(__dirname, '..')
app.setPath('userData', dir)
app.on('window-all-closed', () => {})

async function check() {
  const jsx = `
    import {createRoot} from 'react-dom/client'
    import DailyReminderSettings from './src/renderer/src/components/DailyReminderSettings'
    import Collapse from './src/renderer/src/components/Collapse'
    import {DEFAULT_REMINDER_OPTIONS} from './src/shared/dailyReminders'
    const data = { options: DEFAULT_REMINDER_OPTIONS, apps: ['原神', '非常长的第二个应用名称'.repeat(4)].map((name, i) => ({
      id: String(i), name, configured: true,
      rule: { enabled: true, at: 1200, reset: 240, urgent: true, lead: 36 }, reason: 'quiet'
    })) }
    window.api = {
      onReminder: () => () => {}, onAppsChanged: () => () => {}, reminderStatus: async () => data,
      editReminder: async command => {
        window.lastEdit = command
        return data
      }
    }
    createRoot(document.getElementById('root')).render(<div className="page"><div className="page-body">
      <div className="settings"><Collapse open><DailyReminderSettings id="0" onSelect={()=>{}} onHome={()=>{}} /></Collapse></div>
    </div></div>)
  `
  buildSync({ stdin: { contents: jsx, loader: 'tsx', resolveDir: root }, bundle: true,
    jsx: 'automatic', alias: { '@shared': join(root, 'src/shared') }, outfile: join(dir, 'test.js') })
  const css = ['main', 'kevin-hud-settings'].map(name =>
    readFileSync(join(root, 'src/renderer/src/assets', name + '.css'), 'utf8')).join('\n')
  writeFileSync(join(dir, 'index.html'), '<meta charset="utf-8"><style>' + css +
    '.page {position:relative;width:100%;height:100vh;overflow:auto} .page-body {margin:0 24px}</style>' +
    '<div id="root"></div><script src="test.js"></script>')
  await app.whenReady()
  for (const width of [1100, 780, 600, 420]) {
    const win = new BrowserWindow({ show: false, width, height: 700, useContentSize: true,
      webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } })
    await win.loadFile(join(dir, 'index.html'))
    const result = await win.webContents.executeJavaScript(`(async () => {
      const sleep = ms => new Promise(done => setTimeout(done, ms))
      const button = text => [...document.querySelectorAll('button')].find(b => b.textContent === text)
      for (let n = 0; n < 60 && !button('选择来源'); n++) await sleep(30)
      button('选择来源').click()
      button('调整设置').click()
      button('查看全部').click()
      await sleep(400)
      const root = document.querySelector('.daily-reminders')
      const bounds = root.getBoundingClientRect()
      const failures = []
      for (const el of root.querySelectorAll('.settings-row, .settings-action, .reminder-time, .btn, .select-trigger, .module-controls')) {
        const r = el.getBoundingClientRect()
        if (r.width && (r.left < bounds.left - 1 || r.right > bounds.right + 1 || el.scrollWidth > el.clientWidth + 1))
          failures.push([el.className, el.textContent.slice(0,20), r.x, r.width, el.scrollWidth, bounds.left, bounds.right])
      }
      let menus = 0
      const checkMenu = (menu, field) => {
        const box = menu.getBoundingClientRect()
        if (box.left < bounds.left - 1 || box.right > bounds.right + 1 || box.bottom > innerHeight || box.top < 0)
          failures.push([field, box.toJSON()])
      }
      for (const field of ['来源应用', '提前时间分钟', '静默结束小时']) {
        const el = root.querySelector('[aria-label="' + field + '"]')
        el.scrollIntoView({block: field === '静默结束小时' ? 'end' : 'center', behavior: 'instant'})
        await sleep(80)
        el.click()
        await sleep(220)
        const menu = document.getElementById(el.getAttribute('aria-controls'))
        checkMenu(menu, field)
        menus++
        el.click()
        await sleep(60)
        if (menu.isConnected) checkMenu(menu, field + ' closing')
        await sleep(130)
      }
      button('应用这套设置').click()
      await sleep(50)
      return { width: innerWidth, failures, menus, edit: window.lastEdit }
    })()`)
    console.log(JSON.stringify(result))
    assert.deepEqual(result.failures, [])
    assert.deepEqual(result.edit, {kind: 'copy', id: '0', sourceId: '1'})
    win.destroy()
  }
}
check().then(() => app.exit(0), error => { console.error(error); app.exit(1) })
