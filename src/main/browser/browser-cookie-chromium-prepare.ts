import { DatabaseSync } from 'node:sqlite'
import type { BrowserCookieImportResult } from '../../shared/browser-workspace-types'
import {
  isGoogleSourceBoundCookie,
  isNonTransplantableCookieDomain
} from './browser-cookie-import-policy'
import { planImportWrites } from './browser-cookie-import-write'
import { readChromiumRowPartition } from './browser-cookie-source-partition'
import { diag } from './browser-cookie-import-diagnostics'
import type { DetectedBrowser } from './browser-cookie-detection-types'
import type { CookieImportOptions } from './browser-cookie-import-pipeline'
import type { ChromiumImportContext } from './browser-cookie-chromium-types'
import type { Session } from 'electron'
import { getEncryptionKey } from './browser-cookie-key'

export type ChromiumImportPreparation =
  | { context: ChromiumImportContext }
  | { result: BrowserCookieImportResult }

export async function prepareChromiumCookieImport(
  browser: DetectedBrowser,
  options: CookieImportOptions,
  targetSession: Session
): Promise<ChromiumImportPreparation> {
  // Read the source transaction directly so a crash cannot leave a copied cookie database on disk.
  const sourceDb = new DatabaseSync(browser.cookiesPath, {
    readOnly: true,
    readBigInts: true,
    timeout: 500
  })

  let sourceColumns: Set<string>
  let sourceRows: ChromiumImportContext['sourceRows']
  try {
    sourceDb.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; BEGIN')
    sourceColumns = new Set(
      sourceDb
        .prepare('PRAGMA table_info(cookies)')
        .all()
        .flatMap((column) => (typeof column.name === 'string' ? [column.name] : []))
    )
    sourceRows = sourceDb.prepare('SELECT * FROM cookies ORDER BY rowid').all()
  } finally {
    sourceDb.close()
  }
  diag(`  source has ${sourceRows.length} cookies`)
  if (sourceRows.length === 0) {
    return { result: { ok: false, reason: `No cookies found in ${browser.label}.` } }
  }

  // Why (STA-4300): partition fidelity is a property of the source row, even when its value
  // cannot be decrypted. Plan first so decryption failure cannot discard a family's skip.
  const partitionCandidates = sourceRows.flatMap((sourceRow) => {
    const domain = sourceRow.host_key as string
    const name = sourceRow.name as string
    return isGoogleSourceBoundCookie(name, domain) || isNonTransplantableCookieDomain(domain)
      ? []
      : [{ sourceRow, domain, partition: readChromiumRowPartition(sourceRow, sourceColumns) }]
  })
  const nativePlan = planImportWrites(partitionCandidates)
  const plannedSourceRows = new Set(nativePlan.writes.map((candidate) => candidate.sourceRow))
  const partitionBySourceRow = new Map(
    partitionCandidates.map((candidate) => [candidate.sourceRow, candidate.partition])
  )
  const needsSourceKey = sourceRows.some((sourceRow) => {
    const encrypted = sourceRow.encrypted_value
    if (!(encrypted instanceof Uint8Array) || encrypted.length === 0) {
      return false
    }
    return (
      !isGoogleSourceBoundCookie(sourceRow.name as string, sourceRow.host_key as string) &&
      !isNonTransplantableCookieDomain(sourceRow.host_key as string)
    )
  })
  const sourceKey = needsSourceKey
    ? getEncryptionKey(browser.keychainService!, browser.keychainAccount!, browser)
    : null
  if (needsSourceKey && !sourceKey) {
    return {
      result: {
        ok: false,
        reason: `Could not access ${browser.label} encryption key. The OS may have denied access.`
      }
    }
  }

  const context: ChromiumImportContext = {
    browser,
    options,
    targetSession,
    sourceRows,
    nativePlan,
    plannedSourceRows,
    partitionBySourceRow,
    sourceKey,
    skipped: 0,
    decryptFailed: 0,
    appBoundFailed: 0,
    keyringUnavailableFailed: 0,
    integritySkipped: 0,
    nonTransplantableSkipped: 0,
    partitionSkipped: nativePlan.skips.length,
    googleCookiesSkipped: 0,
    memoryLoaded: 0,
    memoryFailed: 0,
    domainSet: new Set<string>(),
    decryptedCookies: [],
    sourceDomainValidity: new Map<string, boolean>()
  }

  return { context }
}
