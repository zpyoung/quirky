// Where each Mercury profile lives on this host and what its store can be opened by. A profile's
// folder is named by a digest of its scope, never by a display name or a raw caller id, and Quirky's
// own record of the store sits beside the profile data, outside what the model can edit.

import { createHash, randomUUID } from 'node:crypto'
import { cp, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { profileSchemaOpens, type MercuryManifest } from './mercury-runtime-release'

const SCOPE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const STATE_FILE = 'quirky-store.json'
const BACKUPS = 'backups'
const KEPT_BACKUPS = 2
const BACKUP_RECORD = '.quirky-backup.json'

/** One Mercury profile: the Avatar, or one Bot by its immutable id, of one Quirky profile on one
 *  execution host. `storeGeneration` counts confirmed resets: each one names a fresh, empty store,
 *  and an absent or zero generation names the store the profile started with. */
export type MercuryProfileRef =
  | { executionHostId: string; quirkyProfileId: string; role: 'avatar'; storeGeneration?: number }
  | {
      executionHostId: string
      quirkyProfileId: string
      role: 'bot'
      botId: string
      storeGeneration?: number
    }

export function isValidMercuryProfileRef(ref: MercuryProfileRef): boolean {
  const generation = ref.storeGeneration ?? 0
  return (
    SCOPE_ID.test(ref.executionHostId) &&
    SCOPE_ID.test(ref.quirkyProfileId) &&
    Number.isSafeInteger(generation) &&
    generation >= 0 &&
    (ref.role === 'avatar' || (ref.role === 'bot' && SCOPE_ID.test(ref.botId)))
  )
}

/** The stable folder name for a profile's scope. */
export function mercuryProfileKey(ref: MercuryProfileRef): string {
  if (!isValidMercuryProfileRef(ref)) {
    throw new Error('A Mercury profile needs a valid host, Quirky profile and role scope.')
  }
  const scope = [
    'mercury-profile-v1',
    ref.executionHostId,
    ref.quirkyProfileId,
    ref.role,
    ref.role === 'bot' ? ref.botId : '',
    // the first store keeps the key it had before resets existed
    ...(ref.storeGeneration ? [`generation-${ref.storeGeneration}`] : [])
  ]
  return createHash('sha256').update(JSON.stringify(scope)).digest('hex').slice(0, 24)
}

export type MercuryProfilePaths = {
  root: string
  dataDir: string
  homeDir: string
  tmpDir: string
}

/** Short enough under the host's data folder that the control socket path stays bindable. */
export function mercuryProfilePaths(mercuryRoot: string, key: string): MercuryProfilePaths {
  const root = join(mercuryRoot, key)
  return {
    root,
    dataDir: join(root, 'data'),
    homeDir: join(root, 'home'),
    tmpDir: join(root, 'tmp')
  }
}

const storeStateSchema = z.strictObject({
  /** The newest store schema a runtime opened this data with; that runtime may have migrated it. */
  storeSchema: z.number().int().min(1),
  runtimeVersion: z.string().min(1)
})
export type MercuryStoreState = z.infer<typeof storeStateSchema>

export async function readMercuryStoreState(root: string): Promise<MercuryStoreState | null> {
  const text = await readFile(join(root, STATE_FILE), 'utf8').catch(
    (error: NodeJS.ErrnoException) => (error.code === 'ENOENT' ? null : Promise.reject(error))
  )
  if (text === null) {
    return null
  }
  const parsed = storeStateSchema.safeParse(parseJson(text))
  if (!parsed.success) {
    // unknown is not empty: an unreadable record must never let any runtime open the store
    throw new Error('Quirky could not read which Mercury release last opened this profile.')
  }
  return parsed.data
}

export async function writeMercuryStoreState(
  root: string,
  state: MercuryStoreState
): Promise<void> {
  const temporary = join(root, `.${STATE_FILE}.${randomUUID()}`)
  await writeFile(temporary, JSON.stringify(state), { mode: 0o600 })
  await rename(temporary, join(root, STATE_FILE))
}

/** Creates the profile's folders and seeds settings the managed runtime must never default on. */
export async function prepareMercuryProfile(paths: MercuryProfilePaths): Promise<void> {
  for (const dir of [
    paths.root,
    paths.dataDir,
    paths.homeDir,
    join(paths.homeDir, 'hermes'),
    paths.tmpDir
  ]) {
    await mkdir(dir, { recursive: true, mode: 0o700 })
  }
  const settingsPath = join(paths.dataDir, 'agent-settings.json')
  const text = await readFile(settingsPath, 'utf8').catch((error: NodeJS.ErrnoException) =>
    error.code === 'ENOENT' ? null : Promise.reject(error)
  )
  const current = text === null ? {} : parseJson(text)
  if (typeof current !== 'object' || current === null || Array.isArray(current)) {
    throw new Error("Mercury's profile settings are not valid JSON; Quirky won't start it.")
  }
  const seeded: Record<string, unknown> = { ...current }
  if (
    Object.entries(MANAGED_PROFILE_SETTINGS).every(([key, value]) => sameJson(seeded[key], value))
  ) {
    return
  }
  const temporary = `${settingsPath}.${randomUUID()}`
  await writeFile(temporary, JSON.stringify({ ...seeded, ...MANAGED_PROFILE_SETTINGS }, null, 2), {
    mode: 0o600
  })
  await rename(temporary, settingsPath)
}

/** The most a managed profile hands the model from one tool result; past it Mercury shortens it. */
export const MERCURY_TOOL_OUTPUT_BYTES = 50_000

/** What a managed profile always runs with, whatever an earlier start or the model wrote. */
const MANAGED_PROFILE_SETTINGS: Readonly<Record<string, unknown>> = {
  tool_output_bytes: MERCURY_TOOL_OUTPUT_BYTES,
  // a Quirky tool answers one line of compact JSON, which Mercury's 2,000-character line default cut
  tool_output_line_length: MERCURY_TOOL_OUTPUT_BYTES,
  // auto-update fetches a remote catalog and runs git fetch for plugins by default
  plugin_auto_update: false,
  // a failed call must surface as that profile's provider state, never move to another provider
  fallback_providers: [],
  delegation_fallback_providers: []
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

export type MercuryActivation =
  /** The release opens the store as it is. */
  | { kind: 'open' }
  /** The release may migrate the store forward: snapshot it before the first start. */
  | { kind: 'upgrade'; fromSchema: number }
  /** The store is newer than the release, or holds data no Quirky record describes; it is kept
   *  untouched. An older snapshot is never swapped in by itself, since that drops newer work. */
  | { kind: 'refuse'; storeSchema: number | null }

type Backup = { name: string; state: MercuryStoreState }

/** What starting `manifest` on this store requires. Never opens a newer store with an older release. */
export async function planMercuryActivation(
  paths: Pick<MercuryProfilePaths, 'root' | 'dataDir'>,
  manifest: Pick<MercuryManifest, 'profileSchema'>
): Promise<MercuryActivation> {
  const state = await readMercuryStoreState(paths.root)
  const range = manifest.profileSchema
  if (state === null) {
    return (await holdsProfileData(paths.dataDir))
      ? { kind: 'refuse', storeSchema: null }
      : { kind: 'open' }
  }
  if (profileSchemaOpens(range, state.storeSchema)) {
    return range.max > state.storeSchema
      ? { kind: 'upgrade', fromSchema: state.storeSchema }
      : { kind: 'open' }
  }
  return { kind: 'refuse', storeSchema: state.storeSchema }
}

/** Copies the store aside while no owner runs it. A snapshot counts only once its record is inside
 *  and it is renamed into place, so an interrupted copy is never restored or kept over a real one. */
export async function backupMercuryStore(
  paths: MercuryProfilePaths,
  state: MercuryStoreState
): Promise<string> {
  const dir = join(paths.root, BACKUPS)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const name = snapshotName(state)
  const staging = join(dir, `.${name}`)
  await cp(paths.dataDir, staging, { recursive: true, errorOnExist: true, verbatimSymlinks: true })
  await writeFile(join(staging, BACKUP_RECORD), JSON.stringify(state), { mode: 0o600 })
  await rename(staging, join(dir, name))
  await pruneBackups(paths.root, name)
  return name
}

/** Puts a complete snapshot back as the store. The snapshot is copied out before anything is
 *  pruned, and the displaced store is kept as a snapshot; any failed step puts it back. */
export async function restoreMercuryStore(
  paths: MercuryProfilePaths,
  backup: string,
  restored: MercuryStoreState
): Promise<void> {
  const source = (await listBackups(paths.root)).find(({ name }) => name === backup)
  if (!source || source.state.storeSchema !== restored.storeSchema) {
    throw new Error('That Mercury snapshot is incomplete or no longer kept; nothing was changed.')
  }
  const displacedState = await readMercuryStoreState(paths.root)
  const staging = join(paths.root, `.restore-${randomUUID()}`)
  const displaced = join(paths.root, `.displaced-${randomUUID()}`)
  await cp(join(paths.root, BACKUPS, backup), staging, {
    recursive: true,
    errorOnExist: true,
    verbatimSymlinks: true
  })
  await rm(join(staging, BACKUP_RECORD), { force: true })
  await rename(paths.dataDir, displaced)
  try {
    await rename(staging, paths.dataDir)
    await writeMercuryStoreState(paths.root, restored)
  } catch (error) {
    await rm(paths.dataDir, { recursive: true, force: true })
    await rename(displaced, paths.dataDir)
    if (displacedState) {
      await writeMercuryStoreState(paths.root, displacedState)
    }
    await rm(staging, { recursive: true, force: true })
    throw error
  }
  // the displaced store is kept, never deleted: it may hold work newer than the snapshot
  const keptName = displacedState ? snapshotName(displacedState) : `unrecorded-${Date.now()}`
  if (displacedState) {
    await writeFile(join(displaced, BACKUP_RECORD), JSON.stringify(displacedState), { mode: 0o600 })
  }
  await rename(displaced, join(paths.root, BACKUPS, keptName))
  await pruneBackups(paths.root, keptName)
}

export async function listMercuryBackups(root: string): Promise<string[]> {
  return (await listBackups(root)).map(({ name }) => name)
}

function snapshotName(state: MercuryStoreState): string {
  // the random part keeps two snapshots taken in one millisecond apart
  const unique = randomUUID().slice(0, 8)
  return `${String(Date.now()).padStart(15, '0')}-${unique}-schema-${state.storeSchema}`
}

/** Keeps the newest snapshots and always `kept`, the one just written. */
async function pruneBackups(root: string, kept: string): Promise<void> {
  const others = (await listBackups(root)).filter(({ name }) => name !== kept)
  const stale = others.slice(KEPT_BACKUPS - 1)
  await Promise.all(
    stale.map(({ name }) => rm(join(root, BACKUPS, name), { recursive: true, force: true }))
  )
}

/** Complete snapshots only, newest first: a name, a record inside, and the two agreeing. */
async function listBackups(root: string): Promise<Backup[]> {
  const names: string[] = await readdir(join(root, BACKUPS)).catch(() => [])
  const backups = await Promise.all(
    names.map(async (name): Promise<Backup | null> => {
      const match = /^[0-9]{15}-[0-9a-f]{8}-schema-([0-9]+)$/.exec(name)
      if (!match) {
        return null
      }
      const text = await readFile(join(root, BACKUPS, name, BACKUP_RECORD), 'utf8').catch(
        () => null
      )
      const parsed = text === null ? null : storeStateSchema.safeParse(parseJson(text))
      return parsed?.success && parsed.data.storeSchema === Number(match[1])
        ? { name, state: parsed.data }
        : null
    })
  )
  return backups
    .filter((backup): backup is Backup => backup !== null)
    .sort((a, b) => b.name.localeCompare(a.name))
}

/** The profile's MCP endpoint, which Quirky writes for its own tool bridge. */
export const MERCURY_MCP_ENDPOINT_FILE = 'mcp-endpoint.json'

const QUIRKY_SEEDED_FILES: ReadonlySet<string> = new Set([
  'agent-settings.json',
  MERCURY_MCP_ENDPOINT_FILE
])

/** Whether the data folder holds anything beyond the files Quirky seeds. */
async function holdsProfileData(dataDir: string): Promise<boolean> {
  const names: string[] = await readdir(dataDir).catch((error: NodeJS.ErrnoException) =>
    error.code === 'ENOENT' ? [] : Promise.reject(error)
  )
  return names.some((name) => !QUIRKY_SEEDED_FILES.has(name))
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
