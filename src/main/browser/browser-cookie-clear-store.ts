import type { Cookie, Session } from 'electron'
import {
  openCookieDebuggerSession,
  type CookieClearDebugger
} from './browser-cookie-debugger-session'
import { normalizeCookieDomain } from './browser-cookie-import-policy'
import type {
  CookieClearIdentity,
  CookieClearPartitionKey,
  CookieClearStore,
  CookieImportWriteStore,
  CookieImportWriter
} from './browser-cookie-import-clear'
import { CookieImportRollbackError, CookieSessionUnavailable } from './browser-cookie-import-clear'
import { restoreEveryCookieIdentity } from './browser-cookie-identity-restore'
import { normalizeCookiePartitionSite } from './browser-cookie-source-partition'
import {
  isSavedSessionCookie,
  type SavedSessionCookie
} from './browser-session-cookie-snapshot-file'

import { cdpCookiesFromCommand, type CdpCookie } from './browser-cdp-cookie'

function cdpSameSite(sameSite: Cookie['sameSite']): 'Strict' | 'Lax' | 'None' | undefined {
  if (sameSite === 'strict') {
    return 'Strict'
  }
  if (sameSite === 'no_restriction') {
    return 'None'
  }
  return sameSite === 'lax' ? 'Lax' : undefined
}

function electronSameSite(sameSite: string | undefined): Cookie['sameSite'] {
  if (sameSite === 'Strict' || sameSite === 'None') {
    return sameSite === 'Strict' ? 'strict' : 'no_restriction'
  }
  return sameSite === 'Lax' ? 'lax' : 'unspecified'
}

function partitionKeyFromCdp(cookie: CdpCookie): CookieClearPartitionKey | undefined {
  const opaque = cookie.partitionKeyOpaque
  if (opaque === true || (opaque !== undefined && typeof opaque !== 'boolean')) {
    throw new Error('Could not snapshot cookie identity for an atomic clear')
  }
  const partitionKey = cookie.partitionKey
  if (partitionKey === undefined) {
    return undefined
  }
  const topLevelSite = normalizeCookiePartitionSite(partitionKey?.topLevelSite ?? '')
  if (!topLevelSite || typeof partitionKey?.hasCrossSiteAncestor !== 'boolean') {
    throw new Error('Could not snapshot cookie identity for an atomic clear')
  }
  return {
    topLevelSite,
    hasCrossSiteAncestor: partitionKey.hasCrossSiteAncestor
  }
}

function cookieScopeKey(
  name: string,
  domain: string | undefined,
  path: string | undefined,
  hostOnly: boolean
): string | null {
  const normalizedDomain = domain ? normalizeCookieDomain(domain) : null
  return normalizedDomain ? JSON.stringify([name, normalizedDomain, path || '/', hostOnly]) : null
}

function cdpCookieScopeKey(cookie: CdpCookie): string | null {
  return cookieScopeKey(cookie.name, cookie.domain, cookie.path, !cookie.domain?.startsWith('.'))
}

function indexCdpCookies(cookies: readonly CdpCookie[]): Map<string, CdpCookie[]> {
  const index = new Map<string, CdpCookie[]>()
  for (const cookie of cookies) {
    const key = cdpCookieScopeKey(cookie)
    if (!key) {
      continue
    }
    const matches = index.get(key) ?? []
    matches.push(cookie)
    index.set(key, matches)
  }
  return index
}

function identityFromCdpCookie(url: string, cdpCookie: CdpCookie): CookieClearIdentity {
  const partitionKey = partitionKeyFromCdp(cdpCookie)
  return {
    url,
    name: cdpCookie.name,
    value: cdpCookie.value,
    domain: cdpCookie.domain,
    hostOnly: !cdpCookie.domain?.startsWith('.'),
    path: cdpCookie.path,
    secure: cdpCookie.secure,
    httpOnly: cdpCookie.httpOnly,
    sameSite: electronSameSite(cdpCookie.sameSite),
    ...(cdpCookie.sourceScheme === undefined ? {} : { sourceScheme: cdpCookie.sourceScheme }),
    ...(cdpCookie.sourcePort === undefined ? {} : { sourcePort: cdpCookie.sourcePort }),
    ...(cdpCookie.session === true || cdpCookie.expires == null
      ? {}
      : { expirationDate: cdpCookie.expires }),
    ...(partitionKey ? { partitionKey } : {})
  }
}

export function cookieClearIdentitiesFromCdp(
  cookies: readonly { cookie: Cookie; url: string }[],
  cdpCookies: readonly CdpCookie[]
): CookieClearIdentity[] {
  const identities: CookieClearIdentity[] = []
  const seen = new Set<string>()
  const cdpCookieIndex = indexCdpCookies(cdpCookies)
  for (const item of cookies) {
    const key = cookieScopeKey(
      item.cookie.name,
      item.cookie.domain,
      item.cookie.path,
      item.cookie.hostOnly ?? !item.cookie.domain?.startsWith('.')
    )
    const matches = key ? (cdpCookieIndex.get(key) ?? []) : []
    if (matches.length === 0) {
      throw new Error('Could not snapshot cookie identity for an atomic clear')
    }
    for (const match of matches) {
      const key = JSON.stringify([
        item.url,
        match.name,
        match.domain,
        match.path,
        partitionKeyFromCdp(match) ?? null
      ])
      if (seen.has(key)) {
        continue
      }
      seen.add(key)
      identities.push(identityFromCdpCookie(item.url, match))
    }
  }
  return identities
}

export function cdpSetCookieParamsFromIdentity(
  identity: CookieClearIdentity
): Record<string, unknown> {
  const sameSite = cdpSameSite(identity.sameSite)
  return {
    url: identity.url,
    name: identity.name,
    value: identity.value,
    ...(identity.hostOnly ? {} : { domain: identity.domain }),
    ...(identity.path ? { path: identity.path } : {}),
    secure: identity.secure,
    httpOnly: identity.httpOnly,
    ...(sameSite ? { sameSite } : {}),
    ...(identity.expirationDate === undefined ? {} : { expires: identity.expirationDate }),
    ...(identity.partitionKey ? { partitionKey: identity.partitionKey } : {}),
    ...(identity.sourceScheme === undefined ? {} : { sourceScheme: identity.sourceScheme }),
    ...(identity.sourcePort === undefined ? {} : { sourcePort: identity.sourcePort })
  }
}

function cdpSetCookieSucceeded(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || !('success' in value)) {
    return true
  }
  return value.success !== false
}

async function snapshotClearIdentitiesFromCdp(
  cookieDebugger: CookieClearDebugger,
  cookies: readonly { cookie: Cookie; url: string }[]
): Promise<CookieClearIdentity[]> {
  const result = await cookieDebugger.sendCommand('Network.getAllCookies')
  return cookieClearIdentitiesFromCdp(cookies, cdpCookiesFromCommand(result))
}

async function writeIdentityWithCdp(
  cookieDebugger: CookieClearDebugger,
  identity: CookieClearIdentity,
  failureLabel: string
): Promise<void> {
  const result = await cookieDebugger.sendCommand(
    'Network.setCookie',
    cdpSetCookieParamsFromIdentity(identity)
  )
  // Why: Network.setCookie reports rejection in the reply rather than throwing, so an unchecked
  // call reads as a successful write of a cookie that was never stored.
  if (!cdpSetCookieSucceeded(result)) {
    throw new Error(`Could not ${failureLabel} cookie`)
  }
}

async function writeVerifiedCookieBatch(
  cookieDebugger: CookieClearDebugger,
  identities: readonly CookieClearIdentity[]
): Promise<ReadonlySet<number>> {
  const scopes = new Set<string>()
  for (const identity of identities) {
    const key = cookieScopeKey(
      identity.name,
      identity.domain,
      identity.path,
      identity.hostOnly === true
    )
    const coordinate = JSON.stringify([key, identity.partitionKey])
    // Repeated coordinates must be written in source order, including when the last one fails.
    if (!key || scopes.has(coordinate)) {
      return new Set()
    }
    scopes.add(coordinate)
  }
  await cookieDebugger.sendCommand('Network.setCookies', {
    cookies: identities.map(cdpSetCookieParamsFromIdentity)
  })
  const live = indexCdpCookies(
    cdpCookiesFromCommand(await cookieDebugger.sendCommand('Network.getAllCookies'))
  )
  const confirmed = new Set<number>()
  for (const [index, identity] of identities.entries()) {
    const key = cookieScopeKey(
      identity.name,
      identity.domain,
      identity.path,
      identity.hostOnly === true
    )
    if (
      key &&
      live
        .get(key)
        ?.some(
          (cookie) =>
            !cookie.partitionKeyOpaque &&
            (cookie.partitionKey
              ? normalizeCookiePartitionSite(cookie.partitionKey.topLevelSite ?? '')
              : undefined) === identity.partitionKey?.topLevelSite &&
            cookie.partitionKey?.hasCrossSiteAncestor ===
              identity.partitionKey?.hasCrossSiteAncestor &&
            cookie.value === identity.value &&
            cookie.secure === identity.secure &&
            cookie.httpOnly === identity.httpOnly &&
            electronSameSite(cookie.sameSite) === identity.sameSite &&
            (identity.expirationDate === undefined
              ? cookie.session === true
              : cookie.session !== true &&
                cookie.expires !== undefined &&
                Math.abs(cookie.expires - identity.expirationDate) < 1)
        )
    ) {
      confirmed.add(index)
    }
  }
  return confirmed
}

export async function readSessionCookieIdentities(
  target: Session,
  includePersistent = false
): Promise<SavedSessionCookie[]> {
  const { attach, dispose } = openCookieDebuggerSession(target)
  try {
    const result = await (await attach()).debugger.sendCommand('Network.getAllCookies')
    if (
      typeof result !== 'object' ||
      result === null ||
      !('cookies' in result) ||
      !Array.isArray(result.cookies)
    ) {
      throw new Error('Could not read browser session cookies')
    }
    const saved: SavedSessionCookie[] = []
    for (const cookie of cdpCookiesFromCommand(result)) {
      if ((!includePersistent && cookie.session !== true) || cookie.partitionKeyOpaque) {
        continue
      }
      let partitionKey: CookieClearPartitionKey | undefined
      try {
        partitionKey = partitionKeyFromCdp(cookie)
      } catch {
        continue
      }
      const row = {
        name: cookie.name,
        value: cookie.value,
        domain: cookie.domain,
        hostOnly: !cookie.domain?.startsWith('.'),
        path: cookie.path,
        secure: cookie.secure,
        httpOnly: cookie.httpOnly,
        sameSite: electronSameSite(cookie.sameSite),
        ...(partitionKey ? { partitionKey } : {})
      }
      if (isSavedSessionCookie(row)) {
        saved.push(row)
      }
    }
    return saved
  } finally {
    dispose()
  }
}

async function readCookieJournal(
  cookieDebugger: CookieClearDebugger
): Promise<Map<string, CookieClearIdentity>> {
  const result = await cookieDebugger.sendCommand('Network.getAllCookies')
  if (
    typeof result !== 'object' ||
    !result ||
    !('cookies' in result) ||
    !Array.isArray(result.cookies)
  ) {
    throw new Error('Could not read the browser cookie journal')
  }
  const journal = new Map<string, CookieClearIdentity>()
  for (const cookie of cdpCookiesFromCommand(result)) {
    const host = normalizeCookieDomain(cookie.domain ?? '')
    const secureSource = cookie.sourceScheme === 'Secure' || (!cookie.sourceScheme && cookie.secure)
    const url = host && URL.parse(`${secureSource ? 'https' : 'http'}://${host}/`)
    if (!url || cookie.partitionKeyOpaque) {
      continue
    }
    if (cookie.sourcePort && cookie.sourcePort > 0) {
      url.port = String(cookie.sourcePort)
    }
    const identity = identityFromCdpCookie(url.href, cookie)
    journal.set(importCoordinate(identity), identity)
  }
  return journal
}

function importCoordinate(identity: CookieClearIdentity): string {
  const url = new URL(identity.url)
  const secureSource = url.protocol === 'https:'
  return JSON.stringify([
    cookieScopeKey(identity.name, identity.domain, identity.path, identity.hostOnly === true),
    identity.partitionKey?.topLevelSite,
    identity.partitionKey?.hasCrossSiteAncestor,
    identity.sourceScheme ?? (secureSource ? 'Secure' : 'NonSecure'),
    identity.sourcePort ?? Number(url.port || (secureSource ? 443 : 80))
  ])
}

function matchesImportValue(live: CookieClearIdentity, attempted: CookieClearIdentity): boolean {
  return (
    live.value === attempted.value &&
    live.secure === attempted.secure &&
    live.httpOnly === attempted.httpOnly &&
    live.sameSite === attempted.sameSite
  )
}

async function withCookieImportRollback<T>(
  targetSession: Session,
  active: () => Promise<CookieClearDebugger>,
  run: (writes: CookieImportWriter) => Promise<T>
): Promise<T> {
  let before: Map<string, CookieClearIdentity> | undefined
  const attempted = new Map<string, CookieClearIdentity[]>()
  const record = async (identities: readonly CookieClearIdentity[]) => {
    const debug = await active()
    if (!before) {
      try {
        before = await readCookieJournal(debug)
      } catch {
        throw new CookieSessionUnavailable('Could not snapshot cookies before the import')
      }
    }
    for (const identity of identities) {
      const key = importCoordinate(identity)
      const writes = attempted.get(key)
      if (writes) {
        writes.push(identity)
      } else {
        attempted.set(key, [identity])
      }
    }
    return debug
  }

  try {
    return await run({
      writeCookieIdentity: async (identity) =>
        writeIdentityWithCdp(await record([identity]), identity, 'import'),
      writeVerifiedCookieBatch: async (identities) =>
        writeVerifiedCookieBatch(await record(identities), identities)
    })
  } catch (error) {
    if (!before || !attempted.size) {
      throw error
    }
    // A timed-out write may retire the first CDP target. Recover on a fresh target in the same jar.
    const recovery = openCookieDebuggerSession(targetSession)
    try {
      const debug = (await recovery.attach()).debugger
      const live = await readCookieJournal(debug)
      const restore: CookieClearIdentity[] = []
      for (const [key, writes] of attempted) {
        const current = live.get(key)
        if (current && writes.some((identity) => matchesImportValue(current, identity))) {
          restore.push(before.get(key) ?? { ...current, expirationDate: 0 })
        }
      }
      await restoreEveryCookieIdentity(restore, (identity) =>
        writeIdentityWithCdp(debug, identity, 'roll back imported')
      )
    } catch (rollbackError) {
      throw new CookieImportRollbackError(
        [error, rollbackError],
        'Could not roll back failed cookie import'
      )
    } finally {
      recovery.dispose()
    }
    throw error
  }
}

export function openCookieClearStore(
  targetSession: Session
): CookieClearStore & CookieImportWriteStore & { dispose: () => void } {
  const { attach, dispose } = openCookieDebuggerSession(targetSession)
  return {
    get: (filter) => targetSession.cookies.get(filter),
    remove: (url, name) => targetSession.cookies.remove(url, name),
    snapshotClearIdentities: async (cookies) =>
      snapshotClearIdentitiesFromCdp((await attach()).debugger, cookies),
    restoreClearIdentities: async (identities) => {
      const cookieDebugger = (await attach()).debugger
      await restoreEveryCookieIdentity(identities, (identity) =>
        writeIdentityWithCdp(cookieDebugger, identity, 'restore')
      )
    },
    writeCookieIdentity: async (identity) =>
      writeIdentityWithCdp((await attach()).debugger, identity, 'import'),
    writeVerifiedCookieBatch: async (identities) =>
      writeVerifiedCookieBatch((await attach()).debugger, identities),
    withImportRollback: (run) =>
      withCookieImportRollback(targetSession, async () => (await attach()).debugger, run),
    dispose
  }
}
