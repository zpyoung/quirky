import { randomUUID } from 'node:crypto'
import { mkdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  BrowserExtensionEntry,
  BrowserExtensionPackage
} from '../../../shared/browser-extensions'
import { BrowserExtensionCatalog, type StoredBrowserExtension } from './browser-extension-catalog'

const IDLE_TIMEOUT_MS = 60_000

type Runtime = Pick<Electron.Session, 'clearStorageData' | 'getStoragePath'> & {
  extensions: Pick<
    Electron.Extensions,
    'getAllExtensions' | 'getExtension' | 'loadExtension' | 'removeExtension'
  >
}

type RouteAdmission = { partition: string; admitted: () => boolean }
type RuntimeState = { guests: number; idle?: NodeJS.Timeout; route?: RouteAdmission }

export class BrowserExtensionProfile {
  private readonly catalog: BrowserExtensionCatalog
  private readonly runtimes = new Map<Runtime, RuntimeState>()
  private readonly loaded = new Map<Runtime, Set<string>>()
  private readonly failures = new Set<string>()
  private tail: Promise<unknown> = Promise.resolve()
  private retired = false

  constructor(
    readonly root: string,
    private readonly stillOwnsProfile: () => boolean,
    private readonly primaryRuntime: () => Runtime,
    private readonly routeRuntime?: (partition: string) => Runtime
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

  prepare(runtime: Runtime, route?: RouteAdmission): Promise<void> {
    return this.enqueue(async () => {
      const prepared = this.runtimes.get(runtime)
      if (prepared && prepared.route?.admitted() !== false) {
        clearTimeout(prepared.idle)
        prepared.idle = undefined
        this.scheduleIdle(runtime)
        return
      }
      if (prepared) {
        this.detach(runtime)
      }
      const entries = await this.catalog.read()
      this.assertCurrent()
      if (route && !route.admitted()) {
        return
      }
      this.runtimes.set(runtime, { guests: 0, route })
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

  detach(runtime: Runtime): void {
    const state = this.runtimes.get(runtime)
    if (!state) {
      return
    }
    clearTimeout(state.idle)
    this.runtimes.delete(runtime)
    for (const id of this.loaded.get(runtime) ?? []) {
      if (runtime.extensions.getExtension(id)) {
        runtime.extensions.removeExtension(id)
      }
    }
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

  install(id: string, source: string, metadata: BrowserExtensionPackage): Promise<void> {
    return this.enqueue(async () => {
      const existing = (await this.catalog.read()).find((entry) => entry.id === id)
      if (existing && (!existing.removed || !(await this.clearRemovedEntry(existing)))) {
        throw new Error('Browser extension is installed or removal requires a restart')
      }
      const entries = await this.catalog.read()
      const entry = { ...metadata, id, directory: randomUUID(), enabled: true }
      const destination = join(this.root, entry.directory)
      await mkdir(this.root, { recursive: true, mode: 0o700 })
      await rename(source, destination)
      try {
        this.assertCurrent()
        await this.catalog.write([...entries, entry])
      } catch (error) {
        await rm(destination, { recursive: true, force: true })
        throw error
      }
      for (const runtime of this.runtimes.keys()) {
        await this.load(runtime, entry)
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

  reload(id: string): Promise<{ installed: boolean; reloaded: number; failed: number }> {
    return this.enqueue(async () => {
      const entry = (await this.catalog.read()).find((item) => item.id === id && !item.removed)
      let reloaded = 0
      let failed = 0
      if (entry?.enabled) {
        this.unload(id)
        for (const [runtime, state] of this.runtimes) {
          if (state.route?.admitted() === false) {
            continue
          }
          await this.load(runtime, entry)
          if (runtime.extensions.getExtension(id)) {
            reloaded++
          } else {
            failed++
          }
        }
      }
      return { installed: Boolean(entry), reloaded, failed }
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
    for (const runtime of this.runtimes.keys()) {
      this.detach(runtime)
    }
    this.loaded.clear()
    await rm(this.root, { recursive: true, force: true })
  }

  private assertCurrent(): void {
    if (this.retired || !this.stillOwnsProfile()) {
      throw new Error('Browser extension profile is no longer available')
    }
  }

  private enqueue<T>(operation: () => T | Promise<T>): Promise<T> {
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
    const owner = this.runtimes.get(runtime)
    if (!owner || owner.route?.admitted() === false || runtime.extensions.getExtension(entry.id)) {
      return
    }
    if (owner.route) {
      await this.catalog.recordRoute(owner.route.partition)
      if (!owner.route.admitted() || this.runtimes.get(runtime) !== owner) {
        return
      }
    }
    try {
      const result = await runtime.extensions.loadExtension(join(this.root, entry.directory), {
        allowFileAccess: false
      })
      const loaded = this.loaded.get(runtime) ?? new Set<string>()
      loaded.add(result.id)
      this.loaded.set(runtime, loaded)
      if (
        result.id !== entry.id ||
        this.retired ||
        !this.stillOwnsProfile() ||
        this.runtimes.get(runtime) !== owner ||
        owner.route?.admitted() === false
      ) {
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
    const targets = [this.primaryRuntime()]
    if (this.routeRuntime) {
      for (const partition of await this.catalog.routePartitions()) {
        targets.push(this.routeRuntime(partition))
      }
    }
    let storageStillOpen = false
    for (const runtime of targets) {
      await runtime.clearStorageData({ origin: `chrome-extension://${entry.id}` })
      // Chromium holds open a loaded extension's settings database until restart.
      if (this.loaded.get(runtime)?.has(entry.id)) {
        storageStillOpen = true
        continue
      }
      const storage = runtime.getStoragePath()
      if (storage) {
        for (const directory of ['Local Extension Settings', 'Sync Extension Settings']) {
          await rm(join(storage, directory, entry.id), { recursive: true, force: true })
        }
      }
    }
    await rm(join(this.root, entry.directory), { recursive: true, force: true })
    if (storageStillOpen) {
      return false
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
      void this.enqueue(() => {
        if (state.idle === idle) {
          this.detach(runtime)
        }
      }).catch(() => {})
    }, IDLE_TIMEOUT_MS)
    state.idle = idle
    idle.unref()
  }
}
