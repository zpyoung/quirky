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

/** One Mercury profile: the Avatar, or one Bot by its immutable id, of one Quirky profile on one
 *  execution host. */
export type MercuryProfileRef =
  | { executionHostId: string; quirkyProfileId: string; role: 'avatar' }
  | { executionHostId: string; quirkyProfileId: string; role: 'bot'; botId: string }

export function isValidMercuryProfileRef(ref: MercuryProfileRef): boolean {
  return (
    SCOPE_ID.test(ref.executionHostId) &&
    SCOPE_ID.test(ref.quirkyProfileId) &&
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
    ref.role === 'bot' ? ref.botId : ''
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
  // auto-update fetches a remote catalog and runs git fetch for plugins by default
  if ('plugin_auto_update' in current && current.plugin_auto_update === false) {
    return
  }
  const temporary = `${settingsPath}.${randomUUID()}`
  await writeFile(temporary, JSON.stringify({ ...current, plugin_auto_update: false }, null, 2), {
    mode: 0o600
  })
  await rename(temporary, settingsPath)
}

export type MercuryActivation =
  /** The release opens the store as it is. */
  | { kind: 'open' }
  /** The release may migrate the store forward: snapshot it before the first start. */
  | { kind: 'upgrade'; fromSchema: number }
  /** The store is newer than the release; the named pre-upgrade snapshot can be opened instead. */
  | { kind: 'restore'; backup: string; schema: number }
  /** Nothing this release can open exists; the store is kept untouched. */
  | { kind: 'refuse'; storeSchema: number }

type Backup = { name: string; schema: number }

/** What starting `manifest` on this store requires. Never opens a newer store with an older release. */
export async function planMercuryActivation(
  root: string,
  manifest: Pick<MercuryManifest, 'profileSchema'>
): Promise<MercuryActivation> {
  const state = await readMercuryStoreState(root)
  const range = manifest.profileSchema
  if (state === null) {
    return { kind: 'open' }
  }
  if (profileSchemaOpens(range, state.storeSchema)) {
    return range.max > state.storeSchema
      ? { kind: 'upgrade', fromSchema: state.storeSchema }
      : { kind: 'open' }
  }
  const backup = (await listBackups(root)).find(({ schema }) => profileSchemaOpens(range, schema))
  return backup
    ? { kind: 'restore', backup: backup.name, schema: backup.schema }
    : { kind: 'refuse', storeSchema: state.storeSchema }
}

/** Copies the store aside while no owner runs it, keeping the newest few snapshots. */
export async function backupMercuryStore(
  paths: MercuryProfilePaths,
  state: MercuryStoreState
): Promise<string> {
  const dir = join(paths.root, BACKUPS)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const name = `${String(Date.now()).padStart(15, '0')}-schema-${state.storeSchema}`
  const staging = join(dir, `.${name}`)
  await cp(paths.dataDir, staging, { recursive: true, errorOnExist: true, verbatimSymlinks: true })
  await rename(staging, join(dir, name))
  await writeFile(join(dir, name, '.quirky-backup.json'), JSON.stringify(state), { mode: 0o600 })
  const stale = (await listBackups(paths.root)).slice(KEPT_BACKUPS)
  await Promise.all(
    stale.map(({ name: old }) => rm(join(dir, old), { recursive: true, force: true }))
  )
  return name
}

/** Puts a snapshot back as the store; the replaced data becomes a snapshot itself first. */
export async function restoreMercuryStore(
  paths: MercuryProfilePaths,
  backup: string,
  schema: number,
  runtimeVersion: string
): Promise<void> {
  const current = await readMercuryStoreState(paths.root)
  if (current) {
    await backupMercuryStore(paths, current)
  }
  const source = join(paths.root, BACKUPS, backup)
  const staging = join(paths.root, `.restore-${randomUUID()}`)
  await cp(source, staging, { recursive: true, errorOnExist: true, verbatimSymlinks: true })
  await rm(join(staging, '.quirky-backup.json'), { force: true })
  const replaced = join(paths.root, `.replaced-${randomUUID()}`)
  await rename(paths.dataDir, replaced)
  await rename(staging, paths.dataDir)
  await rm(replaced, { recursive: true, force: true })
  await writeMercuryStoreState(paths.root, { storeSchema: schema, runtimeVersion })
}

export async function listMercuryBackups(root: string): Promise<string[]> {
  return (await listBackups(root)).map(({ name }) => name)
}

async function listBackups(root: string): Promise<Backup[]> {
  const names = await readdir(join(root, BACKUPS)).catch(() => [] as string[])
  return names
    .flatMap((name) => {
      const match = /^[0-9]{15}-schema-([0-9]+)$/.exec(name)
      return match ? [{ name, schema: Number(match[1]) }] : []
    })
    .sort((a, b) => b.name.localeCompare(a.name))
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
