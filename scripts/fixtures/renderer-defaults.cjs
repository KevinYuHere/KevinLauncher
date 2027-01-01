// A clean install with no pending migration, theme, module or launcher update.
// Fixtures override only the IPC responses needed by their scenario.
module.exports = () => ({
  'app:ready': null,
  'app:upgradeFeatures': null,
  'upgrade:migrationStatus': null,
  'boot:discoveryStatus': { active: false, phase: 'inactive' },
  'wallpaper:desktop': null,
  'themes:list': {
    choice: { global: null, areas: {}, scopes: {}, params: {}, disabled: [] },
    packs: [], safe: false, quarantined: [], warnings: []
  },
  'modules:data': { disabledPacks: [], instances: {} },
  'modules:context': null,
  'appUpdate:hostNeeded': false,
  'appUpdate:status': {},
  'appUpdate:state': { phase: 'idle' },
  'window:isMaximized': false,
  'window:activity': true
})
