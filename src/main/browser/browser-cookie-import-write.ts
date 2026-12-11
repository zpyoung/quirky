import type { Cookie } from 'electron'
import type {
  CookieClearIdentity,
  CookieClearPartitionKey,
  CookieImportWriteStore,
  CookieImportWriter
} from './browser-cookie-import-clear'
import type { SourcePartitionRead } from './browser-cookie-source-partition'
import { CookieSessionUnavailable } from './browser-cookie-import-clear'

export const MAX_COOKIE_IMPORT_ENTRIES = 1_000
const COOKIE_BATCH_SIZE = 250

export type ImportedCookieFields = {
  url: string
  name: string
  value: string
  domain: string
  path: string
  secure: boolean
  httpOnly: boolean
  sameSite: Cookie['sameSite']
  expirationDate: number | undefined
}

export type ImportWritePlan =
  | { status: 'write'; identity: CookieClearIdentity }
  | { status: 'skip'; reason: string }

const HOST_PREFIX = '__Host-'

export function importedCookieIdentity(
  cookie: ImportedCookieFields,
  partitionKey: CookieClearPartitionKey | undefined
): CookieClearIdentity {
  // Source host-only cookies must omit domain in CDP to avoid widening their scope.
  const isHostPrefixed = cookie.name.startsWith(HOST_PREFIX)
  return {
    url: cookie.url,
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    hostOnly: isHostPrefixed || !cookie.domain.startsWith('.'),
    path: isHostPrefixed ? '/' : cookie.path,
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    sameSite: cookie.sameSite,
    ...(cookie.expirationDate === undefined ? {} : { expirationDate: cookie.expirationDate }),
    ...(partitionKey ? { partitionKey } : {})
  }
}

/**
 * Decides how one source cookie is written.
 *
 * Why (STA-4300): a cookie whose partition identity is unreadable is skipped and counted, never
 * written unpartitioned. Downgrading it would import a cookie the site cannot see while reporting a
 * clean success — the silent-loss shape behind STA-4013/4061/4090/4170.
 */
export function planImportedCookieWrite(
  cookie: ImportedCookieFields,
  partition: SourcePartitionRead
): ImportWritePlan {
  if (partition.status === 'unreadable') {
    return { status: 'skip', reason: partition.reason }
  }
  return {
    status: 'write',
    identity: importedCookieIdentity(
      cookie,
      partition.status === 'partitioned' ? partition.partitionKey : undefined
    )
  }
}

export type SourceCookieToWrite = ImportedCookieFields & { partition: SourcePartitionRead }

export type ImportWritePhase = {
  importedCount: number
  writeRejected: number
  expired: number
  partitionSkipped: number
  domains: Set<string>
  limited: number
}

export function emptyImportWritePhase(): ImportWritePhase {
  return {
    importedCount: 0,
    writeRejected: 0,
    expired: 0,
    partitionSkipped: 0,
    domains: new Set<string>(),
    limited: 0
  }
}

/** The only fields planning needs — path B plans over rows that have no resolved `url` yet. */
export type PlannableCookie = { domain: string; partition: SourcePartitionRead }

export type ImportWriteSkip<T extends PlannableCookie = SourceCookieToWrite> = {
  cookie: T
  reason: string
}

export type ImportWritePlanResult<T extends PlannableCookie = SourceCookieToWrite> = {
  writes: T[]
  skips: ImportWriteSkip<T>[]
}

export function planImportWrites<T extends PlannableCookie>(
  cookies: readonly T[]
): ImportWritePlanResult<T> {
  const writes: T[] = []
  const skips: ImportWriteSkip<T>[] = []
  for (const cookie of cookies) {
    // Why: the skip decision is the partition read itself — the same condition
    // planImportedCookieWrite uses — so path B can plan before it has resolved a write URL.
    if (cookie.partition.status === 'unreadable') {
      skips.push({ cookie, reason: cookie.partition.reason })
    } else {
      writes.push(cookie)
    }
  }
  return { writes, skips }
}

// Why: cookie values are secret; only the domain is ever logged or summarized.
function summaryDomain(domain: string): string {
  return domain.startsWith('.') ? domain.slice(1) : domain
}

export function isExpiredImportRow(cookie: { expirationDate?: number }): boolean {
  return cookie.expirationDate !== undefined && cookie.expirationDate <= Date.now() / 1_000
}

export function writeImportedCookiesAtomically(
  store: Pick<CookieImportWriteStore, 'withImportRollback'>,
  cookies: readonly SourceCookieToWrite[]
): Promise<ImportWritePhase> {
  return store.withImportRollback((writes) => writeImportedCookies(writes, cookies))
}

export async function writeImportedCookies(
  store: CookieImportWriter,
  cookies: readonly SourceCookieToWrite[]
): Promise<ImportWritePhase> {
  const phase = emptyImportWritePhase()
  const batch: CookieClearIdentity[] = []
  let selected = 0
  const flush = async (): Promise<void> => {
    for (let index = batch.length - 1; index >= 0; index--) {
      if (isExpiredImportRow(batch[index])) {
        batch.splice(index, 1)
        phase.expired++
      }
    }
    let confirmed: ReadonlySet<number> | undefined
    if (batch.length > 1 && store.writeVerifiedCookieBatch) {
      try {
        confirmed = await store.writeVerifiedCookieBatch(batch)
      } catch (error) {
        if (error instanceof CookieSessionUnavailable) {
          throw error
        }
        // A bad row can reject a whole batch. Try each coordinate without exposing errors.
      }
    }
    for (const [index, identity] of batch.entries()) {
      if (!confirmed?.has(index)) {
        if (isExpiredImportRow(identity)) {
          phase.expired++
          continue
        }
        try {
          await store.writeCookieIdentity(identity)
        } catch (error) {
          if (error instanceof CookieSessionUnavailable) {
            throw error
          }
          phase.writeRejected++
          continue
        }
      }
      phase.importedCount++
      if (identity.domain) {
        phase.domains.add(summaryDomain(identity.domain))
      }
    }
    batch.length = 0
  }
  for (const cookie of cookies) {
    if (isExpiredImportRow(cookie)) {
      phase.expired++
      continue
    }
    const plan = planImportedCookieWrite(cookie, cookie.partition)
    if (plan.status === 'skip') {
      phase.partitionSkipped++
      continue
    }
    if (selected >= MAX_COOKIE_IMPORT_ENTRIES) {
      phase.limited++
      continue
    }
    selected++
    batch.push(plan.identity)
    if (batch.length >= COOKIE_BATCH_SIZE) {
      await flush()
    }
  }
  if (batch.length > 0) {
    await flush()
  }
  return phase
}
