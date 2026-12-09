import { existsSync, readFileSync } from 'node:fs'
import { readFile, readdir, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  discoverFirefoxProfilesWithFs,
  type DiscoveredFirefoxProfile
} from './firefox-profile-discovery'
import { firefoxInstallLocations } from './firefox-profiles-ini'
import type { BrowserSessionProfileSource } from '../../shared/browser-workspace-types'

export type BrowserProfile = {
  name: string
  directory: string
}

export type DetectedBrowser = {
  family: BrowserSessionProfileSource['browserFamily']
  label: string
  cookiesPath: string
  keychainService?: string
  keychainAccount?: string
  profiles: BrowserProfile[]
  selectedProfile: string
  // Firefox only: maps each discovered profile id to its folder (main-process only).
  profileFolders?: ReadonlyMap<string, string>
}

export type ChromiumBrowserDef = {
  family: BrowserSessionProfileSource['browserFamily']
  label: string
  keychainService: string
  keychainAccount: string
  // Per-platform data-dir roots, resolved at detection time via browserRootPath().
  macRoot?: string
  winRoot?: string
  linuxRoot?: string
}

export const CHROMIUM_BROWSERS: ChromiumBrowserDef[] = [
  {
    family: 'chrome',
    label: 'Google Chrome',
    keychainService: 'Chrome Safe Storage',
    keychainAccount: 'Chrome',
    macRoot: 'Google/Chrome',
    winRoot: 'Google/Chrome/User Data',
    linuxRoot: 'google-chrome'
  },
  {
    family: 'edge',
    label: 'Microsoft Edge',
    keychainService: 'Microsoft Edge Safe Storage',
    keychainAccount: 'Microsoft Edge',
    macRoot: 'Microsoft Edge',
    winRoot: 'Microsoft/Edge/User Data',
    linuxRoot: 'microsoft-edge'
  },
  {
    family: 'arc',
    label: 'Arc',
    keychainService: 'Arc Safe Storage',
    keychainAccount: 'Arc',
    macRoot: 'Arc/User Data'
  },
  {
    family: 'chromium',
    label: 'Brave',
    keychainService: 'Brave Safe Storage',
    keychainAccount: 'Brave',
    macRoot: 'BraveSoftware/Brave-Browser',
    winRoot: 'BraveSoftware/Brave-Browser/User Data',
    linuxRoot: 'BraveSoftware/Brave-Browser'
  },
  {
    family: 'comet',
    label: 'Comet',
    keychainService: 'Comet Safe Storage',
    keychainAccount: 'Comet',
    macRoot: 'Comet',
    winRoot: 'Perplexity/Comet/User Data'
    // linuxRoot intentionally omitted — Comet does not ship a Linux build as of 2026-05-15
  },
  {
    family: 'helium',
    // Why: Helium breaks the '<Browser> Safe Storage' convention — its Keychain service is literally 'Helium Storage Key'.
    label: 'Helium',
    keychainService: 'Helium Storage Key',
    keychainAccount: 'Helium',
    macRoot: 'net.imput.helium'
    // winRoot/linuxRoot intentionally omitted — only the macOS install is verified
  },
  {
    family: 'vivaldi',
    label: 'Vivaldi',
    keychainService: 'Vivaldi Safe Storage',
    keychainAccount: 'Vivaldi',
    macRoot: 'Vivaldi'
  }
]

export function browserRootPath(def: ChromiumBrowserDef): string | null {
  if (process.platform === 'darwin') {
    if (!def.macRoot) {
      return null
    }
    const home = process.env.HOME ?? ''
    return join(home, 'Library', 'Application Support', def.macRoot)
  }
  if (process.platform === 'win32') {
    if (!def.winRoot) {
      return null
    }
    const localAppData = process.env.LOCALAPPDATA ?? ''
    if (!localAppData) {
      return null
    }
    return join(localAppData, def.winRoot)
  }
  // Linux
  if (!def.linuxRoot) {
    return null
  }
  const configHome = process.env.XDG_CONFIG_HOME ?? join(process.env.HOME ?? '', '.config')
  return join(configHome, def.linuxRoot)
}

export function isSafeBrowserProfileDirectory(directory: string): boolean {
  return (
    directory.length > 0 &&
    directory !== '.' &&
    !directory.includes('\0') &&
    !directory.includes('/') &&
    !directory.includes('\\') &&
    !directory.includes('..')
  )
}

// Why: Chrome's Local State profile.info_cache maps profile dirs to display names for the picker.
export function discoverProfiles(browserRoot: string): BrowserProfile[] {
  try {
    const localStatePath = join(browserRoot, 'Local State')
    if (existsSync(localStatePath)) {
      const profiles = parseChromiumProfiles(JSON.parse(readFileSync(localStatePath, 'utf8')))
      if (profiles.length > 0) {
        return profiles
      }
    }
  } catch {
    // Older or partially written Local State files may not list profiles.
  }
  return [{ name: 'Default', directory: 'Default' }]
}

export function parseChromiumProfiles(localState: unknown): BrowserProfile[] {
  const profile =
    localState && typeof localState === 'object' && 'profile' in localState
      ? localState.profile
      : null
  const infoCache =
    profile && typeof profile === 'object' && 'info_cache' in profile ? profile.info_cache : null
  const profiles: BrowserProfile[] = []
  if (infoCache && typeof infoCache === 'object' && !Array.isArray(infoCache)) {
    for (const [dir, info] of Object.entries(infoCache)) {
      if (!isSafeBrowserProfileDirectory(dir)) {
        continue
      }
      const name = info && typeof info === 'object' && 'name' in info ? info.name : undefined
      profiles.push({
        name: typeof name === 'string' && name.trim() ? name.trim() : dir,
        directory: dir
      })
    }
  }
  return profiles
}

// ---------------------------------------------------------------------------
// Firefox detection
// ---------------------------------------------------------------------------

export type FirefoxProfileFolder = DiscoveredFirefoxProfile

export function firefoxProfilesRoot(): string | null {
  return firefoxInstallLocations()[0]?.profilesRoot ?? null
}

export async function discoverFirefoxProfiles(): Promise<FirefoxProfileFolder[]> {
  return discoverFirefoxProfilesWithFs({
    readDirEntries: (dir) => readdir(dir, { withFileTypes: true }),
    readUtf8: (filePath) => readFile(filePath, 'utf8'),
    statPath: async (targetPath) => {
      try {
        return await stat(targetPath, { bigint: true })
      } catch {
        return null
      }
    },
    realpath: async (targetPath) => {
      try {
        return await realpath(targetPath)
      } catch {
        return null
      }
    },
    isSafeDirName: isSafeBrowserProfileDirectory
  })
}

const COOKIE_PROBE_BATCH_SIZE = 8

async function hasCookieFile(cookiesPath: string): Promise<boolean> {
  try {
    return (await stat(cookiesPath)).isFile()
  } catch {
    return false
  }
}

export async function detectFirefox(): Promise<DetectedBrowser | null> {
  const folders = await discoverFirefoxProfiles()
  if (folders.length === 0) {
    return null
  }
  const makeDetected = (profile: FirefoxProfileFolder, cookiesPath: string): DetectedBrowser => ({
    family: 'firefox',
    label: 'Firefox',
    cookiesPath,
    profiles: folders.map(({ name, directory }) => ({ name, directory })),
    selectedProfile: profile.directory,
    profileFolders: new Map(folders.map(({ directory, folder }) => [directory, folder]))
  })

  // Probe the highest-priority profile alone first so the common single-hit case runs one stat.
  const firstCookiesPath = join(folders[0].folder, 'cookies.sqlite')
  if (await hasCookieFile(firstCookiesPath)) {
    return makeDetected(folders[0], firstCookiesPath)
  }

  // Probe remaining profiles in order-preserving concurrent batches so missing external cookie stores don't accumulate serial latency.
  for (let offset = 1; offset < folders.length; offset += COOKIE_PROBE_BATCH_SIZE) {
    const batch = folders.slice(offset, offset + COOKIE_PROBE_BATCH_SIZE)
    const checks = await Promise.all(
      batch.map(async (profile) => {
        const cookiesPath = join(profile.folder, 'cookies.sqlite')
        return (await hasCookieFile(cookiesPath)) ? { profile, cookiesPath } : null
      })
    )
    const hit = checks.find((entry) => entry !== null)
    if (hit) {
      return makeDetected(hit.profile, hit.cookiesPath)
    }
  }
  return null
}
