import { randomUUID } from 'node:crypto'
import { mkdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  compareBrowserExtensionVersions,
  type BrowserExtensionEntry,
  type BrowserExtensionPackage
} from '../../../shared/browser-extensions'
import {
  BrowserExtensionCatalog,
  listedBrowserExtension,
  type StoredBrowserExtension
} from './browser-extension-catalog'
import type { BrowserTabLifecycle } from './api-runtime/tab-operations'
import type { NavigationEvent } from './api-runtime/web-navigation'
import type { ExtensionTabSnapshot } from './api-runtime/tabs-api'
import { ExtensionWorkerApiHost } from './api-runtime/worker-api-host'
import type { WorkerCookieStore } from './api-runtime/worker-cookie-store'
import { prepareExtensionLoad, type PreparedExtensionLoad } from './api-runtime/worker-load'
import type { DnrExtensionRules } from './declarative-net-request/extension-rules'
import {
  clearRemovedExtension,
  discardUnreferencedPackageFiles,
  type BrowserExtensionRemovalContext
} from './browser-extension-removal'
import {
  admitPreparedWorker,
  declaresNetworkRules,
  isRequestedLoad,
  loadNetworkRules,
  menuStatePartition,
  releasePreparedLoad,
  unloadExtensionFrom,
  type RouteAdmission,
  type Runtime,
  type RuntimeState
} from './browser-extension-runtime-state'

const IDLE_TIMEOUT_MS = 60_000
const UPDATE_FAILED = 'The update could not load. The previous version is still installed.'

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
  private readonly removal: BrowserExtensionRemovalContext

  constructor(
    readonly root: string,
    private readonly stillOwnsProfile: () => boolean,
    primaryRuntime: () => Runtime,
    routeRuntime?: (partition: string) => Runtime
  ) {
    this.catalog = new BrowserExtensionCatalog(root)
    this.removal = {
      root,
      catalog: this.catalog,
      loaded: this.loaded,
      primaryRuntime,
      routeRuntime
    }
  }

  list(): Promise<BrowserExtensionEntry[]> {
    return this.enqueue(async () =>
      (await this.catalog.read())
        .filter(({ removed }) => !removed)
        .map((entry) => listedBrowserExtension(entry, this.failures.has(entry.id)))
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
          await clearRemovedExtension(this.removal, entry).catch(() => {})
        } else if (entry.enabled) {
          await (entry.rollback
            ? this.qualifyStagedUpdate(entry, entry.rollback)
            : this.load(runtime, entry))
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
    await Promise.all(
      Array.from(state.loads.keys(), (id) => unloadExtensionFrom(runtime, state, id))
    )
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
        if (!existing.removed || !(await clearRemovedExtension(this.removal, existing))) {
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
        await discardUnreferencedPackageFiles(this.root, entry.directory)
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
      await clearRemovedExtension(this.removal, removed)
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
      await discardUnreferencedPackageFiles(this.root, candidate.directory)
      return { reloaded: 0, failed: failures }
    }
    await discardUnreferencedPackageFiles(this.root, previous.directory)
    return result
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
    const hasNetworkRules = declaresNetworkRules(entry.permissions)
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
      prepared = await prepareExtensionLoad(
        join(this.root, entry.directory),
        root,
        join(this.root, '.menus', entry.directory, `${menuStatePartition(state.route)}.json`)
      )
      if (!this.isCurrentRuntime(runtime, state)) {
        throw new Error('Browser extension profile was retired during preparation')
      }
      admitPreparedWorker(state, entry, prepared, networkReady?.promise)
      const result = await runtime.extensions.loadExtension(prepared.path, {
        allowFileAccess: false
      })
      const loaded = this.loaded.get(runtime) ?? new Set<string>()
      loaded.add(result.id)
      this.loaded.set(runtime, loaded)
      if (
        !isRequestedLoad(result, prepared.path, entry) ||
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
        networkReady?.resolve(
          await loadNetworkRules(
            state,
            admitted,
            result,
            join(this.root, entry.directory),
            entry.permissions,
            entry.hostPermissions,
            this.extensionOrder.get(entry.id) ?? 0
          )
        )
      }
      this.failures.delete(entry.id)
      return 'loaded'
    } catch {
      state.api.revoke(entry.id)
      state.network?.unload(entry.id)
      this.failures.add(entry.id)
      if (state.loads.has(entry.id)) {
        await unloadExtensionFrom(runtime, state, entry.id)
      } else if (prepared?.temporary) {
        await releasePreparedLoad(prepared)
      }
      return 'failed'
    } finally {
      networkReady?.resolve(undefined)
    }
  }

  private async unload(id: string): Promise<void> {
    for (const [runtime, state] of this.runtimes) {
      await unloadExtensionFrom(runtime, state, id)
    }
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
