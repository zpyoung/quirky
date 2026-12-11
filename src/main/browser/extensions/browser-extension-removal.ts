import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { BrowserExtensionCatalog, StoredBrowserExtension } from './browser-extension-catalog'
import type { Runtime } from './browser-extension-runtime-state'
import { forgetExtensionNetworkRules } from './declarative-net-request/network-hooks'

export type BrowserExtensionRemovalContext = {
  root: string
  catalog: BrowserExtensionCatalog
  loaded: ReadonlyMap<Runtime, ReadonlySet<string>>
  primaryRuntime: () => Runtime
  routeRuntime?: (partition: string) => Runtime
}

export async function removePackageFiles(root: string, directory: string): Promise<void> {
  await Promise.all([
    rm(join(root, directory), { recursive: true, force: true }),
    rm(join(root, '.menus', directory), { recursive: true, force: true })
  ])
}

export async function discardUnreferencedPackageFiles(
  root: string,
  directory: string
): Promise<void> {
  await removePackageFiles(root, directory).catch((error) => {
    console.warn('[browser extensions] Could not remove unreferenced package files:', error)
  })
}

/**
 * Deletes a removed extension's storage and package files. Returns false, leaving the catalog
 * entry for a later attempt, while Chromium still holds the extension's settings open.
 */
export async function clearRemovedExtension(
  context: BrowserExtensionRemovalContext,
  entry: StoredBrowserExtension
): Promise<boolean> {
  const targets = [context.primaryRuntime()]
  if (context.routeRuntime) {
    for (const partition of await context.catalog.routePartitions()) {
      targets.push(context.routeRuntime(partition))
    }
  }
  let storageStillOpen = false
  for (const runtime of targets) {
    await runtime.clearStorageData({ origin: `chrome-extension://${entry.id}` })
    await forgetExtensionNetworkRules(runtime, entry.id, runtime.getStoragePath())
    // Chromium holds open a loaded extension's settings database until restart.
    if (context.loaded.get(runtime)?.has(entry.id)) {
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
  await removePackageFiles(context.root, entry.directory)
  if (entry.rollback) {
    await removePackageFiles(context.root, entry.rollback.directory)
  }
  if (storageStillOpen) {
    return false
  }
  await context.catalog.write((await context.catalog.read()).filter(({ id }) => id !== entry.id))
  return true
}
