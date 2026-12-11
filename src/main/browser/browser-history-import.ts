import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { getSecretStore } from '../../shared/secret-store'
import type {
  BrowserDataImportBrowser,
  BrowserDataImportSource,
  BrowserHistoryImportResult
} from '../../shared/browser-data-import'
import type { BrowserHistoryFormat } from '../foreign-sqlite-readers/browser-history-result'
import { readForeignBrowserHistory } from '../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import { canProtectBrowserData } from './browser-data-encryption'
import { detectInstalledBrowsers, selectBrowserProfile } from './browser-cookie-detection'
import { discoverChromiumExtensionSources } from './browser-extension-import-sources'
import {
  CHROMIUM_BROWSERS,
  browserRootPath,
  discoverProfiles,
  discoverFirefoxProfiles,
  isSafeBrowserProfileDirectory
} from './browser-cookie-detection-types'

type HistorySource = {
  family: string
  label: string
  name: string
  directory: string
  format: BrowserHistoryFormat
  path: string
}

async function hasHistory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch (error) {
    // Keep a privacy-blocked source selectable so import can explain how to grant access.
    return (
      error instanceof Error &&
      'code' in error &&
      (error.code === 'EACCES' || error.code === 'EPERM')
    )
  }
}

async function historySources(family?: string): Promise<HistorySource[]> {
  const candidates: HistorySource[] = []
  for (const def of CHROMIUM_BROWSERS) {
    if (family !== undefined && family !== def.family) {
      continue
    }
    const root = browserRootPath(def)
    if (!root) {
      continue
    }
    for (const profile of discoverProfiles(root)) {
      candidates.push({
        ...profile,
        family: def.family,
        label: def.label,
        format: 'chromium',
        path: join(root, profile.directory, 'History')
      })
    }
  }
  if (family === undefined || family === 'firefox') {
    for (const { folder, name, directory } of await discoverFirefoxProfiles()) {
      candidates.push({
        family: 'firefox',
        label: 'Firefox',
        name,
        directory,
        format: 'firefox',
        path: join(folder, 'places.sqlite')
      })
    }
  }
  const home = process.env.HOME
  if (process.platform === 'darwin' && home && (family === undefined || family === 'safari')) {
    candidates.push({
      family: 'safari',
      label: 'Safari',
      name: 'Default',
      directory: 'Default',
      format: 'safari',
      path: join(home, 'Library', 'Safari', 'History.db')
    })
  }
  return candidates
}

export async function detectBrowserDataSources(
  includeExtensions = false
): Promise<BrowserDataImportBrowser[]> {
  const [cookieBrowsers, candidates] = await Promise.all([
    detectInstalledBrowsers(),
    historySources()
  ])
  const found = new Map<string, BrowserDataImportBrowser>()
  const add = (
    family: string,
    label: string,
    name: string,
    directory: string,
    category?: 'cookies' | 'history'
  ): BrowserDataImportBrowser['profiles'][number] => {
    let browser = found.get(family)
    if (!browser) {
      browser = { family, label, profiles: [] }
      found.set(family, browser)
    }
    const existing = browser.profiles.find((profile) => profile.directory === directory)
    const profile = existing ?? { name, directory, categories: { cookies: false, history: false } }
    if (!existing) {
      browser.profiles.push(profile)
    }
    if (category) {
      profile.categories[category] = true
    }
    return profile
  }
  const available = await Promise.all(candidates.map((source) => hasHistory(source.path)))
  for (let index = 0; index < candidates.length; index++) {
    const source = candidates[index]
    if (available[index]) {
      add(source.family, source.label, source.name, source.directory, 'history')
    }
  }
  for (const browser of cookieBrowsers) {
    const profiles = await Promise.all(
      browser.profiles.map(async (profile) =>
        profile.directory === browser.selectedProfile ||
        (await selectBrowserProfile(browser, profile.directory)) !== null
          ? profile
          : null
      )
    )
    for (const profile of profiles) {
      if (profile) {
        add(browser.family, browser.label, profile.name, profile.directory, 'cookies')
      }
    }
  }
  if (includeExtensions) {
    for await (const source of discoverChromiumExtensionSources()) {
      add(source.family, source.label, source.name, source.directory).extensions = source.extensions
    }
  }
  return [...found.values()]
}

export async function importBrowserHistory(
  source: BrowserDataImportSource
): Promise<BrowserHistoryImportResult> {
  if (!(await canProtectBrowserData())) {
    return { ok: false, reason: 'encryption' }
  }
  if (!isSafeBrowserProfileDirectory(source.browserProfile)) {
    return { ok: false, reason: 'missing' }
  }
  const profile = (await historySources(source.browserFamily)).find(
    (candidate) => candidate.directory === source.browserProfile
  )
  if (!profile) {
    return { ok: false, reason: 'missing' }
  }
  const read = await readForeignBrowserHistory(profile.path, profile.format)
  if (read.status !== 'ok') {
    return { ok: false, reason: read.status }
  }
  try {
    // Refuse admission if this keychain can report availability but cannot actually seal data.
    await getSecretStore().encryptString(JSON.stringify(read.entries))
  } catch {
    return { ok: false, reason: 'encryption' }
  }
  return { ok: true, entries: read.entries, skippedCount: read.skippedCount }
}
