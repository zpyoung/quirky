import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { z } from 'zod'
import type { BrowserDataImportSource } from '../../shared/browser-data-import'
import {
  CHROME_EXTENSION_ID_PATTERN,
  type BrowserExtensionImportCandidate
} from '../../shared/browser-extensions'
import { readNodeFileHandleWithinLimit } from '../../shared/node-bounded-file-reader'
import {
  CHROMIUM_BROWSERS,
  browserRootPath,
  isSafeBrowserProfileDirectory,
  parseChromiumProfiles,
  type ChromiumBrowserDef
} from './browser-cookie-detection-types'

const MAX_PREFERENCES_BYTES = 32 * 1024 * 1024
const WEB_STORE_UPDATE_URL = 'https://clients2.google.com/service/update2/crx'
// Chromium ManifestLocation: unpacked, component, command-line, external component.
const EXCLUDED_LOCATIONS = new Set([4, 5, 8, 10])

const preferencesSchema = z.object({
  extensions: z.object({ settings: z.record(z.string(), z.unknown()) })
})
const entrySchema = z.object({
  state: z.number().optional(),
  disable_reasons: z.union([z.array(z.number()), z.number()]).optional(),
  location: z.number(),
  was_installed_by_default: z.boolean().optional(),
  was_installed_by_oem: z.boolean().optional(),
  from_webstore: z.boolean().optional(),
  manifest: z.object({
    name: z.string().optional(),
    manifest_version: z.literal(3),
    update_url: z.string().optional(),
    theme: z.unknown().optional(),
    app: z.unknown().optional()
  })
})

async function readSettings(path: string, signal?: AbortSignal): Promise<unknown> {
  try {
    const handle = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    )
    try {
      if ((await realpath(path)) !== path) {
        return undefined
      }
      const { buffer } = await readNodeFileHandleWithinLimit(handle, MAX_PREFERENCES_BYTES, {
        regularFileOnly: true,
        signal
      })
      return JSON.parse(buffer.toString('utf8'))
    } finally {
      await handle.close()
    }
  } catch {
    signal?.throwIfAborted()
    return undefined
  }
}

async function chromiumRoot(definition: ChromiumBrowserDef): Promise<string | null> {
  const root = browserRootPath(definition)
  return root && isAbsolute(root) && (await realpath(root).catch(() => null)) === root ? root : null
}

function isWebStoreExtension(entry: z.infer<typeof entrySchema>): boolean {
  const { manifest, disable_reasons, from_webstore } = entry
  const updateUrl = manifest.update_url
  return (
    entry.state !== 0 &&
    !(Array.isArray(disable_reasons) ? disable_reasons.length : disable_reasons) &&
    !EXCLUDED_LOCATIONS.has(entry.location) &&
    entry.was_installed_by_default !== true &&
    entry.was_installed_by_oem !== true &&
    !('theme' in manifest) &&
    !('app' in manifest) &&
    from_webstore !== false &&
    (updateUrl === WEB_STORE_UPDATE_URL || (updateUrl === undefined && from_webstore === true))
  )
}

async function readCandidates(
  root: string,
  directory: string,
  signal?: AbortSignal
): Promise<BrowserExtensionImportCandidate[]> {
  const profile = join(root, directory)
  if ((await realpath(profile).catch(() => null)) !== profile) {
    return []
  }
  const entries = new Map<string, unknown>()
  for (const file of ['Preferences', 'Secure Preferences']) {
    const preferences = preferencesSchema.safeParse(await readSettings(join(profile, file), signal))
    if (preferences.success) {
      for (const [id, entry] of Object.entries(preferences.data.extensions.settings)) {
        if (CHROME_EXTENSION_ID_PATTERN.test(id)) {
          entries.set(id, entry)
        }
      }
    }
  }
  const candidates: BrowserExtensionImportCandidate[] = []
  for (const [id, value] of entries) {
    const parsed = entrySchema.safeParse(value)
    if (!parsed.success || !isWebStoreExtension(parsed.data)) {
      continue
    }
    const name = parsed.data.manifest.name?.trim().slice(0, 128)
    candidates.push({ id, name: name && !/^__MSG_/i.test(name) ? name : id })
  }
  return candidates.sort((left, right) => left.name.localeCompare(right.name))
}

export async function* discoverChromiumExtensionSources() {
  // Keep large preference files from multiple profiles out of memory at the same time.
  for (const definition of CHROMIUM_BROWSERS) {
    const root = await chromiumRoot(definition)
    if (!root) {
      continue
    }
    for (const profile of parseChromiumProfiles(await readSettings(join(root, 'Local State')))) {
      const extensions = await readCandidates(root, profile.directory)
      if (extensions.length) {
        yield { ...profile, family: definition.family, label: definition.label, extensions }
      }
    }
  }
}

export async function selectedChromiumExtensionCandidates(
  { browserFamily, browserProfile }: BrowserDataImportSource,
  signal: AbortSignal
): Promise<BrowserExtensionImportCandidate[]> {
  const definition = CHROMIUM_BROWSERS.find(({ family }) => family === browserFamily)
  if (!definition || !isSafeBrowserProfileDirectory(browserProfile)) {
    return []
  }
  const root = await chromiumRoot(definition)
  if (!root) {
    return []
  }
  const profiles = parseChromiumProfiles(await readSettings(join(root, 'Local State'), signal))
  return profiles.some(({ directory }) => directory === browserProfile)
    ? readCandidates(root, browserProfile, signal)
    : []
}
