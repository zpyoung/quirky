import { randomUUID } from 'node:crypto'
import { mkdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  BrowserExtensionEntry,
  BrowserExtensionPackage
} from '../../../shared/browser-extensions'
import { BrowserExtensionCatalog, type StoredBrowserExtension } from './browser-extension-catalog'
import type { ExtensionTabSnapshot } from './api-runtime/tabs-api'
import {
  ExtensionWorkerApiHost,
  type ExtensionProtocolSession
} from './api-runtime/worker-api-host'
import { prepareExtensionLoad, type PreparedExtensionLoad } from './api-runtime/worker-load'

const IDLE_TIMEOUT_MS = 60_000

type Runtime = Pick<Electron.Session, 'clearStorageData' | 'getStoragePath'> &
  ExtensionProtocolSession & {
    extensions: Pick<Electron.Extensions, 'getExtension' | 'loadExtension' | 'removeExtension'>
  }

type RuntimeState = {
  guests: number
  idle?: NodeJS.Timeout
  api: ExtensionWorkerApiHost
  loads: Map<string, PreparedExtensionLoad>
}

export class BrowserExtensionProfile {
  private readonly catalog: BrowserExtensionCatalog
  private readonly runtimes = new Map<Runtime, RuntimeState>()
  private readonly loaded = new Map<Runtime, Set<string>>()
  private readonly failures = new Set<string>()
  private tail: Promise<unknown> = Promise.resolve()
  private retired = false
  private runtimeRootReady = false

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

  prepare(runtime: Runtime, readTabs: () => ExtensionTabSnapshot): Promise<void> {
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
      const state: RuntimeState = {
        guests: 0,
        loads: new Map(),
        api: new ExtensionWorkerApiHost(
          runtime,
          () => this.runtimes.get(runtime) === state && !this.retired && this.stillOwnsProfile(),
          readTabs
        )
      }
      this.runtimes.set(runtime, state)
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
        await this.unload(id)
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
      await this.unload(id)
      await this.clearRemovedEntry(removed)
    })
  }

  async retire(): Promise<void> {
    this.retired = true
    await this.tail.catch(() => {})
    for (const [runtime, state] of this.runtimes) {
      clearTimeout(state.idle)
      await this.closeRuntime(runtime, state)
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
    const state = this.runtimes.get(runtime)
    if (!state || runtime.extensions.getExtension(entry.id)) {
      return
    }
    let prepared: PreparedExtensionLoad | undefined
    try {
      const root = join(this.root, '.runtime')
      if (!this.runtimeRootReady) {
        // A crash can leave load copies behind. Never reuse their worker credentials.
        await rm(root, { recursive: true, force: true })
        await mkdir(root, { recursive: true, mode: 0o700 })
        this.runtimeRootReady = true
      }
      prepared = await prepareExtensionLoad(join(this.root, entry.directory), root)
      this.assertCurrent()
      if (prepared.worker) {
        state.api.admit(entry.id, prepared.worker)
      }
      const result = await runtime.extensions.loadExtension(prepared.path, {
        allowFileAccess: false
      })
      const loaded = this.loaded.get(runtime) ?? new Set<string>()
      loaded.add(result.id)
      this.loaded.set(runtime, loaded)
      if (
        result.id !== entry.id ||
        result.path !== prepared.path ||
        this.retired ||
        !this.stillOwnsProfile()
      ) {
        runtime.extensions.removeExtension(result.id)
        throw new Error('Browser extension identity changed or profile was retired')
      }
      state.loads.set(entry.id, prepared)
      this.failures.delete(entry.id)
    } catch {
      state.api.revoke(entry.id)
      this.failures.add(entry.id)
      if (prepared?.temporary) {
        await rm(prepared.path, { recursive: true, force: true })
      }
    }
  }

  private async unload(id: string): Promise<void> {
    for (const [runtime, state] of this.runtimes) {
      await this.unloadFrom(runtime, state, id)
    }
  }

  private async unloadFrom(runtime: Runtime, state: RuntimeState, id: string): Promise<void> {
    state.api.revoke(id)
    const load = state.loads.get(id)
    if (!load) {
      return
    }
    if (runtime.extensions.getExtension(id)?.path === load.path) {
      runtime.extensions.removeExtension(id)
    }
    state.loads.delete(id)
    if (load.temporary) {
      await rm(load.path, { recursive: true, force: true })
    }
  }

  private async closeRuntime(runtime: Runtime, state: RuntimeState): Promise<void> {
    state.api.close()
    for (const id of state.loads.keys()) {
      await this.unloadFrom(runtime, state, id)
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
        if (state.idle !== idle) {
          return
        }
        this.runtimes.delete(runtime)
        await this.closeRuntime(runtime, state)
      }).catch(() => {})
    }, IDLE_TIMEOUT_MS)
    state.idle = idle
    idle.unref()
  }
}
