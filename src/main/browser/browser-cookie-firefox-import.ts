import { DatabaseSync } from 'node:sqlite'
import type { BrowserCookieImportResult } from '../../shared/browser-workspace-types'
import { readFirefoxRowPartition } from './browser-cookie-source-partition'
import {
  importValidatedCookies,
  cookieImportTarget,
  type CookieImportOptions
} from './browser-cookie-import-pipeline'
import { databaseSameSite, deriveUrl, type ValidatedCookie } from './browser-cookie-validation'
import type { DetectedBrowser } from './browser-cookie-detection-types'
import { diag } from './browser-cookie-import-diagnostics'

// ---------------------------------------------------------------------------
// Firefox import
// ---------------------------------------------------------------------------

type FirefoxRow = Record<string, unknown> & {
  name: string
  value: string
  host: string
  path: string
  expiry: number
  isSecure: number
  isHttpOnly: number
  sameSite: number
  isPartitionedAttributeSet?: number
}

export async function importCookiesFromFirefox(
  browser: DetectedBrowser,
  targetPartition: string,
  options: CookieImportOptions
): Promise<BrowserCookieImportResult> {
  diag(`importCookiesFromFirefox: partition="${targetPartition}"`)

  try {
    const db = new DatabaseSync(browser.cookiesPath, { readOnly: true, timeout: 500 })
    let firefoxColumns: Set<string>
    let rows: FirefoxRow[]
    try {
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; BEGIN')
      firefoxColumns = new Set(
        db
          .prepare('PRAGMA table_info(moz_cookies)')
          .all()
          .flatMap((column) => (typeof column.name === 'string' ? [column.name] : []))
      )
      const partitionColumn = firefoxColumns.has('isPartitionedAttributeSet')
        ? ', isPartitionedAttributeSet'
        : ''
      // SAFETY: the SELECT names the FirefoxRow columns; at use, absent/invalid scopes are skipped.
      rows = db
        .prepare(
          `SELECT name, value, host, path, expiry, isSecure, isHttpOnly, sameSite${partitionColumn} FROM moz_cookies`
        )
        .all() as FirefoxRow[]
    } finally {
      db.close()
    }

    diag(`  Firefox source has ${rows.length} cookies`)
    if (rows.length === 0) {
      return { ok: false, reason: 'No cookies found in Firefox.' }
    }

    const now = Math.floor(Date.now() / 1000)
    const validated: ValidatedCookie[] = []
    for (const row of rows) {
      if (!row.name || !row.host) {
        continue
      }
      if (row.expiry > 0 && row.expiry < now) {
        continue
      }

      const domain = row.host
      const secure = row.isSecure === 1
      const url = deriveUrl(domain, secure)
      if (!url) {
        continue
      }

      validated.push({
        url,
        name: row.name,
        value: row.value ?? '',
        domain,
        path: row.path || '/',
        secure,
        httpOnly: row.isHttpOnly === 1,
        sameSite: databaseSameSite(row.sameSite),
        expirationDate: row.expiry > 0 ? row.expiry : undefined,
        partition: readFirefoxRowPartition(row, firefoxColumns)
      })
    }

    if (validated.length === 0) {
      return { ok: false, reason: 'No valid cookies found in Firefox.' }
    }

    return await importValidatedCookies(
      validated,
      rows.length,
      cookieImportTarget(targetPartition),
      options
    )
  } catch {
    diag('  Firefox import failed')
    return {
      ok: false,
      reason: 'Could not import cookies from Firefox. Try closing Firefox first.'
    }
  }
}
