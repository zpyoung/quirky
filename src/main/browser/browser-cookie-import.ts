import type { BrowserWindow } from 'electron'
import type { BrowserCookieImportResult } from '../../shared/browser-workspace-types'
import {
  detectInstalledBrowsers as detectBrowsers,
  selectBrowserProfile as selectProfile
} from './browser-cookie-detection'
import type { BrowserProfile, DetectedBrowser } from './browser-cookie-detection-types'
import {
  pickCookieFile as pickFile,
  importCookiesFromFile as importFile,
  type CookieImportOptions
} from './browser-cookie-import-pipeline'
import { importChromiumCookies } from './browser-cookie-chromium-import'
import { importCookiesFromFirefox } from './browser-cookie-firefox-import'
import { importCookiesFromSafari } from './browser-cookie-safari-import'
import {
  BROWSER_IMPORT_ENCRYPTION_UNAVAILABLE,
  canProtectBrowserData
} from './browser-data-encryption'

export type { BrowserProfile, DetectedBrowser, CookieImportOptions }

export function detectInstalledBrowsers(): Promise<DetectedBrowser[]> {
  return detectBrowsers()
}

export function selectBrowserProfile(
  browser: DetectedBrowser,
  profileDirectory: string
): Promise<DetectedBrowser | null> {
  return selectProfile(browser, profileDirectory)
}

export async function pickCookieFile(parentWindow: BrowserWindow | null): Promise<string | null> {
  return pickFile(parentWindow)
}

export async function importCookiesFromFile(
  filePath: string,
  targetPartition: string
): Promise<BrowserCookieImportResult> {
  if (!(await canProtectBrowserData())) {
    return { ok: false, reason: BROWSER_IMPORT_ENCRYPTION_UNAVAILABLE }
  }
  return importFile(filePath, targetPartition)
}

export async function importCookiesFromBrowser(
  browser: DetectedBrowser,
  targetPartition: string,
  options: CookieImportOptions = {}
): Promise<BrowserCookieImportResult> {
  if (!(await canProtectBrowserData())) {
    return { ok: false, reason: BROWSER_IMPORT_ENCRYPTION_UNAVAILABLE }
  }
  if (browser.family === 'firefox') {
    return importCookiesFromFirefox(browser, targetPartition, options)
  }
  if (browser.family === 'safari') {
    return importCookiesFromSafari(browser, targetPartition)
  }
  return importChromiumCookies(browser, targetPartition, options)
}
