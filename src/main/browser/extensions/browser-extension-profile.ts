import { randomUUID } from 'node:crypto'
import { mkdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  compareBrowserExtensionVersions,
  type BrowserExtensionEntry,
  type BrowserExtensionPackage
} from '../../../shared/browser-extensions'
import { BrowserExtensionCatalog, type StoredBrowserExtension } from './browser-extension-catalog'

const IDLE_TIMEOUT_MS = 60_000

type Runtime = Pick<Electron.Session, 'clearStorageData' | 'getStoragePath'> & {
  extensions: Pick<
    Electron.Extensions,
    'getAllExtensions' | 'getExtension' | 'loadExtension' | 'removeExtension'
  >
}

export class BrowserExtensionProfile {
  private readonly catalog: BrowserExtensionCatalog
  private readonly runtimes = new Map<Runtime, { guests: number; idle?: NodeJS.Timeout }>()
  private readonly loaded = new Map<Runtime, Set<string>>()
  private readonly failures = new Set<string>()
  private tail: Promise<unknown> = Promise.resolve()
  private retired = false

  constructor(
    readonly root: string,
    private readonly stillOwnsProfile: () => boolean,
    private readonly primaryRuntime: () => Runtime
  ) {
    this.catalog = new BrowserExtensionCatalog(root)
  }

  list(): Promise<BrowserExtensionEntry[]> {
    return this.enqueue(async () =>
      (await this.catalog.read())
        .filter(({ removed }) => !removed)
        .map(({ directory: _directory, removed: _removed, ...entry }) => ({
          ...entry,
          loadFailed: this.failures.has(entry.id)
        }))
    )
  }

  prepare(runtime: Runtime): Promise<void> {
    return this.enqueue(async () => {
      const prepared = this.runtimes.get(runtime)
      if (prepared) {
        clearTimeout(prepared.idle)
        prepared.idle = undefined
        this.scheduleIdle(runtime)
        return
      }
      const entries = await this.catalog.read()
      this.assertCurrent()
      this.runtimes.set(runtime, { guests: 0 })
      this.scheduleIdle(runtime)
      for (const entry of entries) {
        if (entry.removed) {
          await this.clearRemovedEntry(entry).catch(() => {})
        } else if (entry.enabled) {
          await this.load(runtime, entry)
        }
      }
    })
  }

  retain(runtime: Runtime): (() => void) | null {
    const state = this.runtimes.get(runtime)
    if (!state || this.retired) {
      return null
    }
    state.guests++
    clearTimeout(state.idle)
    state.idle = undefined
    return () => {
      state.guests--
      this.scheduleIdle(runtime)
    }
  }

  install(
    id: string,
    source: string,
    metadata: BrowserExtensionPackage,
    approvedPreviousVersion?: string
  ): Promise<void> {
    return this.enqueue(async () => {
      const existing = (await this.catalog.read()).find((entry) => entry.id === id)
      const previous = existing?.removed ? undefined : existing
      if (approvedPreviousVersion !== undefined) {
        if (
          previous?.version !== approvedPreviousVersion ||
          !(compareBrowserExtensionVersions(metadata.version, approvedPreviousVersion) > 0)
        ) {
          throw new Error('The installed browser extension changed or the update is not newer')
        }
      } else if (existing && (!existing.removed || !(await this.clearRemovedEntry(existing)))) {
        throw new Error('Browser extension is installed or removal requires a restart')
      }
      const entries = await this.catalog.read()
      const entry = {
        ...metadata,
        id,
        directory: randomUUID(),
        enabled: previous?.enabled ?? true
      }
      const destination = join(this.root, entry.directory)
      await mkdir(this.root, { recursive: true, mode: 0o700 })
      await rename(source, destination)
      try {
        this.assertCurrent()
        await this.catalog.write(
          previous ? entries.map((item) => (item === previous ? entry : item)) : [...entries, entry]
        )
      } catch (error) {
        await rm(destination, { recursive: true, force: true })
        throw error
      }
      if (previous) {
        this.unload(id)
      }
      if (entry.enabled) {
        for (const runtime of this.runtimes.keys()) {
          await this.load(runtime, entry)
        }
      }
      if (previous) {
        await rm(join(this.root, previous.directory), { recursive: true, force: true })
      }
    })
  }

  setEnabled(id: string, enabled: boolean): Promise<void> {
    return this.enqueue(async () => {
      const entries = await this.catalog.read()
      const entry = entries.find((item) => item.id === id && !item.removed)
      if (!entry) {
        throw new Error('Unknown browser extension')
      }
      const updated = { ...entry, enabled }
      if (entry.enabled !== enabled) {
        await this.catalog.write(entries.map((item) => (item === entry ? updated : item)))
      }
      if (enabled) {
        for (const runtime of this.runtimes.keys()) {
          await this.load(runtime, updated)
        }
      } else {
        this.failures.delete(id)
        this.unload(id)
      }
    })
  }

  remove(id: string): Promise<void> {
    return this.enqueue(async () => {
      const entries = await this.catalog.read()
      const entry = entries.find((item) => item.id === id)
      if (!entry) {
        return
      }
      const removed = { ...entry, enabled: false, removed: true as const }
      await this.catalog.write(entries.map((item) => (item === entry ? removed : item)))
      this.failures.delete(id)
      this.unload(id)
      await this.clearRemovedEntry(removed)
    })
  }

  async retire(): Promise<void> {
    this.retired = true
    await this.tail.catch(() => {})
    for (const [runtime, state] of this.runtimes) {
      clearTimeout(state.idle)
      for (const { id } of runtime.extensions.getAllExtensions()) {
        runtime.extensions.removeExtension(id)
      }
    }
    this.runtimes.clear()
    this.loaded.clear()
    await rm(this.root, { recursive: true, force: true })
  }

  private assertCurrent(): void {
    if (this.retired || !this.stillOwnsProfile()) {
      throw new Error('Browser extension profile is no longer available')
    }
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail
      .catch(() => {})
      .then(() => {
        this.assertCurrent()
        return operation()
      })
    this.tail = result
    return result
  }

  private async load(runtime: Runtime, entry: StoredBrowserExtension): Promise<void> {
    this.assertCurrent()
    if (runtime.extensions.getExtension(entry.id)) {
      return
    }
    try {
      const result = await runtime.extensions.loadExtension(join(this.root, entry.directory), {
        allowFileAccess: false
      })
      const loaded = this.loaded.get(runtime) ?? new Set<string>()
      loaded.add(result.id)
      this.loaded.set(runtime, loaded)
      if (result.id !== entry.id || this.retired || !this.stillOwnsProfile()) {
        runtime.extensions.removeExtension(result.id)
        throw new Error('Browser extension identity changed or profile was retired')
      }
      this.failures.delete(entry.id)
    } catch {
      this.failures.add(entry.id)
    }
  }

  private unload(id: string): void {
    for (const { extensions } of this.runtimes.keys()) {
      if (extensions.getExtension(id)) {
        extensions.removeExtension(id)
      }
    }
  }

  private async clearRemovedEntry(entry: StoredBrowserExtension): Promise<boolean> {
    const primary = this.primaryRuntime()
    await primary.clearStorageData({ origin: `chrome-extension://${entry.id}` })
    await rm(join(this.root, entry.directory), { recursive: true, force: true })
    // Chromium can retain an open settings database after unload. Keep the tombstone until restart.
    if (this.loaded.get(primary)?.has(entry.id)) {
      return false
    }
    const storage = primary.getStoragePath()
    if (storage) {
      for (const directory of ['Local Extension Settings', 'Sync Extension Settings']) {
        await rm(join(storage, directory, entry.id), { recursive: true, force: true })
      }
    }
    await this.catalog.write((await this.catalog.read()).filter(({ id }) => id !== entry.id))
    return true
  }

  private scheduleIdle(runtime: Runtime): void {
    const state = this.runtimes.get(runtime)
    if (!state || state.guests !== 0 || state.idle || this.retired) {
      return
    }
    const idle = setTimeout(() => {
      void this.enqueue(async () => {
        const entries = await this.catalog.read()
        if (state.idle !== idle) {
          return
        }
        this.runtimes.delete(runtime)
        for (const { id } of entries) {
          if (runtime.extensions.getExtension(id)) {
            runtime.extensions.removeExtension(id)
          }
        }
      }).catch(() => {})
    }, IDLE_TIMEOUT_MS)
    state.idle = idle
    idle.unref()
  }
}
