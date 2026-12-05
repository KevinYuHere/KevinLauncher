import { extensionEnabled, OFFICIAL_KEVIN_HUD } from '@shared/officialExtensions'
import type { ThemeRegistrySnapshot } from '@shared/themePack'
import type { KevinHudController, KevinHudDefaultFactoryInput } from '../services/kevinHudController'

/** Native entry owned by the bundled HUD extension. A registry read never starts sampling. */
export class KevinHudExtension {
  private enabled = false
  private starting: Promise<KevinHudController> | null = null
  private controller: KevinHudController | null = null

  constructor(private readonly ports: KevinHudDefaultFactoryInput) {}

  async apply(library: ThemeRegistrySnapshot): Promise<void> {
    this.enabled = extensionEnabled(library, OFFICIAL_KEVIN_HUD)
    if (!this.enabled) await this.stop(true)
  }

  get active(): KevinHudController | null {
    return this.enabled ? this.controller : null
  }

  async acquire(): Promise<KevinHudController | null> {
    if (!this.enabled) return null
    const pending = this.starting ??= import('../services/kevinHudController').then(module =>
      module.createKevinHudController(this.ports))
    try {
      const controller = await pending
      if (pending !== this.starting) return null
      this.controller = controller
      return controller
    } catch (error) {
      if (pending === this.starting) this.starting = null
      throw error
    }
  }

  async stop(restoreLauncher = false): Promise<void> {
    this.enabled = false
    const current = this.controller, pending = this.starting
    this.controller = null
    this.starting = null
    try {
      // app.exit() can skip will-quit. Start disposing a live overlay synchronously.
      if (current) await current.dispose(restoreLauncher)
      else if (pending) await (await pending).dispose(restoreLauncher)
    } catch (error) { this.ports.log?.(`kevinHud: could not stop extension (${String(error)})`) }
  }
}
