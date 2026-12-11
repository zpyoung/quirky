import { realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

type Root = { directory: string; canonical: string }
type GuestFiles = { root?: Root; pending?: { path: string; root?: Root } }
const roots = new WeakMap<Electron.WebContents, GuestFiles>()

function filePath(url: string): string | null {
  try {
    return url.startsWith('file:') ? fileURLToPath(url) : null
  } catch {
    return null
  }
}

function inside(directory: string, target: string): boolean {
  const path = relative(directory, target)
  return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)
}

function filesFor(guest: Electron.WebContents): GuestFiles {
  const existing = roots.get(guest)
  if (existing) {
    return existing
  }
  const files: GuestFiles = {}
  roots.set(guest, files)
  guest.on('did-navigate', (_event, url) => {
    const path = filePath(url)
    if (!path) {
      files.root = undefined
    } else if (files.pending?.path === resolve(path)) {
      files.root = files.pending.root
    }
    files.pending = undefined
  })
  guest.on('did-stop-loading', () => {
    if (!guest.isDestroyed() && !guest.isLoading()) {
      files.pending = undefined
    }
  })
  return files
}

export function isFileLinkInGuestRoot(guest: Electron.WebContents, url: string): boolean {
  const path = filePath(url)
  const root = roots.get(guest)?.root
  return Boolean(path && root && (inside(root.directory, path) || inside(root.canonical, path)))
}

export function isBrowserStartedFileRedirect(guest: Electron.WebContents, url: string): boolean {
  const path = filePath(url)
  return path !== null && roots.get(guest)?.pending?.path === resolve(path)
}

async function resolveScopedTarget(
  guest: Electron.WebContents,
  path: string
): Promise<string | null> {
  const root = roots.get(guest)?.root
  if (!root || (!inside(root.directory, path) && !inside(root.canonical, path))) {
    return null
  }
  try {
    const target = await realpath(path)
    return !guest.isDestroyed() && roots.get(guest)?.root === root && inside(root.canonical, target)
      ? target
      : null
  } catch {
    return null
  }
}

/** Popup and download loads lose their initiator, so hand them only a canonical approved URL. */
export async function scopedBrowserFileLink(
  guest: Electron.WebContents,
  url: string
): Promise<string | null> {
  const path = filePath(url)
  const target = path && (await resolveScopedTarget(guest, path))
  if (!target) {
    return null
  }
  const canonical = pathToFileURL(target)
  const original = new URL(url)
  canonical.search = original.search
  canonical.hash = original.hash
  return canonical.href
}

export async function decideBrowserFileRequest(
  request: Pick<
    Electron.OnBeforeRequestListenerDetails,
    'url' | 'resourceType' | 'webContents' | 'initiatorOrigin'
  >
): Promise<Electron.CallbackResponse> {
  const guest = request.webContents
  const path = filePath(request.url)
  if (!guest || guest.isDestroyed() || !path || request.resourceType === 'xhr') {
    return { cancel: true }
  }
  if (request.resourceType === 'mainFrame' && request.initiatorOrigin === undefined) {
    // Only browser-started navigation can move the root, and only once that load commits.
    const files = filesFor(guest)
    const pending: NonNullable<GuestFiles['pending']> = { path: resolve(path) }
    files.pending = pending
    try {
      const directory = (await stat(path)).isDirectory() ? path : dirname(path)
      const canonical = await realpath(directory)
      if (guest.isDestroyed() || files.pending !== pending) {
        return { cancel: true }
      }
      pending.root = { directory, canonical }
      return {}
    } catch {
      return { cancel: true }
    }
  }
  if (request.initiatorOrigin !== undefined && request.initiatorOrigin !== 'file://') {
    return { cancel: true }
  }
  return (await resolveScopedTarget(guest, path)) ? {} : { cancel: true }
}
