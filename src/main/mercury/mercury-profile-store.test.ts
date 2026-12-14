import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  backupMercuryStore,
  listMercuryBackups,
  mercuryProfilePaths,
  planMercuryActivation,
  prepareMercuryProfile,
  readMercuryStoreState,
  restoreMercuryStore,
  writeMercuryStoreState,
  type MercuryStoreState
} from './mercury-profile-store'

// a rename to this path fails once, standing in for a crash or disk error mid-swap
const failRename: { to: string | null } = { to: null }
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    rename: async (from: string, to: string) => {
      if (failRename.to === to) {
        failRename.to = null
        throw Object.assign(new Error('injected rename failure'), { code: 'EIO' })
      }
      return actual.rename(from, to)
    }
  }
})

const roots: string[] = []
afterEach(async () => {
  failRename.to = null
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function profile(rows: string, state: MercuryStoreState | null) {
  const base = await mkdtemp(join(tmpdir(), 'quirky-mercury-store-'))
  roots.push(base)
  const paths = mercuryProfilePaths(base, 'key')
  await mkdir(paths.dataDir, { recursive: true })
  await writeFile(join(paths.dataDir, 'mercury.db'), rows)
  if (state) {
    await writeMercuryStoreState(paths.root, state)
  }
  const rowsNow = () => readFile(join(paths.dataDir, 'mercury.db'), 'utf8')
  return { paths, rowsNow }
}

describe('Mercury profile snapshots', () => {
  it('restores a snapshot that retention would prune and keeps the displaced store', async () => {
    const schema1 = { storeSchema: 1, runtimeVersion: '1.0.0' }
    const { paths, rowsNow } = await profile('schema-1 rows', schema1)
    const source = await backupMercuryStore(paths, schema1)
    await writeFile(join(paths.dataDir, 'mercury.db'), 'schema-2 rows')
    await backupMercuryStore(paths, { storeSchema: 2, runtimeVersion: '2.0.0' })
    await writeFile(join(paths.dataDir, 'mercury.db'), 'schema-3 rows')
    await writeMercuryStoreState(paths.root, { storeSchema: 3, runtimeVersion: '3.0.0' })

    await restoreMercuryStore(paths, source, schema1)

    expect(await rowsNow()).toBe('schema-1 rows')
    expect(await readMercuryStoreState(paths.root)).toEqual(schema1)
    // the store it replaced is kept as a snapshot, so no newer work was dropped
    const kept = (await listMercuryBackups(paths.root)).find((name) => name.endsWith('-schema-3'))
    expect(await readFile(join(paths.root, 'backups', kept ?? '', 'mercury.db'), 'utf8')).toBe(
      'schema-3 rows'
    )
  })

  it('never counts or restores a snapshot whose record never landed', async () => {
    const state = { storeSchema: 2, runtimeVersion: '2.0.0' }
    const { paths, rowsNow } = await profile('current rows', state)
    const partial = join(paths.root, 'backups', `${'0'.repeat(14)}1-0000abcd-schema-1`)
    await mkdir(partial, { recursive: true })
    await writeFile(join(partial, 'mercury.db'), 'half-copied rows')
    expect(await listMercuryBackups(paths.root)).toEqual([])
    await expect(
      restoreMercuryStore(paths, `${'0'.repeat(14)}1-0000abcd-schema-1`, {
        storeSchema: 1,
        runtimeVersion: '1.0.0'
      })
    ).rejects.toThrow(/incomplete/)
    expect(await rowsNow()).toBe('current rows')
    expect(await readMercuryStoreState(paths.root)).toEqual(state)
  })

  it('puts the displaced store and its record back when the swap fails', async () => {
    const schema1 = { storeSchema: 1, runtimeVersion: '1.0.0' }
    const { paths, rowsNow } = await profile('schema-1 rows', schema1)
    const source = await backupMercuryStore(paths, schema1)
    await writeFile(join(paths.dataDir, 'mercury.db'), 'schema-2 rows')
    const schema2 = { storeSchema: 2, runtimeVersion: '2.0.0' }
    await writeMercuryStoreState(paths.root, schema2)
    failRename.to = paths.dataDir

    await expect(restoreMercuryStore(paths, source, schema1)).rejects.toThrow(/injected/)

    expect(await rowsNow()).toBe('schema-2 rows')
    expect(await readMercuryStoreState(paths.root)).toEqual(schema2)
    expect((await readdir(paths.root)).filter((name) => name.startsWith('.'))).toEqual([])
    expect(await listMercuryBackups(paths.root)).toEqual([source])
  })
})

describe('prepareMercuryProfile', () => {
  it('lets an existing profile hand the model a whole one-line tool result within the same budget', async () => {
    const { paths } = await profile('rows', null)
    const settingsPath = join(paths.dataDir, 'agent-settings.json')
    await writeFile(
      settingsPath,
      JSON.stringify({
        approval_mode: 'smart',
        tool_output_bytes: 50_000,
        tool_output_line_length: 2000
      })
    )
    await prepareMercuryProfile(paths)
    expect(JSON.parse(await readFile(settingsPath, 'utf8'))).toMatchObject({
      approval_mode: 'smart',
      tool_output_bytes: 50_000,
      tool_output_line_length: 50_000,
      plugin_auto_update: false
    })
  })
})

describe('planMercuryActivation', () => {
  const range = (min: number, max: number) => ({ profileSchema: { min, max } })

  it('refuses a store with data but no Quirky record, and opens one holding only seeds', async () => {
    const { paths } = await profile('rows nobody recorded', null)
    expect(await planMercuryActivation(paths, range(1, 1))).toEqual({
      kind: 'refuse',
      storeSchema: null
    })
    await rm(join(paths.dataDir, 'mercury.db'))
    await writeFile(join(paths.dataDir, 'agent-settings.json'), '{}')
    expect(await planMercuryActivation(paths, range(1, 1))).toEqual({ kind: 'open' })
  })

  it('never swaps an older snapshot in for a newer store by itself', async () => {
    const schema1 = { storeSchema: 1, runtimeVersion: '1.0.0' }
    const { paths, rowsNow } = await profile('schema-1 rows', schema1)
    await backupMercuryStore(paths, schema1)
    await writeMercuryStoreState(paths.root, { storeSchema: 3, runtimeVersion: '3.0.0' })
    expect(await planMercuryActivation(paths, range(1, 2))).toEqual({
      kind: 'refuse',
      storeSchema: 3
    })
    expect(await rowsNow()).toBe('schema-1 rows')
  })
})
