import { watch, type FSWatcher } from 'node:fs'
import { lstat, opendir } from 'node:fs/promises'
import { join } from 'node:path'

const VOLUMES = '/Volumes'
const MAX_VOLUME_ENTRIES = 256
const listeners = new Set<(volumes: ReadonlySet<string>) => void>()
let watcher: FSWatcher | undefined
let previous: Map<string, string | undefined> | undefined
let reading = false
let changed = false

export function getExternalVolumeRoot(path: string): string | undefined {
  return /^\/Volumes\/[^/]+/.exec(path)?.[0].normalize('NFC')
}

async function scanVolumeIdentities(
  owner: FSWatcher
): Promise<Map<string, string | undefined> | undefined> {
  const directory = await opendir(VOLUMES, { bufferSize: 16 })
  const identities = new Map<string, string | undefined>()
  let visited = 0
  for await (const entry of directory) {
    if (watcher !== owner || changed || ++visited > MAX_VOLUME_ENTRIES) {
      return
    }
    if (!entry.isDirectory()) {
      continue
    }
    const path = join(VOLUMES, entry.name)
    const key = path.normalize('NFC')
    if (identities.has(key)) {
      identities.set(key, undefined)
      continue
    }
    const stat = await lstat(path, { bigint: true }).catch(() => undefined)
    identities.set(
      key,
      stat?.isDirectory() ? `${stat.dev}:${stat.ino}:${stat.birthtimeNs}` : undefined
    )
  }
  return identities
}

function publishVolumeChanges(next: Map<string, string | undefined>, owner: FSWatcher): void {
  const mounted = new Set<string>()
  for (const [path, witness] of next) {
    const last = previous?.get(path)
    if (witness === undefined) {
      // A listed entry we couldn't identify is not an observed unmount.
      next.set(path, last)
    } else if (witness !== last) {
      mounted.add(path)
    }
  }
  previous = next
  if (mounted.size) {
    for (const listener of listeners) {
      if (watcher !== owner) {
        return
      }
      try {
        listener(mounted)
      } catch (error) {
        console.warn('[volume-watch] could not deliver mounted volumes', error)
      }
    }
  }
}

async function observeVolumes(owner: FSWatcher): Promise<void> {
  try {
    const next = await scanVolumeIdentities(owner)
    if (next && watcher === owner && !changed) {
      publishVolumeChanges(next, owner)
    }
  } catch (error) {
    console.warn('[volume-watch] could not observe mounted volumes', error)
  }
}

async function readVolumes(owner: FSWatcher): Promise<void> {
  if (watcher !== owner) {
    return
  }
  if (reading) {
    changed = true
    return
  }
  reading = true
  try {
    do {
      changed = false
      await observeVolumes(owner)
    } while (watcher === owner && changed)
  } finally {
    reading = false
    if (watcher && watcher !== owner) {
      void readVolumes(watcher)
    }
  }
}

export function onExternalVolumesMounted(
  listener: (volumes: ReadonlySet<string>) => void
): () => void {
  if (process.platform !== 'darwin') {
    return () => {}
  }
  if (!watcher) {
    try {
      const owner = watch(VOLUMES, { persistent: false }, () => void readVolumes(owner))
      owner.on('error', (error) => {
        console.warn('[volume-watch] could not watch mounted volumes', error)
        owner.close()
        if (watcher === owner) {
          watcher = undefined
        }
      })
      watcher = owner
      void readVolumes(owner)
    } catch (error) {
      console.warn('[volume-watch] could not watch mounted volumes', error)
      return () => {}
    }
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      const owner = watcher
      watcher = undefined
      previous = undefined
      owner?.close()
    }
  }
}
