import type {
  BrowserCookieImportResult,
  BrowserSessionProfileSource
} from '../../shared/browser-workspace-types'
import {
  detectInstalledBrowsers,
  importCookiesFromBrowser,
  importCookiesFromFile,
  selectBrowserProfile,
  type DetectedBrowser
} from './browser-cookie-import'
import { recordClientRouteCookieImportSource } from './client-route-cookie-import-source-store'
import { currentBrowserRoutePartitionBindingStore } from './browser-route-partition-binding-runtime'
import { resolveBrowserRoutePartitionBinding } from './browser-route-partition-migration'
import { browserSessionRegistry } from './browser-session-registry'
import { getPairedRuntimeBrowserClientRouteIdentity } from './paired-runtime-browser-client-host-runtime'

type ClientRouteCookieImportTarget = {
  environmentId: string
  browserProfileId: string
}

export type ClientRouteCookieImportRequest = ClientRouteCookieImportTarget & {
  browserFamily: string
  browserProfile?: string
}

type ClientRouteCookieSource = {
  importInto: (partition: string) => Promise<BrowserCookieImportResult>
  badge: Omit<BrowserSessionProfileSource, 'importedAt'>
}

type ClientRouteCookieImportFailure = { ok: false; reason: string }

/**
 * Imports desktop-browser cookies into the client-hosted route partition of a
 * paired server, or null when that server's pages are not client-hosted and the
 * caller should fall through to the server-side import RPC.
 *
 * The renderer names an environment and a browser session profile; main derives
 * and validates the partition, so no caller can address storage directly.
 */
export async function importCookiesIntoClientRoutePartition(
  request: ClientRouteCookieImportRequest
): Promise<BrowserCookieImportResult | null> {
  return importIntoClientRoutePartition(request, async () => {
    const browser = resolveImportSource(request)
    if ('reason' in browser) {
      return browser
    }
    return {
      importInto: (partition) => importCookiesFromBrowser(browser.source, partition),
      badge: {
        browserFamily: browser.source.family,
        profileName: importedProfileName(browser.source)
      }
    }
  })
}

/** Null when this desktop does not host the environment's pages; a remote file is never read. */
export async function importCookieFileIntoClientRoutePartition(
  target: ClientRouteCookieImportTarget,
  pickFile: () => Promise<string | null>
): Promise<BrowserCookieImportResult | null> {
  return importIntoClientRoutePartition(target, async () => {
    const filePath = await pickFile()
    if (!filePath) {
      return { ok: false, reason: 'canceled' }
    }
    return {
      importInto: (partition) => importCookiesFromFile(filePath, partition),
      badge: { browserFamily: 'manual' }
    }
  })
}

async function importIntoClientRoutePartition(
  target: ClientRouteCookieImportTarget,
  resolveSource: () => Promise<ClientRouteCookieSource | ClientRouteCookieImportFailure>
): Promise<BrowserCookieImportResult | null> {
  const routeIdentity = getPairedRuntimeBrowserClientRouteIdentity(target.environmentId)
  if (!routeIdentity) {
    return null
  }
  const profile = browserSessionRegistry.getProfile(target.browserProfileId)
  if (!profile) {
    return { ok: false, reason: 'Session profile not found.' }
  }
  const source = await resolveSource()
  if ('reason' in source) {
    return source
  }
  let partition: string
  try {
    partition = bindRoutePartition(routeIdentity, target.browserProfileId)
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) }
  }
  const result = await source.importInto(partition)
  // Why: picking and importing take seconds. A host replacement inside that window retargets the
  // route, so reporting success here would badge a partition no page will ever read from.
  const settled = settledRoutePartition(target)
  if (settled !== partition) {
    return {
      ok: false,
      reason:
        settled === null
          ? 'The connection to this server ended during the import. Reconnect and try again.'
          : 'This server was re-paired during the import. Try again.'
    }
  }
  if (!result.ok) {
    return result
  }
  // Why: per-environment, not the local registry — the badge must describe the jar
  // that received the cookies (this desktop's route partition for THIS server),
  // never the local profile jar the import deliberately bypassed.
  recordClientRouteCookieImportSource({
    environmentId: target.environmentId,
    profileId: target.browserProfileId,
    source: { ...source.badge, importedAt: Date.now() }
  })
  return {
    ...result,
    profileId: target.browserProfileId,
    googleCookieClearTarget: {
      label: profile.label,
      local: {
        profileId: profile.id,
        environmentId: target.environmentId,
        partition,
        routeIdentity: JSON.stringify(routeIdentity)
      }
    }
  }
}

/** Partition the route resolves to now, or null when the host no longer serves this environment. */
function settledRoutePartition(target: ClientRouteCookieImportTarget): string | null {
  const routeIdentity = getPairedRuntimeBrowserClientRouteIdentity(target.environmentId)
  if (!routeIdentity) {
    return null
  }
  try {
    return bindRoutePartition(routeIdentity, target.browserProfileId)
  } catch {
    return null
  }
}

export function bindRoutePartition(
  routeIdentity: NonNullable<ReturnType<typeof getPairedRuntimeBrowserClientRouteIdentity>>,
  browserProfileId: string
): string {
  browserSessionRegistry.requireRouteBrowserProfile(browserProfileId)
  const bindings = currentBrowserRoutePartitionBindingStore()
  const derived = resolveBrowserRoutePartitionBinding({
    bindings,
    identity: {
      quirkyProfileId: routeIdentity.quirkyProfileId,
      browserProfileId,
      authorityConnectionIdentity: routeIdentity.authorityConnectionIdentity,
      executionHostIdentity: routeIdentity.executionHostIdentity
    },
    compatibleIdentity: {
      quirkyProfileId: routeIdentity.quirkyProfileId,
      browserProfileId,
      authorityConnectionIdentity: routeIdentity.pairingAuthorityConnectionIdentity,
      executionHostIdentity: routeIdentity.executionHostIdentity
    },
    legacyIdentity: {
      quirkyProfileId: routeIdentity.quirkyProfileId,
      browserProfileId,
      authorityConnectionIdentity: routeIdentity.legacyAuthorityConnectionIdentity,
      executionHostIdentity: routeIdentity.legacyExecutionHostIdentity
    },
    storageScope: routeIdentity.storageScope
  })
  const persisted = bindings.get(derived.partition)
  if (persisted === null) {
    bindings.set(
      derived.partition,
      derived.bindingFingerprint,
      routeIdentity.storageScope,
      derived.aliasFingerprint
    )
  } else if (persisted !== derived.bindingFingerprint) {
    throw new Error('browser_route_partition_binding_conflict')
  }
  return derived.partition
}

function resolveImportSource(
  request: ClientRouteCookieImportRequest
): { source: DetectedBrowser } | { ok: false; reason: string } {
  // Why: browserProfile reaches a filesystem path, so reject traversal before use.
  if (
    request.browserProfile &&
    (/[/\\]/.test(request.browserProfile) || request.browserProfile.includes('..'))
  ) {
    return { ok: false, reason: 'Invalid browser profile name.' }
  }
  const browser = detectInstalledBrowsers().find((entry) => entry.family === request.browserFamily)
  if (!browser) {
    return { ok: false, reason: 'Browser not found on this system.' }
  }
  if (!request.browserProfile || request.browserProfile === browser.selectedProfile) {
    return { source: browser }
  }
  const reselected = selectBrowserProfile(browser, request.browserProfile)
  if (!reselected) {
    return {
      ok: false,
      reason: `No cookies database found for profile "${request.browserProfile}".`
    }
  }
  return { source: reselected }
}

function importedProfileName(browser: DetectedBrowser): string {
  return (
    browser.profiles.find((entry) => entry.directory === browser.selectedProfile)?.name ??
    browser.selectedProfile
  )
}
