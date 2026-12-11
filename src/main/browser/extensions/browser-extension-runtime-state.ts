import { createHash } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { compareBrowserExtensionVersions } from '../../../shared/browser-extensions'
import type {
  ExtensionWorkerApiHost,
  ExtensionProtocolSession
} from './api-runtime/worker-api-host'
import type { PreparedExtensionLoad } from './api-runtime/worker-load'
import type { DnrExtensionRules } from './declarative-net-request/extension-rules'
import type { ExtensionNetworkSession } from './declarative-net-request/network-session'

export type Runtime = Pick<Electron.Session, 'clearStorageData' | 'getStoragePath'> &
  ExtensionProtocolSession & {
    extensions: Pick<Electron.Extensions, 'getExtension' | 'loadExtension' | 'removeExtension'>
  }

export type RouteAdmission = { partition: string; admitted: () => boolean }

export type RuntimeState = {
  guests: number
  idle?: NodeJS.Timeout
  api: ExtensionWorkerApiHost
  loads: Map<string, PreparedExtensionLoad>
  network?: ExtensionNetworkSession
  openNetwork?: (admitted: () => boolean) => Promise<ExtensionNetworkSession | undefined>
  route?: RouteAdmission
}

/** Waits out the worker's pending writes, then deletes the load copy when it was staged temporarily. */
export async function releasePreparedLoad(load: PreparedExtensionLoad): Promise<void> {
  await Promise.allSettled([
    load.worker?.installation?.pending,
    load.worker?.menus?.flush(),
    load.worker?.sidePanel?.flush()
  ])
  if (load.temporary) {
    await rm(load.path, { recursive: true, force: true })
  }
}

/** Revokes one extension's worker and network access in a runtime and removes it from Chromium. */
export async function unloadExtensionFrom(
  runtime: Runtime,
  state: RuntimeState,
  id: string
): Promise<void> {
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
  await releasePreparedLoad(load)
}

export function declaresNetworkRules(permissions: readonly string[]): boolean {
  return (
    permissions.includes('declarativeNetRequest') ||
    permissions.includes('declarativeNetRequestWithHostAccess')
  )
}

/** Opens the runtime's network session on first use, then loads one extension's declarative rules. */
export async function loadNetworkRules(
  state: RuntimeState,
  admitted: () => boolean,
  ...loadArguments: Parameters<ExtensionNetworkSession['load']>
): Promise<DnrExtensionRules | undefined> {
  state.network ??= await state.openNetwork?.(admitted)
  return state.network?.load(...loadArguments)
}

export function menuStatePartition(route: RouteAdmission | undefined): string {
  return route ? createHash('sha256').update(route.partition).digest('hex') : 'primary'
}

/** Registers the prepared worker with the runtime's API host, if the extension has one. */
export function admitPreparedWorker(
  state: RuntimeState,
  entry: { id: string; previousVersion?: string },
  prepared: PreparedExtensionLoad,
  dnrRules: Promise<DnrExtensionRules | undefined> | undefined
): void {
  if (!prepared.worker) {
    return
  }
  prepared.worker.dnrRules = dnrRules
  if (prepared.worker.installation) {
    prepared.worker.installation.previousVersion = entry.previousVersion
  }
  state.api.admit(entry.id, prepared.worker)
}

/** True when Chromium loaded the prepared copy of exactly the catalogued extension id and version. */
export function isRequestedLoad(
  loaded: Electron.Extension,
  preparedPath: string,
  entry: { id: string; version: string }
): boolean {
  return (
    loaded.id === entry.id &&
    loaded.path === preparedPath &&
    compareBrowserExtensionVersions(loaded.version, entry.version) === 0
  )
}
