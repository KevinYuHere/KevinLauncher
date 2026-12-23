import type { AddonDescriptor, AddonId } from '@shared/types'

/**
 * Game add-on catalog. This only describes *what a game can do*.
 * It never contains executable names or install paths: an add-on is bound to
 * an application entry explicitly by the user, so launching through another
 * launcher or a `.bat` script keeps working.
 *
 * Fixed public references used to verify the added layouts/processes
 * (observed 2026-12-02, documentation/data only; no upstream code or assets):
 * - HoYoPlay CN `getGameConfigs` (`launcher_id=jGHBHlcOq1`): Petit Planet is
 *   game id `ERYDdvf0w8`, biz `hyg_cn`, `PetitPlanet.exe`, installation folder
 *   `PetitPlanet Game`, screenshot folder `PhotoAlbum`.
 * - Clearlove0923/GameLaunchBridges at
 *   `e34644458281c5d9f7c7bfac1ec57d112f69aeef` (Arknights Endfield bridge
 *   notes): official `Hypergryph Launcher/Launcher.exe --game=endfield
 *   --reason=4` entry and the real game process `Endfield.exe`.
 * - NTE: Perfect World install key and `NTELauncher.exe` / `HTGame.exe` layout
 *   supplied by the project owner; screenshot path confirmed by the public PC
 *   gallery location `%USERPROFILE%\Pictures\NevernessToEverness`.
 * - KKeygen/idv-login `v6.3.4-stable`
 *   (commit `44fa2751c9919f3ab5567465b3f810f997b47b39`, GPL-3.0 installer
 *   script/README only): the normal entry is
 *   `点我启动工具.bat --open-ui`; the real CN game process is `dwrg.exe`.
 *   idv-login is a login helper that runs before the game. This launcher must
 *   not read its accounts or count the helper/installer as play time.
 */
export const ADDONS: AddonDescriptor[] = [
  {
    id: 'genshin',
    name: '原神',
    capabilities: { gacha: true, update: true, gallery: true },
    defaultMonitorProcessNames: ['YuanShen.exe']
  },
  {
    id: 'starrail',
    name: '崩坏：星穹铁道',
    capabilities: { gacha: true, update: true, gallery: true },
    defaultMonitorProcessNames: ['StarRail.exe']
  },
  {
    id: 'zzz',
    name: '绝区零',
    capabilities: { gacha: true, update: true, gallery: true },
    defaultMonitorProcessNames: ['ZenlessZoneZero.exe']
  },
  {
    id: 'arknights',
    name: '明日方舟',
    capabilities: { gacha: true, update: true, gallery: true },
    defaultMonitorProcessNames: ['Arknights.exe']
  },
  {
    id: 'petitplanet',
    name: '星布谷地',
    capabilities: { gacha: true, update: true, gallery: true },
    defaultMonitorProcessNames: ['PetitPlanet.exe']
  },
  {
    id: 'endfield',
    name: '明日方舟：终末地',
    capabilities: { gacha: true, update: true, gallery: true },
    // The official launcher opens the game later; only the real game process
    // may keep the play session alive.
    defaultMonitorProcessNames: ['Endfield.exe']
  },
  {
    id: 'nte',
    name: '异环',
    capabilities: { gacha: true, update: true, gallery: true },
    // Never monitor NTELauncher.exe in place of the game.
    defaultMonitorProcessNames: ['HTGame.exe']
  },
  {
    id: 'identityv',
    name: '第五人格',
    // The login helper is user-supplied; updates only cover its own verified
    // installer and never read accounts. The update driver rejects pre-download.
    capabilities: { gacha: false, update: true, gallery: true },
    // Real CN PC game process, not the idv-login helper or its installer. If a
    // channel build uses another executable, the user can replace this list.
    defaultMonitorProcessNames: ['dwrg.exe']
  }
]

/** Stable ids shared by config validation and the registry reader. */
export const ADDON_IDS: readonly AddonId[] = ADDONS.map(({ id }) => id)
