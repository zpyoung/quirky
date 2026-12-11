import { dialog, session, type BrowserWindow } from 'electron'
import { summarizePartitionSkips } from './browser-cookie-partition-summary'
import type {
  BrowserCookieImportResult,
  BrowserCookieImportSummary
} from '../../shared/browser-workspace-types'
import {
  isGoogleSourceBoundCookie,
  isNonTransplantableCookieDomain,
  normalizeCookieImportDomain
} from './browser-cookie-import-policy'
import {
  acquireCookieMutationLock,
  CookieImportRollbackError,
  type CookieClearStore,
  type CookieImportWriteStore
} from './browser-cookie-import-clear'
import { openCookieClearStore } from './browser-cookie-clear-store'
import {
  BROWSER_IMPORT_ENCRYPTION_UNAVAILABLE,
  canProtectBrowserData
} from './browser-data-encryption'
import {
  emptyImportWritePhase,
  planImportWrites,
  writeImportedCookiesAtomically,
  type ImportWritePhase
} from './browser-cookie-import-write'
import { readFile } from 'node:fs/promises'
import { diag } from './browser-cookie-import-diagnostics'
import {
  validateCookieEntry,
  type RawCookieEntry,
  type ValidatedCookie
} from './browser-cookie-validation'

// Why (STA-4300): the import writes get a store with no `set` on it and no Session behind it, so
// the partition-dropping write is not merely unused here — it cannot be reached.
export type CookieImportSessionStore = CookieClearStore &
  CookieImportWriteStore & { dispose: () => void }

export type CookieImportTarget = {
  partition: string
  // Why (STA-4601): the live-jar lock is keyed on an object, and this path no longer holds the
  // Session that STA-4300 moved behind openWriteStore. session.fromPartition returns the SAME
  // instance for one partition string, so carrying that instance here is what keeps this path's
  // lock and the native path's lock on ONE key — a fresh object per call would serialise nothing.
  mutationLockOwner: object
  openWriteStore: () => CookieImportSessionStore
  flushStore?: () => Promise<void>
}

export type CookieImportOptions = {
  canReportPartitionSkippedCookies?: boolean
}

export function cookieImportTarget(targetPartition: string): CookieImportTarget {
  const targetSession = session.fromPartition(targetPartition)
  return {
    partition: targetPartition,
    mutationLockOwner: targetSession,
    openWriteStore: () => openCookieClearStore(targetSession),
    flushStore: () => targetSession.cookies.flushStore()
  }
}

export async function importValidatedCookies(
  cookies: ValidatedCookie[],
  totalInput: number,
  target: CookieImportTarget,
  options: CookieImportOptions = {}
): Promise<BrowserCookieImportResult> {
  const targetPartition = target.partition
  const importDomainCache = new Map<string, boolean>()
  const validDomainCookies = cookies.filter((cookie) => {
    let valid = importDomainCache.get(cookie.domain)
    if (valid === undefined) {
      valid = normalizeCookieImportDomain(cookie.domain) !== null
      importDomainCache.set(cookie.domain, valid)
    }
    return valid
  })
  const sourceBoundFiltered = validDomainCookies.filter(
    (cookie) => !isGoogleSourceBoundCookie(cookie.name, cookie.domain)
  )
  // Preserve device-bound sessions.
  const importableCookies = sourceBoundFiltered.filter(
    (cookie) => !isNonTransplantableCookieDomain(cookie.domain)
  )
  const integritySkipped = validDomainCookies.length - sourceBoundFiltered.length
  const nonTransplantableSkipped = sourceBoundFiltered.length - importableCookies.length
  const googleCookiesSkipped = integritySkipped + nonTransplantableSkipped
  const invalidDomainSkipped = cookies.length - validDomainCookies.length
  diag(
    `importValidatedCookies: ${cookies.length} validated, ${invalidDomainSkipped} unsafe-domain skipped, ${integritySkipped} source-bound skipped, ${nonTransplantableSkipped} non-transplantable skipped of ${totalInput} total, partition="${targetPartition}"`
  )
  // Refuse unsupported reporting before opening the jar.
  const plan = planImportWrites(importableCookies)

  // Refuse before mutation when an older client cannot report partition skips.
  if (options.canReportPartitionSkippedCookies === false && plan.skips.length > 0) {
    return {
      ok: false,
      reason:
        'This Quirky client cannot report cookies skipped for an unreadable site partition. Update Quirky on this device and try again.'
    }
  }
  // Partition skips are a breakdown of skippedCookies, not an additional count.
  const partitionSkipped = plan.skips.length
  let skipped = totalInput - importableCookies.length + partitionSkipped
  let phase: ImportWritePhase = emptyImportWritePhase()
  // Why (STA-4097/STA-4300): both the rollback and the import writes need CDP identities — only
  // they carry partitionKey. cookies.set drops it silently, on the success path as well.
  const cookieClearStore = plan.writes.length > 0 ? target.openWriteStore() : null

  if (cookieClearStore) {
    const releaseMutationLock = await acquireCookieMutationLock(target.mutationLockOwner)
    try {
      if (!canProtectBrowserData()) {
        return { ok: false, reason: BROWSER_IMPORT_ENCRYPTION_UNAVAILABLE }
      }
      phase = await writeImportedCookiesAtomically(cookieClearStore, plan.writes)
      skipped += phase.writeRejected + phase.expired + phase.limited
    } catch (error) {
      return {
        ok: false,
        reason:
          error instanceof CookieImportRollbackError
            ? 'Could not finish or roll back this cookie import. Some changes may remain.'
            : 'Could not write cookies into this profile.'
      }
    } finally {
      try {
        cookieClearStore.dispose()
      } finally {
        releaseMutationLock()
      }
    }
  }

  if (phase.importedCount > 0) {
    try {
      await target.flushStore?.()
    } catch {
      diag('  cookie flush failed')
    }
  }

  diag(
    `importValidatedCookies result: imported=${phase.importedCount} skipped=${skipped} partition-unreadable=${partitionSkipped} domains=${phase.domains.size}`
  )

  const summary: BrowserCookieImportSummary = {
    totalCookies: totalInput,
    importedCookies: phase.importedCount,
    skippedCookies: skipped,
    ...(phase.writeRejected > 0 ? { writeRejectedCookies: phase.writeRejected } : {}),
    ...(googleCookiesSkipped > 0 ? { googleCookiesSkipped } : {}),
    ...summarizePartitionSkips(plan.skips),
    domains: [...phase.domains].sort()
  }

  return { ok: true, profileId: '', summary }
}

// ---------------------------------------------------------------------------
// Import from JSON file
// ---------------------------------------------------------------------------

// Why: use a main-owned native dialog so a compromised renderer can't turn import into arbitrary file reads.
export async function pickCookieFile(parentWindow: BrowserWindow | null): Promise<string | null> {
  const opts = {
    title: 'Import Cookies',
    filters: [
      { name: 'Cookie Files', extensions: ['json'] },
      { name: 'All Files', extensions: ['*'] }
    ],
    properties: ['openFile' as const]
  }
  const result = parentWindow
    ? await dialog.showOpenDialog(parentWindow, opts)
    : await dialog.showOpenDialog(opts)

  if (result.canceled || result.filePaths.length === 0) {
    return null
  }
  return result.filePaths[0]
}

export async function importCookiesFromFile(
  filePath: string,
  targetPartition: string
): Promise<BrowserCookieImportResult> {
  let rawContent: string
  try {
    rawContent = await readFile(filePath, 'utf-8')
  } catch {
    return { ok: false, reason: 'Could not read the selected file.' }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawContent)
  } catch {
    return { ok: false, reason: 'File is not valid JSON.' }
  }

  if (!Array.isArray(parsed)) {
    return { ok: false, reason: 'Expected a JSON array of cookie objects.' }
  }

  if (parsed.length === 0) {
    return { ok: false, reason: 'Cookie file is empty.' }
  }

  const validated: ValidatedCookie[] = []
  let skipped = 0
  for (const entry of parsed) {
    if (typeof entry !== 'object' || entry === null) {
      skipped++
      continue
    }
    const cookie = validateCookieEntry(entry as RawCookieEntry)
    if (cookie) {
      validated.push(cookie)
    } else {
      skipped++
    }
  }

  if (validated.length === 0) {
    return {
      ok: false,
      reason: `No valid cookies found. ${skipped} entries were skipped due to missing or invalid fields.`
    }
  }

  return importValidatedCookies(validated, parsed.length, cookieImportTarget(targetPartition))
}
