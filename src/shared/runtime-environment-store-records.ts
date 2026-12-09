import { constants, copyFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { readNodeFileSyncWithinLimit } from './node-bounded-file-reader'
import {
  PersistedRuntimeEnvironmentSchema,
  type PersistedRuntimeEnvironment
} from './runtime-environments'
import { hardenExistingSecureFile } from './secure-file'

const ENVIRONMENTS_FILE = 'quirky-environments.json'
export const MAX_RUNTIME_ENVIRONMENT_STORE_FILE_BYTES = 1024 * 1024

export type RuntimeEnvironmentStoreErrorCode = 'invalid_argument' | 'runtime_error'

export class RuntimeEnvironmentStoreError extends Error {
  readonly code: RuntimeEnvironmentStoreErrorCode

  constructor(code: RuntimeEnvironmentStoreErrorCode, message: string) {
    super(message)
    this.name = 'RuntimeEnvironmentStoreError'
    this.code = code
  }
}

/** Another process replaced the registry after this command read it, so it was not written. */
export class EnvironmentStoreConflictError extends RuntimeEnvironmentStoreError {
  constructor() {
    super('runtime_error', 'Another Quirky process is changing the saved servers. Try again.')
  }
}

export function getEnvironmentStorePath(userDataPath: string): string {
  return join(userDataPath, ENVIRONMENTS_FILE)
}

// Records stay opaque so one bad or newer-format entry cannot hide the rest.
const StoreEnvelopeSchema = z.object({
  version: z.literal(1),
  environments: z.array(z.unknown())
})

/** A record this build cannot read; it is rewritten verbatim so a newer build still finds it. */
export type UnreadableEnvironmentRecord = { id: string | undefined; raw: unknown }

export type EnvironmentStoreRecords = {
  environments: PersistedRuntimeEnvironment[]
  unreadable: UnreadableEnvironmentRecord[]
  /** Set only under recoverBlankStore: the file holds nothing but NUL/whitespace. */
  blankFile?: true
}

function recordId(raw: unknown): string | undefined {
  if (typeof raw !== 'object' || raw === null || !('id' in raw)) {
    return undefined
  }
  return typeof raw.id === 'string' && raw.id.length > 0 ? raw.id : undefined
}

/** WSL host records carried over from builds that supported WSL are dropped, not preserved. */
function isDroppedWslRecord(raw: unknown): boolean {
  return (
    typeof raw === 'object' &&
    raw !== null &&
    'kind' in raw &&
    typeof raw.kind === 'string' &&
    (raw.kind === 'wsl' || raw.kind.startsWith('wsl-'))
  )
}

function parseRecord(raw: unknown): PersistedRuntimeEnvironment | undefined {
  // Why: a `kind` marks a record type this build predates; reading it as a plain pairing would
  // strip the kind and rewrite it as one.
  if (typeof raw === 'object' && raw !== null && 'kind' in raw) {
    return undefined
  }
  const parsed = PersistedRuntimeEnvironmentSchema.safeParse(raw)
  return parsed.success ? parsed.data : undefined
}

export type EnvironmentStoreRecordsReadOptions = {
  requireStoreFile?: boolean
  /**
   * A crash can publish the name over zeroed data (#18766), which holds no server; without this
   * no server could ever be saved again. Only save paths, which atomically replace the whole file,
   * may read it as empty: plain reads fail closed, since cleanup treats an empty list as removals.
   */
  recoverBlankStore?: boolean
}

/** The envelope must be valid; individual records that are not are set aside, not rejected. */
export function readEnvironmentStoreRecords(
  userDataPath: string,
  options: EnvironmentStoreRecordsReadOptions = {}
): EnvironmentStoreRecords {
  const path = getEnvironmentStorePath(userDataPath)
  if (!options.requireStoreFile && !existsSync(path)) {
    return { environments: [], unreadable: [] }
  }
  let records: unknown[]
  try {
    hardenExistingSecureFile(path)
    const text = readNodeFileSyncWithinLimit(
      path,
      MAX_RUNTIME_ENVIRONMENT_STORE_FILE_BYTES
    ).buffer.toString('utf8')
    if (options.recoverBlankStore && /^[\s\0]*$/.test(text)) {
      return { environments: [], unreadable: [], blankFile: true }
    }
    records = StoreEnvelopeSchema.parse(JSON.parse(text)).environments
  } catch {
    throw new RuntimeEnvironmentStoreError(
      'runtime_error',
      `Could not read Quirky environments at ${path}; the file is invalid.`
    )
  }
  const result: EnvironmentStoreRecords = { environments: [], unreadable: [] }
  for (const raw of records) {
    if (isDroppedWslRecord(raw)) {
      continue
    }
    const environment = parseRecord(raw)
    if (environment) {
      result.environments.push(environment)
    } else {
      result.unreadable.push({ id: recordId(raw), raw })
    }
  }
  return result
}

/** Copies (never moves) a blank store aside before a write replaces it, so readers never see the name missing. */
export function backUpBlankEnvironmentStore(userDataPath: string): void {
  const path = getEnvironmentStorePath(userDataPath)
  const backupPath = `${path}.corrupt-${Date.now()}-${process.pid}`
  copyFileSync(path, backupPath, constants.COPYFILE_EXCL)
  hardenExistingSecureFile(backupPath)
  console.warn(`[runtime-environments] ${path} held no data; kept a copy at ${backupPath}.`)
}

const warned = new Set<string>()

/** Logs once per distinct message so per-round-trip reads do not flood the log. */
export function warnUnreadableEnvironmentState(message: string): void {
  if (warned.has(message)) {
    return
  }
  warned.add(message)
  console.warn(`[runtime-environments] ${message}`)
}
