import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import type { AppEntry } from '@shared/types'
import { isProfilePath, type ExtensionGameBinding, type ExtensionGameProfile } from '@shared/extensionGames'
import type { ThemeRegistrySnapshot } from '@shared/themePack'
import { isGameDiscoveryCandidateAlreadyAdded, normalizeGamePath, type ExtensionGameCandidate,
  type GameDiscoveryCandidate, type GameDiscoveryExistingApp } from '@shared/gameDiscovery'
import { ADDONS } from '../addons/registry'
import { gameDiscoveryFilenames, resolveLocalGamePath } from './gameDiscovery'

interface Profile {
  pack: string
  id: string
  revision: string
  recipe: ExtensionGameProfile
}
export interface GameRootPolicy {
  protectedTrees: (string | undefined)[]
  protectedRoots: (string | undefined)[]
}

export function activeGameProfiles(library: ThemeRegistrySnapshot): Profile[] {
  if (library.safe) return []
  return library.packs.filter(pack => !library.choice.disabled.includes(pack.manifest.id))
    .flatMap(pack => Object.entries(pack.gameProfiles ?? {}).map(([id, recipe]) => ({
      pack: pack.manifest.id, id, revision: pack.assetRevision ?? pack.manifest.version, recipe
    })))
}

const within = (root: string, path: string) => path === root || path.startsWith(root + '\\')

async function installRoot(raw: string, policy: GameRootPolicy): Promise<string | null> {
  const root = resolveLocalGamePath(raw)
  if (!root) return null
  const key = normalizeGamePath(root)
  if (policy.protectedTrees.some(path => path && (within(normalizeGamePath(path), key) || within(key, normalizeGamePath(path)))) ||
      policy.protectedRoots.some(path => path && within(key, normalizeGamePath(path)))) return null
  try {
    if (!(await fs.lstat(root)).isDirectory() || normalizeGamePath(await fs.realpath(root)) !== key) return null
    return root
  } catch { return null }
}

/** Validate each component before stepping into it. No recursive search or content reads. */
async function member(root: string, path: string, kind: 'file' | 'directory' | 'either'): Promise<string | null> {
  if (!isProfilePath(path)) return null
  let current = root
  const parts = path.split('/')
  try {
    for (const [index, part] of parts.entries()) {
      current = join(current, part)
      const info = await fs.lstat(current)
      if (info.isSymbolicLink()) return null
      const expected = index === parts.length - 1 ? kind : 'directory'
      if (!(info.isDirectory() && expected !== 'file') && !(info.isFile() && expected !== 'directory' && info.nlink === 1)) return null
      if (normalizeGamePath(await fs.realpath(current)) !== normalizeGamePath(current)) return null
    }
    return current
  } catch { return null }
}

const builtinFiles = new Set([...gameDiscoveryFilenames, ...ADDONS.flatMap(game =>
  game.defaultMonitorProcessNames.map(name => name.toLowerCase()))])

async function matchesBuiltin(root: string, recipe: ExtensionGameProfile): Promise<boolean> {
  if ([recipe.launchExecutable, recipe.monitorExecutable].some(path => builtinFiles.has(basename(path).toLowerCase()))) return true
  // A built-in installation may contain other programs alongside its main binary.
  for (const filename of builtinFiles) if (await fs.lstat(join(root, filename)).then(s => s.isFile(), () => false)) return true
  return false
}

async function verify(profile: Profile, rawRoot: string, source: ExtensionGameCandidate['source'],
  policy: GameRootPolicy, apps: readonly GameDiscoveryExistingApp[]): Promise<ExtensionGameCandidate | null> {
  const root = await installRoot(rawRoot, policy)
  if (!root) return null
  const {recipe} = profile
  const launch = await member(root, recipe.launchExecutable, 'file')
  if (!launch || await matchesBuiltin(root, recipe)) return null
  const monitor = await member(root, recipe.monitorExecutable, 'file')
  if (!monitor) return null
  for (const marker of recipe.markers) if (!await member(root, marker, 'either')) return null
  const screenshot = recipe.screenshotDirectory ? await member(root, recipe.screenshotDirectory, 'directory') : null
  const candidate: ExtensionGameCandidate = {
    game: 'extension', ticket: '', owner: profile.pack, name: recipe.name, source, installDirectory: root,
    executablePath: launch, executableName: basename(launch), marker: recipe.markers.join('、'), monitorPath: monitor,
    monitorProcessNames: [basename(monitor)], suggestedScreenshotDirectory: screenshot, alreadyAdded: false
  }
  candidate.alreadyAdded = isGameDiscoveryCandidateAlreadyAdded(candidate, apps)
  return candidate
}

type InstallRecord = {name: string; directory: string}
interface Ticket {sender: number; generation: number; expires: number; profile: Profile; candidate: ExtensionGameCandidate}
const expired = () => Error('游戏适配或安装位置已变化，请重新查找并核对')

export class ExtensionGameReview {
  private tickets = new Map<string, Ticket>()

  async discover(sender: number, generation: number, profiles: Profile[], records: InstallRecord[], picked: string | null,
    policy: GameRootPolicy, apps: readonly GameDiscoveryExistingApp[], builtins: readonly GameDiscoveryCandidate[],
    signal?: AbortSignal): Promise<ExtensionGameCandidate[]> {
    const candidates: ExtensionGameCandidate[] = []
    const roots = new Set(builtins.map(game => normalizeGamePath(game.installDirectory)))
    for (const [key, ticket] of this.tickets) if (ticket.expires <= Date.now()) this.tickets.delete(key)
    for (const profile of profiles) {
      const names = new Set(profile.recipe.uninstallNames?.map(name => name.toLowerCase()))
      const locations = picked ? [picked] : records.filter(row => names.has(row.name.trim().toLowerCase())).map(row => row.directory)
      for (const directory of new Set(locations)) {
        signal?.throwIfAborted()
        if (roots.has(normalizeGamePath(directory))) continue
        const candidate = await verify(profile, directory, picked ? 'selected-folder' : 'registry', policy, apps)
        if (!candidate) continue
        roots.add(normalizeGamePath(candidate.installDirectory))
        candidate.ticket = randomUUID()
        if (this.tickets.size >= 512) this.tickets.delete(this.tickets.keys().next().value!)
        this.tickets.set(candidate.ticket, {sender, generation, expires: Date.now() + 30 * 60_000, profile, candidate})
        candidates.push(candidate)
      }
    }
    return candidates
  }

  pending(sender: number, generation: number, token: string): Ticket {
    const ticket = this.tickets.get(token)
    if (!ticket || ticket.sender !== sender || ticket.generation !== generation || ticket.expires <= Date.now()) throw expired()
    return ticket
  }

  async confirm(sender: number, generation: number, token: string, profiles: Profile[], selectedExecutable: string,
    policy: GameRootPolicy, useScreenshot: boolean) {
    const {profile, candidate} = this.pending(sender, generation, token)
    this.tickets.delete(token)
    const active = profiles.find(item => item.pack === profile.pack && item.id === profile.id &&
      item.revision === profile.revision && JSON.stringify(item.recipe) === JSON.stringify(profile.recipe))
    if (!active || normalizeGamePath(selectedExecutable) !== normalizeGamePath(candidate.executablePath)) throw expired()
    const current = await verify(active, candidate.installDirectory, candidate.source, policy, [])
    if (!current || (useScreenshot && (!current.suggestedScreenshotDirectory ||
      current.suggestedScreenshotDirectory !== candidate.suggestedScreenshotDirectory))) throw expired()
    const binding: ExtensionGameBinding = {pack: profile.pack, profile: profile.id, installDirectory: current.installDirectory,
      launchExecutable: profile.recipe.launchExecutable, monitorExecutable: profile.recipe.monitorExecutable}
    return {candidate: current, binding, screenshot: useScreenshot ? current.suggestedScreenshotDirectory! : null}
  }
}

/** Recheck the pinned layout before every launch, including after package removal. */
export async function checkedProfileLaunch(entry: AppEntry, target: string, policy: GameRootPolicy): Promise<{
  standardUserOnly: boolean; monitor?: string
}> {
  const binding = entry.extensionGame
  if (!binding) return {standardUserOnly: false}
  const standardUserOnly = normalizeGamePath(target) === normalizeGamePath(resolve(binding.installDirectory, binding.launchExecutable))
  const watch = !entry.addonId && normalizeGamePath(entry.gameDirectory) === normalizeGamePath(binding.installDirectory) &&
    entry.monitorProcessNames.length === 1 && entry.monitorProcessNames[0].toLowerCase() === basename(binding.monitorExecutable).toLowerCase()
  if (!standardUserOnly && !watch) return {standardUserOnly}
  const root = await installRoot(binding.installDirectory, policy)
  if (!root) throw Error('游戏安装目录已变化，请重新核对')
  if (standardUserOnly && !await member(root, binding.launchExecutable, 'file')) throw expired()
  if (!watch) return {standardUserOnly}
  const monitor = await member(root, binding.monitorExecutable, 'file')
  if (!monitor) throw expired()
  return {standardUserOnly, monitor}
}
