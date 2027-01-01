import { app, session, type Session } from 'electron'
import { realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { moduleKey } from '@shared/themeModules'
import { serveThemeAsset } from './themeRegistry'

const configured = new WeakSet<Session>()

/** The registry serves only compiled artwork. Both window types use the same decoder. */
export function themeAssetRequest(url: URL): Promise<Response> | Response {
  if (url.protocol !== 'kevin-media:' || url.host !== 'theme-asset' || url.username || url.password) {
    return new Response(null, { status: 404 })
  }
  try {
    const [, id, ...file] = url.pathname.split('/').map(decodeURIComponent)
    return serveThemeAsset(id, file.join('/'))
  } catch {
    return new Response(null, { status: 400 })
  }
}

function inDirectory(root: string, file: string): boolean {
  const path = relative(root, file)
  return path !== '' && path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path)
}

/** Only the host's renderer files, or its explicitly configured development server, load here. */
export async function allowModuleResource(raw: string, renderer: string, devServer?: URL): Promise<boolean> {
  try {
    const url = new URL(raw)
    if (url.protocol === 'file:') {
      if (url.host) return false
      const file = fileURLToPath(url)
      if (!inDirectory(renderer, file)) return false
      return inDirectory(renderer, await realpath(file))
    }
    if (!devServer || url.username || url.password) return false
    if (url.protocol === 'ws:') url.protocol = 'http:'
    if (url.protocol === 'wss:') url.protocol = 'https:'
    return url.origin === devServer.origin
  } catch {
    return false
  }
}

export function floatingModuleSession(owner: string, id: string): Session {
  const isolated = session.fromPartition('kl-module/' + moduleKey(owner, id), { cache: false })
  if (configured.has(isolated)) return isolated
  const renderer = realpath(join(__dirname, '../renderer')).catch(() => undefined)
  const devServer = !app.isPackaged && process.env.ELECTRON_RENDERER_URL
    ? new URL(process.env.ELECTRON_RENDERER_URL) : undefined
  isolated.protocol.handle('kevin-media', request => themeAssetRequest(new URL(request.url)))
  isolated.webRequest.onBeforeRequest(
    { urls: ['file://*/*', 'http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (details, respond) => {
      void renderer.then(root => allowModuleResource(details.url, root ?? join(__dirname, '../renderer'), devServer))
        .then(allow => respond({ cancel: !allow }), () => respond({ cancel: true }))
    }
  )
  isolated.setPermissionCheckHandler(() => false)
  isolated.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
  configured.add(isolated)
  return isolated
}
