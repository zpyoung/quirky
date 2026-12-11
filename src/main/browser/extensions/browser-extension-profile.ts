import { createHash, randomUUID } from 'node:crypto'
import { mkdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  compareBrowserExtensionVersions,
  type BrowserExtensionEntry,
  type BrowserExtensionPackage
} from '../../../shared/browser-extensions'
import { BrowserExtensionCatalog, type StoredBrowserExtension } from './browser-extension-catalog'
import type { BrowserTabLifecycle } from './api-runtime/tab-operations'
import type { NavigationEvent } from './api-runtime/web-navigation'
import type { ExtensionTabSnapshot } from './api-runtime/tabs-api'
import {
  ExtensionWorkerApiHost,
  type ExtensionProtocolSession
} from './api-runtime/worker-api-host'
import type { WorkerCookieStore } from './api-runtime/worker-cookie-store'
import { prepareExtensionLoad, type PreparedExtensionLoad } from './api-runtime/worker-load'
import type { ExtensionNetworkSession } from './declarative-net-request/network-session'
import type { DnrExtensionRules } from './declarative-net-request/extension-rules'
import { forgetExtensionNetworkRules } from './declarative-net-request/network-hooks'

const IDLE_TIMEOUT_MS = 60_000
const UPDATE_FAILED = 'The update could not load. The previous version is still installed.'

type Runtime = Pick<Electron.Session, 'clearStorageData' | 'getStoragePath'> &
  ExtensionProtocolSession & {
    extensions: Pick<Electron.Extensions, 'getExtension' | 'loadExtension' | 'removeExtension'>
  }

type RuntimeState = {
  guests: number
  idle?: NodeJS.Timeout
  api: ExtensionWorkerApiHost
  loads: Map<string, PreparedExtensionLoad>
  network?: ExtensionNetworkSession
  openNetwork?: (admitted: () => boolean) => Promise<ExtensionNetworkSession | undefined>
  route?: RouteAdmission
}

type RouteAdmission = { partition: string; admitted: () => boolean }

export class BrowserExtensionProfile {
  private readonly catalog: BrowserExtensionCatalog
  private readonly runtimes = new Map<Runtime, RuntimeState>()
  private readonly loaded = new Map<Runtime, Set<string>>()
  private readonly failures = new Set<string>()
  private readonly extensionOrder = new Map<string, number>()
  private nextExtensionOrder = 0
  private tail: Promise<unknown> = Promise.resolve()
  private retired = false
  private runtimeRootReady = false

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
        .map(
          ({
            directory: _directory,
            removed: _removed,
            previousVersion: _previousVersion,
            rollback: _rollback,
            ...entry
          }) => ({
            ...entry,
            loadFailed: this.failures.has(entry.id)
          })
        )
    )
  }

  prepare<RuntimeSession extends Runtime>(
    runtime: RuntimeSession,
    readTabs: () => ExtensionTabSnapshot,
    route?: RouteAdmission,
    cookieStore?: (session: RuntimeSession) => WorkerCookieStore,
    lifecycle?: BrowserTabLifecycle,
    openNetwork?: RuntimeState['openNetwork']
  ): Promise<void> {
    return this.enqueue(async () => {
      const prepared = this.runtimes.get(runtime)
      if (prepared && prepared.route?.admitted() !== false) {
        clearTimeout(prepared.idle)
        prepared.idle = undefined
        this.scheduleIdle(runtime)
        return
      }
      if (prepared) {
        await this.detach(runtime)
      }
      const entries = await this.catalog.read()
      this.initializeExtensionOrder(entries)
      this.assertCurrent()
      if (route && !route.admitted()) {
        return
      }
      const state: RuntimeState = {
        guests: 0,
        route,
        openNetwork,
        loads: new Map(),
        api: new ExtensionWorkerApiHost(
          runtime,
          () => this.isCurrentRuntime(runtime, state),
          readTabs,
          cookieStore?.(runtime),
          { list: () => this.list() },
          lifecycle
        )
      }
      this.runtimes.set(runtime, state)
      this.scheduleIdle(runtime)
      for (const entry of entries) {
        if (entry.removed) {
          await this.clearRemovedEntry(entry).catch(() => {})
        } else if (entry.enabled) {
          if (entry.rollback) {
            await this.qualifyStagedUpdate(entry, entry.rollback)
          } else {
            await this.load(runtime, entry)
          }
        }
      }
    })
  }

  deliverNavigation(guest: Electron.WebContents, event: NavigationEvent): void {
    this.apiForRuntime(guest.session)?.deliverNavigation(guest, event)
  }

  apiForRuntime(runtime: Runtime): ExtensionWorkerApiHost | undefined {
    const state = this.runtimes.get(runtime)
    return state && this.isCurrentRuntime(runtime, state) ? state.api : undefined
  }

  async detach(runtime: Runtime): Promise<void> {
    const state = this.runtimes.get(runtime)
    if (!state) {
      return
    }
    clearTimeout(state.idle)
    this.runtimes.delete(runtime)
    state.api.close()
    state.network?.close()
    await Promise.all(Array.from(state.loads.keys(), (id) => this.unloadFrom(runtime, state, id)))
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
      let entries = await this.catalog.read()
      const existing = entries.find((entry) => entry.id === id)
      const previous = existing?.removed ? undefined : existing
      if (approvedPreviousVersion !== undefined) {
        if (
          previous?.version !== approvedPreviousVersion ||
          !(compareBrowserExtensionVersions(metadata.version, approvedPreviousVersion) > 0)
        ) {
          throw new Error('The installed browser extension changed or the update is not newer')
        }
        if (previous.rollback) {
          throw new Error('Open the updated extension before installing another update')
        }
      } else if (existing) {
        if (!existing.removed || !(await this.clearRemovedEntry(existing))) {
          throw new Error('Browser extension is installed or removal requires a restart')
        }
        entries = await this.catalog.read()
      }
      this.initializeExtensionOrder(entries)
      const entry: StoredBrowserExtension = {
        ...metadata,
        id,
        directory: randomUUID(),
        ...(previous ? { previousVersion: previous.version } : {}),
        enabled: previous?.enabled ?? true
      }
      const destination = join(this.root, entry.directory)
      await mkdir(this.root, { recursive: true, mode: 0o700 })
      await rename(source, destination)
      if (previous && entry.enabled && this.hasAdmittedRuntime()) {
        if ((await this.qualifyUpdate(entry, previous, entries)).failed) {
          throw new Error(UPDATE_FAILED)
        }
        return
      }
      try {
        this.assertCurrent()
        await this.catalog.write(
          previous
            ? entries.map((item) => (item === previous ? { ...entry, rollback: previous } : item))
            : [...entries, entry]
        )
      } catch (error) {
        await this.discardUpdateFiles(entry.directory)
        throw error
      }
      if (!previous) {
        this.extensionOrder.set(id, this.nextExtensionOrder++)
        await this.loadAcrossRuntimes(entry)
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
      if (enabled && entry.rollback && this.hasAdmittedRuntime()) {
        if ((await this.qualifyStagedUpdate(entry, entry.rollback)).failed) {
          throw new Error(UPDATE_FAILED)
        }
        return
      }
      const updated = {
        ...entry,
        enabled,
        ...(entry.rollback ? { rollback: { ...entry.rollback, enabled } } : {})
      }
      if (entry.enabled !== enabled) {
        await this.catalog.write(entries.map((item) => (item === entry ? updated : item)))
      }
      if (!enabled) {
        this.failures.delete(id)
        await this.unload(id)
      } else if (!entry.rollback) {
        await this.loadAcrossRuntimes(updated)
      }
    })
  }

  reload(id: string): Promise<{ installed: boolean; reloaded: number; failed: number }> {
    return this.enqueue(async () => {
      const entry = (await this.catalog.read()).find((item) => item.id === id && !item.removed)
      if (!entry?.enabled) {
        return { installed: Boolean(entry), reloaded: 0, failed: 0 }
      }
      if (entry.rollback) {
        const result = this.hasAdmittedRuntime()
          ? await this.qualifyStagedUpdate(entry, entry.rollback)
          : { reloaded: 0, failed: 0 }
        return { installed: true, ...result }
      }
      await this.unload(id)
      return { installed: true, ...(await this.loadAcrossRuntimes(entry)) }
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
      this.extensionOrder.delete(id)
      await this.unload(id)
      await this.clearRemovedEntry(removed)
    })
  }

  async retire(): Promise<void> {
    this.retired = true
    await this.tail.catch(() => {})
    for (const runtime of this.runtimes.keys()) {
      await this.detach(runtime)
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

  private isCurrentRuntime(runtime: Runtime, state: RuntimeState): boolean {
    return (
      this.runtimes.get(runtime) === state &&
      !this.retired &&
      this.stillOwnsProfile() &&
      state.route?.admitted() !== false
    )
  }

  private initializeExtensionOrder(entries: readonly StoredBrowserExtension[]): void {
    if (this.nextExtensionOrder === 0) {
      for (const entry of entries) {
        this.extensionOrder.set(entry.id, this.nextExtensionOrder++)
      }
    }
  }

  private hasAdmittedRuntime(): boolean {
    for (const [runtime, state] of this.runtimes) {
      if (this.isCurrentRuntime(runtime, state)) {
        return true
      }
    }
    return false
  }

  private async qualifyStagedUpdate(
    entry: StoredBrowserExtension,
    previous: StoredBrowserExtension
  ): Promise<{ reloaded: number; failed: number }> {
    const { rollback: _rollback, ...candidate } = entry
    const entries = (await this.catalog.read()).map((item) =>
      item.id === entry.id ? previous : item
    )
    try {
      // Make the known version authoritative again before trying an update staged offline.
      this.assertCurrent()
      await this.catalog.write(entries)
    } catch {
      if (previous.enabled && this.hasAdmittedRuntime()) {
        await this.loadAcrossRuntimes(previous)
      }
      return { reloaded: 0, failed: 1 }
    }
    return this.qualifyUpdate({ ...candidate, enabled: true }, previous, entries)
  }

  private async qualifyUpdate(
    candidate: StoredBrowserExtension,
    previous: StoredBrowserExtension,
    entries: StoredBrowserExtension[]
  ): Promise<{ reloaded: number; failed: number }> {
    let failures = 1
    let result: { reloaded: number; failed: number }
    try {
      this.assertCurrent()
      await this.unload(candidate.id)
      result = await this.loadAcrossRuntimes(candidate, true)
      if (result.failed || !result.reloaded) {
        failures = result.failed || 1
        throw new Error(UPDATE_FAILED)
      }
      this.assertCurrent()
      await this.catalog.write(entries.map((item) => (item === previous ? candidate : item)))
    } catch {
      await this.unload(candidate.id)
      this.failures.delete(candidate.id)
      if (previous.enabled && this.hasAdmittedRuntime()) {
        await this.loadAcrossRuntimes(previous)
      }
      await this.discardUpdateFiles(candidate.directory)
      return { reloaded: 0, failed: failures }
    }
    await this.discardUpdateFiles(previous.directory)
    return result
  }

  private async discardUpdateFiles(directory: string): Promise<void> {
    await this.removePackageFiles(directory).catch((error) => {
      console.warn('[browser extensions] Could not remove unreferenced package files:', error)
    })
  }

  private async loadAcrossRuntimes(
    entry: StoredBrowserExtension,
    stopOnFailure = false
  ): Promise<{ reloaded: number; failed: number }> {
    let reloaded = 0
    let failed = 0
    for (const runtime of this.runtimes.keys()) {
      const result = await this.load(runtime, entry)
      if (result === 'loaded') {
        reloaded++
      } else if (result === 'failed') {
        failed++
        if (stopOnFailure) {
          break
        }
      }
    }
    return { reloaded, failed }
  }

  private async load(
    runtime: Runtime,
    entry: StoredBrowserExtension
  ): Promise<'loaded' | 'skipped' | 'failed'> {
    this.assertCurrent()
    const state = this.runtimes.get(runtime)
    if (!state || !this.isCurrentRuntime(runtime, state)) {
      return 'skipped'
    }
    const existing = runtime.extensions.getExtension(entry.id)
    if (existing) {
      return state.loads.get(entry.id)?.path === existing.path ? 'loaded' : 'failed'
    }
    let prepared: PreparedExtensionLoad | undefined
    const hasNetworkRules =
      entry.permissions.includes('declarativeNetRequest') ||
      entry.permissions.includes('declarativeNetRequestWithHostAccess')
    const networkReady = hasNetworkRules
      ? Promise.withResolvers<DnrExtensionRules | undefined>()
      : undefined
    try {
      if (state.route) {
        await this.catalog.recordRoute(state.route.partition)
        if (!this.isCurrentRuntime(runtime, state)) {
          return 'skipped'
        }
      }
      const root = join(this.root, '.runtime', String(process.pid))
      if (!this.runtimeRootReady) {
        // A crash can leave load copies behind. Never reuse their worker credentials.
        await rm(root, { recursive: true, force: true })
        await mkdir(root, { recursive: true, mode: 0o700 })
        this.runtimeRootReady = true
      }
      const statePartition = state.route
        ? createHash('sha256').update(state.route.partition).digest('hex')
        : 'primary'
      prepared = await prepareExtensionLoad(
        join(this.root, entry.directory),
        root,
        join(this.root, '.menus', entry.directory, `${statePartition}.json`)
      )
      if (!this.isCurrentRuntime(runtime, state)) {
        throw new Error('Browser extension profile was retired during preparation')
      }
      if (prepared.worker) {
        prepared.worker.dnrRules = networkReady?.promise
        if (prepared.worker.installation) {
          prepared.worker.installation.previousVersion = entry.previousVersion
        }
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
        compareBrowserExtensionVersions(result.version, entry.version) !== 0 ||
        !this.isCurrentRuntime(runtime, state)
      ) {
        if (result.path === prepared.path) {
          runtime.extensions.removeExtension(result.id)
        }
        throw new Error('Browser extension identity or version changed, or profile was retired')
      }
      state.loads.set(entry.id, prepared)
      if (hasNetworkRules) {
        const admitted = () => this.isCurrentRuntime(runtime, state)
        state.network ??= await state.openNetwork?.(admitted)
        const rules = await state.network?.load(
          result,
          join(this.root, entry.directory),
          entry.permissions,
          entry.hostPermissions,
          this.extensionOrder.get(entry.id) ?? 0
        )
        networkReady?.resolve(rules)
      }
      this.failures.delete(entry.id)
      return 'loaded'
    } catch {
      state.api.revoke(entry.id)
      state.network?.unload(entry.id)
      this.failures.add(entry.id)
      if (state.loads.has(entry.id)) {
        await this.unloadFrom(runtime, state, entry.id)
      } else if (prepared?.temporary) {
        await Promise.allSettled([
          prepared.worker?.installation?.pending,
          prepared.worker?.menus?.flush(),
          prepared.worker?.sidePanel?.flush()
        ])
        await rm(prepared.path, { recursive: true, force: true })
      }
      return 'failed'
    } finally {
      networkReady?.resolve(undefined)
    }
  }

  private async unload(id: string): Promise<void> {
    for (const [runtime, state] of this.runtimes) {
      await this.unloadFrom(runtime, state, id)
    }
  }

  private async unloadFrom(runtime: Runtime, state: RuntimeState, id: string): Promise<void> {
    state.api.revoke(id)
    state.network?.unload(id)
    const load = state.loads.get(id)
    if (!load) {
      return
    }
    if (runtime.extensions.getExtension(id)?.path === load.path) {
      runtime.extensions.removeExtension(id)
    }
    state.loads.delete(id)
    await Promise.allSettled([
      load.worker?.installation?.pending,
      load.worker?.menus?.flush(),
      load.worker?.sidePanel?.flush()
    ])
    if (load.temporary) {
      await rm(load.path, { recursive: true, force: true })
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
      await forgetExtensionNetworkRules(runtime, entry.id, runtime.getStoragePath())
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
    await this.removePackageFiles(entry.directory)
    if (entry.rollback) {
      await this.removePackageFiles(entry.rollback.directory)
    }
    if (storageStillOpen) {
      return false
    }
    await this.catalog.write((await this.catalog.read()).filter(({ id }) => id !== entry.id))
    return true
  }

  private async removePackageFiles(directory: string): Promise<void> {
    await Promise.all([
      rm(join(this.root, directory), { recursive: true, force: true }),
      rm(join(this.root, '.menus', directory), { recursive: true, force: true })
    ])
  }

  private scheduleIdle(runtime: Runtime): void {
    const state = this.runtimes.get(runtime)
    if (!state || state.guests !== 0 || state.idle || this.retired) {
      return
    }
    const idle = setTimeout(() => {
      void this.enqueue(() => (state.idle === idle ? this.detach(runtime) : undefined)).catch(
        () => {}
      )
    }, IDLE_TIMEOUT_MS)
    state.idle = idle
    idle.unref()
  }
}
