import { app } from 'electron'
import { constants, copyFileSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { durableWriteTempPath, writeFileDurableSync } from '../durable-file-write'

/** A JSON file of browser profile id → site → entry, kept in the Quirky profile directory. */
export type BrowserProfileSiteStore<Entry> = {
  configure: (profileDirectory: string) => void
  get: (profileId: string, site: string) => Entry | undefined
  /** Null forgets the site. */
  set: (profileId: string, site: string, entry: Entry | null) => void
  list: (profileId: string) => [site: string, entry: Entry][]
  forget: (profileId: string) => void
}

function hasFileErrorCode(error: unknown, code: string): error is Error & { code: string } {
  return error instanceof Error && 'code' in error && error.code === code
}

type StoredSites<Entry> = Record<string, Record<string, Entry>>

export function createBrowserProfileSiteStore<Entry>({
  fileName,
  description,
  parseEntry
}: {
  fileName: string
  /** Names the file in the save-failure log. */
  description: string
  /** Null drops an unreadable or empty entry. */
  parseEntry: (value: unknown) => Entry | null
}): BrowserProfileSiteStore<Entry> {
  let filePathOverride: string | null = null
  let cached: { path: string; sites: StoredSites<Entry> } | null = null
  let lastReadFailure: { path: string; malformed: boolean } | null = null

  // Why lazy: app.getPath('userData') throws before ready.
  const storePath = (): string => filePathOverride ?? join(app.getPath('userData'), fileName)

  const parse = (raw: string): StoredSites<Entry> => {
    const parsed: unknown = JSON.parse(raw)
    const stored: StoredSites<Entry> = {}
    if (!parsed || typeof parsed !== 'object' || !('profiles' in parsed)) {
      throw new Error('Invalid profile site store')
    }
    const { profiles } = parsed
    if (!profiles || typeof profiles !== 'object' || Array.isArray(profiles)) {
      throw new Error('Invalid profile site store')
    }
    for (const [profileId, sites] of Object.entries(profiles)) {
      if (!sites || typeof sites !== 'object') {
        continue
      }
      const parsedSites: Record<string, Entry> = {}
      for (const [site, value] of Object.entries(sites)) {
        const entry = parseEntry(value)
        if (entry !== null) {
          parsedSites[site] = entry
        }
      }
      stored[profileId] = parsedSites
    }
    return stored
  }

  const readFailed = (path: string, error: unknown, malformed: boolean): null => {
    // Leave the primary untouched; a later read can succeed after the file is repaired.
    if (lastReadFailure?.path !== path || lastReadFailure.malformed !== malformed) {
      lastReadFailure = { path, malformed }
      console.error(`[browser] Could not read ${description}:`, error)
      if (malformed) {
        try {
          copyFileSync(path, `${path}.bak`, constants.COPYFILE_EXCL)
        } catch (backupError) {
          if (!hasFileErrorCode(backupError, 'EEXIST')) {
            console.error(`[browser] Could not back up ${description}:`, backupError)
          }
        }
      }
    }
    return null
  }

  const load = (): StoredSites<Entry> | null => {
    let path: string
    try {
      path = storePath()
    } catch {
      return null
    }
    if (cached?.path === path) {
      return cached.sites
    }
    let raw: string
    try {
      raw = readFileSync(path, 'utf-8')
    } catch (error) {
      if (!hasFileErrorCode(error, 'ENOENT')) {
        return readFailed(path, error, false)
      }
      const sites = {}
      cached = { path, sites }
      lastReadFailure = null
      return sites
    }
    try {
      const sites = parse(raw)
      cached = { path, sites }
      lastReadFailure = null
      return sites
    } catch (error) {
      return readFailed(path, error, true)
    }
  }

  const persist = (sites: StoredSites<Entry>): void => {
    try {
      const path = storePath()
      cached = { path, sites }
      mkdirSync(dirname(path), { recursive: true })
      writeFileDurableSync(
        durableWriteTempPath(path),
        path,
        `${JSON.stringify({ version: 1, profiles: sites }, null, 2)}\n`
      )
    } catch (error) {
      // Why: the change still holds for this run; failing the user's action would punish them.
      console.error(`[browser] Could not save ${description}:`, error)
    }
  }

  return {
    configure: (profileDirectory) => {
      filePathOverride = join(profileDirectory, fileName)
    },
    get: (profileId, site) => load()?.[profileId]?.[site],
    set: (profileId, site, entry) => {
      const stored = load()
      if (!stored) {
        return
      }
      const sites = { ...stored[profileId] }
      if (entry === null) {
        delete sites[site]
      } else {
        sites[site] = entry
      }
      persist({ ...stored, [profileId]: sites })
    },
    list: (profileId) =>
      Object.entries(load()?.[profileId] ?? {}).sort(([a], [b]) => a.localeCompare(b)),
    forget: (profileId) => {
      const stored = load()
      if (!stored || !(profileId in stored)) {
        return
      }
      const { [profileId]: _forgotten, ...rest } = stored
      persist(rest)
    }
  }
}
