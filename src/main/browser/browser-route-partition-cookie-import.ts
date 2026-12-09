import type {
  BrowserCookieImportResult,
  BrowserSessionProfileSource
} from '../../shared/browser-workspace-types'
import { errorMessage } from '../../shared/error-message'
import {
  detectInstalledBrowsers,
  importCookiesFromBrowser,
  importCookiesFromFile,
  selectBrowserProfile,
  type DetectedBrowser
} from './browser-cookie-import'

export type RouteCookieImportFailure = { ok: false; reason: string }

export type RouteCookieImportSource = {
  importInto: (partition: string) => Promise<BrowserCookieImportResult>
  badge: Omit<BrowserSessionProfileSource, 'importedAt'>
}

type RouteCookieImportSuccess = Extract<BrowserCookieImportResult, { ok: true }>

/**
 * Route partitions (SSH and This-device pages) are the page's own jar, not the profile's.
 * `bindPartition` names the jar the request was made for (null when the route is gone, throws
 * when it can't take cookies); `currentPartition` names it after the import, so a route that
 * moved meanwhile fails instead of reporting another jar's success.
 */
export async function importIntoRoutePartition(
  destination: {
    bindPartition: () => string | null
    currentPartition: () => string | null
    routeChanged: (settled: string | null) => RouteCookieImportFailure
  },
  resolveSource: () => Promise<RouteCookieImportSource | RouteCookieImportFailure>
): Promise<
  | {
      ok: true
      result: RouteCookieImportSuccess
      partition: string
      source: RouteCookieImportSource
    }
  | RouteCookieImportFailure
> {
  const source = await resolveSource()
  if ('reason' in source) {
    return source
  }
  let partition: string | null
  try {
    partition = destination.bindPartition()
  } catch (error) {
    return { ok: false, reason: errorMessage(error) }
  }
  if (partition === null) {
    return destination.routeChanged(null)
  }
  const result = await source.importInto(partition)
  let settled: string | null
  try {
    settled = destination.currentPartition()
  } catch {
    settled = null
  }
  if (settled !== partition) {
    return destination.routeChanged(settled)
  }
  if (!result.ok) {
    return result
  }
  return { ok: true, result, partition, source }
}

export async function browserCookieImportSource(request: {
  browserFamily: string
  browserProfile?: string
}): Promise<RouteCookieImportSource | RouteCookieImportFailure> {
  // Why: browserProfile reaches a filesystem path, so reject traversal before use.
  if (
    request.browserProfile &&
    (/[/\\]/.test(request.browserProfile) || request.browserProfile.includes('..'))
  ) {
    return { ok: false, reason: 'Invalid browser profile name.' }
  }
  const detected = (await detectInstalledBrowsers()).find(
    (entry) => entry.family === request.browserFamily
  )
  if (!detected) {
    return { ok: false, reason: 'Browser not found on this system.' }
  }
  let browser: DetectedBrowser = detected
  if (request.browserProfile && request.browserProfile !== detected.selectedProfile) {
    const reselected = await selectBrowserProfile(detected, request.browserProfile)
    if (!reselected) {
      return {
        ok: false,
        reason: `No cookies database found for profile "${request.browserProfile}".`
      }
    }
    browser = reselected
  }
  return {
    importInto: (partition) => importCookiesFromBrowser(browser, partition),
    badge: {
      browserFamily: browser.family,
      profileName:
        browser.profiles.find((entry) => entry.directory === browser.selectedProfile)?.name ??
        browser.selectedProfile
    }
  }
}

export async function cookieFileImportSource(
  pickFile: () => Promise<string | null>
): Promise<RouteCookieImportSource | RouteCookieImportFailure> {
  const filePath = await pickFile()
  if (!filePath) {
    return { ok: false, reason: 'canceled' }
  }
  return {
    importInto: (partition) => importCookiesFromFile(filePath, partition),
    badge: { browserFamily: 'manual' }
  }
}
