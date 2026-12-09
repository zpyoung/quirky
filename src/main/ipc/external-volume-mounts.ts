import { watch, type FSWatcher } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'

const VOLUMES = '/Volumes'
const listeners = new Set<(volumes: ReadonlySet<string>) => void>()
let watcher: FSWatcher | undefined
let previous: Set<string> | undefined
let reading = false
let changed = false

export function getExternalVolumeRoot(path: string): string | undefined {
  return /^\/Volumes\/[^/]+/.exec(path)?.[0].normalize('NFC')
}

async function readVolumes(owner: FSWatcher): Promise<void> {
  if (reading) {
    changed = true
    return
  }
  reading = true
  try {
    do {
      changed = false
      const entries = await readdir(VOLUMES, { withFileTypes: true })
      if (watcher !== owner) {
        return
      }
      const next = new Set(
        entries
          .filter((entry) => entry.isDirectory())
          .map(({ name }) => join(VOLUMES, name).normalize('NFC'))
      )
      const mounted = new Set([...next].filter((path) => !previous?.has(path)))
      previous = next
      if (mounted.size) {
        for (const listener of listeners) {
          listener(mounted)
        }
      }
    } while (changed)
  } catch (error) {
    console.warn('[volume-watch] could not observe mounted volumes', error)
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
          previous = undefined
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
      watcher?.close()
      watcher = undefined
      previous = undefined
    }
  }
}
