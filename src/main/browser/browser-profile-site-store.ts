import { app } from 'electron'
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import {
  durableWriteTempPath,
  publishFileDurableSync,
  writeFileDurableSync
} from '../durable-file-write'

/** A JSON file of browser profile id → site → entry, kept in the Quirky profile directory. */
type BrowserProfileSiteStore<Entry> = {
  configure: (profileDirectory: string) => void
  get: (profileId: string, site: string) => Entry | undefined
  /** Only the supplied fields change; undefined forgets a field. */
  update: (profileId: string, site: string, patch: Partial<Entry>) => void
  list: (profileId: string) => [site: string, entry: Entry][]
  forget: (profileId: string) => void
}

function hasFileErrorCode(error: unknown, code: string): error is Error & { code: string } {
  return error instanceof Error && 'code' in error && error.code === code
}

type SiteFields = Record<string, unknown>
type StoredSites = Record<string, Record<string, SiteFields>>
type SiteStoreFile = { version: 1; profiles: StoredSites }
type LoadedStore = { path: string; file: SiteStoreFile; absent: boolean }

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

function isSiteStoreFile(value: unknown): value is SiteStoreFile {
  if (!value || typeof value !== 'object' || !('version' in value) || value.version !== 1) {
    return false
  }
  const profiles = 'profiles' in value ? value.profiles : null
  if (!profiles || typeof profiles !== 'object' || Array.isArray(profiles)) {
    return false
  }
  return Object.values(profiles).every(
    (sites) =>
      sites &&
      typeof sites === 'object' &&
      !Array.isArray(sites) &&
      Object.values(sites).every(
        (fields) => fields && typeof fields === 'object' && !Array.isArray(fields)
      )
  )
}

function ownValue<T>(record: Record<string, T> | undefined, key: string): T | undefined {
  return record && Object.hasOwn(record, key) ? record[key] : undefined
}

function readStoreBytes(path: string): Buffer {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (!fstatSync(fd).isFile()) {
      throw new Error('Not a regular site store file')
    }
    return readFileSync(fd)
  } finally {
    closeSync(fd)
  }
}

function writeNewStoreFile(path: string, bytes: string | Buffer): boolean {
  const temp = durableWriteTempPath(path)
  const fd = openSync(temp, 'wx', 0o600)
  let published = false
  try {
    try {
      writeFileSync(fd, bytes)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    published = publishFileDurableSync(temp, path)
    return published
  } finally {
    if (!published) {
      rmSync(temp, { force: true })
    }
  }
}

export function createBrowserProfileSiteStore<Entry extends object>({
  fileName,
  description,
  parseEntry
}: {
  fileName: string
  /** Fixed label for storage errors; never include stored data in logs. */
  description: string
  /** Project supported fields for reads without changing what is kept on disk. */
  parseEntry: (value: unknown) => Entry | null
}): BrowserProfileSiteStore<Entry> {
  let filePathOverride: string | null = null
  let cached: LoadedStore | null = null
  let lastReadFailure: { path: string; kind: 'read' | 'parse'; backedUp?: boolean } | null = null

  // Why lazy: app.getPath('userData') throws before ready.
  const storePath = (): string => filePathOverride ?? join(app.getPath('userData'), fileName)

  const readFailed = (path: string, kind: 'read' | 'parse', bytes?: Buffer): null => {
    cached = null
    const repeated = lastReadFailure?.path === path && lastReadFailure.kind === kind
    if (!repeated) {
      lastReadFailure = { path, kind }
      console.error(`[browser] Could not ${kind} ${description}`)
    }
    if (bytes && lastReadFailure && !lastReadFailure.backedUp) {
      try {
        writeNewStoreFile(`${path}.bak`, bytes)
        lastReadFailure.backedUp = true
      } catch {
        if (!repeated) {
          console.error(`[browser] Could not back up ${description}`)
        }
      }
    }
    return null
  }

  const load = (fresh = false): LoadedStore | null => {
    let path: string
    try {
      path = storePath()
    } catch {
      return null
    }
    if (!fresh && cached?.path === path) {
      return cached
    }
    let bytes: Buffer
    try {
      bytes = readStoreBytes(path)
    } catch (error) {
      if (!hasFileErrorCode(error, 'ENOENT')) {
        return readFailed(path, 'read')
      }
      cached = null
      lastReadFailure = null
      return { path, file: { version: 1, profiles: {} }, absent: true }
    }
    try {
      const file: unknown = JSON.parse(utf8.decode(bytes))
      if (!isSiteStoreFile(file)) {
        return readFailed(path, 'parse', bytes)
      }
      lastReadFailure = null
      cached = { path, file, absent: false }
      return cached
    } catch {
      return readFailed(path, 'parse', bytes)
    }
  }

  const persist = ({ path, file, absent }: LoadedStore): void => {
    try {
      const payload = `${JSON.stringify(file, null, 2)}\n`
      if (absent) {
        mkdirSync(dirname(path), { recursive: true })
        if (!writeNewStoreFile(path, payload)) {
          cached = null
          console.error(`[browser] Could not save ${description}`)
          return
        }
      } else {
        writeFileDurableSync(durableWriteTempPath(path), path, payload, 0o600)
      }
      cached = { path, file, absent: false }
    } catch {
      cached = null
      console.error(`[browser] Could not save ${description}`)
    }
  }

  return {
    configure: (profileDirectory) => {
      filePathOverride = join(profileDirectory, fileName)
    },
    get: (profileId, site) => {
      const value = ownValue(ownValue(load()?.file.profiles, profileId), site)
      return value && (parseEntry(value) ?? undefined)
    },
    update: (profileId, site, patch) => {
      // Derive the patch from disk, not a cached read that might predate a failure or a repair.
      const loaded = load(true)
      if (!loaded) {
        return
      }
      const { profiles } = loaded.file
      const sites = ownValue(profiles, profileId)
      const current = ownValue(sites, site)
      const changes = Object.entries(patch)
      if (changes.every(([key, value]) => ownValue(current, key) === value)) {
        return
      }
      const fields = { ...current, ...patch }
      for (const [key, value] of changes) {
        if (value === undefined) {
          delete fields[key]
        }
      }
      const updated = { ...sites, [site]: fields }
      if (Object.keys(fields).length === 0) {
        delete updated[site]
      }
      persist({
        ...loaded,
        file: { ...loaded.file, profiles: { ...profiles, [profileId]: updated } }
      })
    },
    list: (profileId) =>
      Object.entries(ownValue(load()?.file.profiles, profileId) ?? {})
        .flatMap(([site, value]): [string, Entry][] => {
          const entry = parseEntry(value)
          return entry === null ? [] : [[site, entry]]
        })
        .sort(([a], [b]) => a.localeCompare(b)),
    forget: (profileId) => {
      const loaded = load(true)
      if (!loaded || !Object.hasOwn(loaded.file.profiles, profileId)) {
        return
      }
      const { [profileId]: _forgotten, ...profiles } = loaded.file.profiles
      persist({ ...loaded, file: { ...loaded.file, profiles } })
    }
  }
}
