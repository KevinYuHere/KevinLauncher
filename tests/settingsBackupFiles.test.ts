import { it, expect } from 'vitest'
import { isImportFile } from '../src/main/services/settingsBackupFiles'

it('shares one file scope across directory snapshots and archive entries', () => {
  for (const name of ['config.json', 'THEME-MODULES.JSON', 'icons/中文名.png', 'bg/wall.mp4',
    'gacha/abc_2.json', 'gacha/endfield-sync/entry-1.json', 'theme-packs/user.demo.kltheme']) {
    expect(isImportFile(name)).toBe(true)
    expect(isImportFile(name.replaceAll('/', '\\'))).toBe(true)
  }
  for (const name of ['unrelated.json', 'icons/sub/child.png', 'bg/../x', 'icons/NUL.jpg',
    'gacha/endfield-sync/a/b.json', 'gacha/endfield-sync/.json', 'theme-packs/official.test.kltheme']) {
    expect(isImportFile(name)).toBe(false)
    expect(isImportFile(name.replaceAll('/', '\\'))).toBe(false)
  }
})
