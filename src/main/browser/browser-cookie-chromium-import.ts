import { session } from 'electron'
import { existsSync } from 'node:fs'
import type { BrowserCookieImportResult } from '../../shared/browser-workspace-types'
import { diag, reasonWithDiagLog } from './browser-cookie-import-diagnostics'
import type { DetectedBrowser } from './browser-cookie-detection-types'
import type { CookieImportOptions } from './browser-cookie-import-pipeline'
import { withCookieMutationLock } from './browser-cookie-import-clear'
import { prepareChromiumCookieImport } from './browser-cookie-chromium-prepare'
import { scanChromiumCookieRows } from './browser-cookie-chromium-scan'
import { finalizeChromiumCookieImport } from './browser-cookie-chromium-finalize'
import {
  BROWSER_IMPORT_ENCRYPTION_UNAVAILABLE,
  canProtectBrowserData
} from './browser-data-encryption'

export async function importChromiumCookies(
  browser: DetectedBrowser,
  targetPartition: string,
  options: CookieImportOptions = {}
): Promise<BrowserCookieImportResult> {
  diag(`importCookiesFromBrowser: browser=${browser.family} partition="${targetPartition}"`)
  if (!existsSync(browser.cookiesPath)) {
    diag('  cookies DB not found')
    return { ok: false, reason: `${browser.label} cookies database not found.` }
  }

  const targetSession = session.fromPartition(targetPartition)
  // Admit preparation with its writes so queued imports retain no decoded source or snapshot.
  const result = await withCookieMutationLock(
    targetSession,
    async (): Promise<BrowserCookieImportResult> => {
      if (!(await canProtectBrowserData())) {
        return { ok: false, reason: BROWSER_IMPORT_ENCRYPTION_UNAVAILABLE }
      }
      try {
        const preparation = await prepareChromiumCookieImport(browser, options, targetSession)
        if ('result' in preparation) {
          return preparation.result
        }
        const { context } = preparation
        const scanResult = scanChromiumCookieRows(context)
        if (scanResult) {
          return scanResult
        }
        return await finalizeChromiumCookieImport(context, targetPartition)
      } catch {
        diag('  Chromium cookie database could not be read or imported')
        return {
          ok: false,
          reason: reasonWithDiagLog(
            `Could not import cookies from ${browser.label}. Try closing ${browser.label} first.`
          )
        }
      }
    }
  )
  if (result.ok && result.summary.importedCookies > 0) {
    try {
      await targetSession.cookies.flushStore()
    } catch {
      diag('  cookie flush failed')
    }
  }
  return result
}
