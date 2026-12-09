import type { BrowserCookieImportResult } from '../../shared/browser-workspace-types'
import {
  browserCookieImportSource,
  cookieFileImportSource,
  importIntoRoutePartition,
  type RouteCookieImportFailure,
  type RouteCookieImportSource
} from './browser-route-partition-cookie-import'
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
  return importIntoClientRoutePartition(request, async () => browserCookieImportSource(request))
}

/** Null when this desktop does not host the environment's pages; a remote file is never read. */
export async function importCookieFileIntoClientRoutePartition(
  target: ClientRouteCookieImportTarget,
  pickFile: () => Promise<string | null>
): Promise<BrowserCookieImportResult | null> {
  return importIntoClientRoutePartition(target, () => cookieFileImportSource(pickFile))
}

async function importIntoClientRoutePartition(
  target: ClientRouteCookieImportTarget,
  resolveSource: () => Promise<RouteCookieImportSource | RouteCookieImportFailure>
): Promise<BrowserCookieImportResult | null> {
  const routeIdentity = getPairedRuntimeBrowserClientRouteIdentity(target.environmentId)
  if (!routeIdentity) {
    return null
  }
  const profile = browserSessionRegistry.getProfile(target.browserProfileId)
  if (!profile) {
    return { ok: false, reason: 'Session profile not found.' }
  }
  const imported = await importIntoRoutePartition(
    {
      bindPartition: () => bindRoutePartition(routeIdentity, target.browserProfileId),
      currentPartition: () => settledRoutePartition(target),
      // Why: picking and importing take seconds. A host replacement inside that window retargets the
      // route, so reporting success here would badge a partition no page will ever read from.
      routeChanged: (settled) => ({
        ok: false,
        reason:
          settled === null
            ? 'The connection to this server ended during the import. Reconnect and try again.'
            : 'This server was re-paired during the import. Try again.'
      })
    },
    resolveSource
  )
  if (!imported.ok) {
    return imported
  }
  // Why: per-environment, not the local registry — the badge must describe the jar
  // that received the cookies (this desktop's route partition for THIS server),
  // never the local profile jar the import deliberately bypassed.
  recordClientRouteCookieImportSource({
    environmentId: target.environmentId,
    profileId: target.browserProfileId,
    source: { ...imported.source.badge, importedAt: Date.now() }
  })
  return {
    ...imported.result,
    profileId: target.browserProfileId,
    googleCookieClearTarget: {
      label: profile.label,
      local: {
        profileId: profile.id,
        environmentId: target.environmentId,
        partition: imported.partition,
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
