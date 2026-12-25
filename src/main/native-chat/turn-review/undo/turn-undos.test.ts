// An undo cut short or refused by the disk, on real files and the real journal database.

import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EditVersions } from '../../../pi/harness-bridge/edit-versions'
import { sourceRootIdentity } from '../../../plugins/plugin-source-capture'
import {
  closeTestJournalHostDatabases,
  openTestJournalHostDatabase
} from '../../agent-session-journal/journal-host-database-test-support'
import { sha256OfBackup } from '../revert/backed-up-changes'
import type * as DiskFileModule from '../revert/revert-disk-file'
import { TurnUndoRecords } from './turn-undo-records'
import { TurnUndos } from './turn-undos'

type Change = Parameters<typeof DiskFileModule.applyDiskChange>[0]

const disk = vi.hoisted(() => ({ beforeWrite: null as null | ((path: string) => Promise<void>) }))

vi.mock('../revert/revert-disk-file', async (importOriginal) => {
  const actual = await importOriginal<typeof DiskFileModule>()
  return {
    ...actual,
    applyDiskChange: async (change: Change) => {
      await disk.beforeWrite?.(change.file.path)
      return actual.applyDiskChange(change)
    }
  }
})

let folder: string
let state: string

beforeEach(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), 'quirky-undos-folder-')))
  state = await mkdtemp(join(tmpdir(), 'quirky-undos-state-'))
})
afterEach(async () => {
  disk.beforeWrite = null
  closeTestJournalHostDatabases()
  await Promise.all([folder, state].map((dir) => rm(dir, { recursive: true, force: true })))
})

const write = (name: string, text: string) => writeFile(join(folder, name), text)
const read = (name: string) => readFile(join(folder, name), 'utf8')

/** A new process on the same database. */
function start({ now, beforeHold }: { now?: () => number; beforeHold?: () => void } = {}) {
  const database = () => openTestJournalHostDatabase(state)
  const versions = new EditVersions(database)
  const records = new TurnUndoRecords(database)
  const owed: [change: string, paths: readonly string[]][] = []
  const undos = new TurnUndos({
    versions,
    records,
    workspace: async () => ({ id: 'workspace', folder, root: folder }),
    gateway: () => ({
      collect: async () => {
        beforeHold?.()
        return {
          texts: [],
          silentPaths: [],
          combinedDiffPaths: [],
          release: async () => undefined
        }
      }
    }),
    fence: (_session, _folder, task) => task(),
    otherWriters: async () => [],
    owe: (_undo, change, paths) => owed.push([change, paths]),
    logger: { warn: () => undefined },
    ...(now ? { now } : {})
  })
  return { versions, records, undos, owed }
}

async function edited(versions: EditVersions, paths: readonly string[]): Promise<void> {
  const workspace = { id: 'workspace', root: await sourceRootIdentity(folder) }
  for (const path of paths) {
    await write(path, `${path} by Pi\n`)
    const call = { callId: path, turnId: 'turn', tool: 'edit', workspace, path } as const
    const row = versions.started('chat', call)
    const [before, after] = [Buffer.from(`${path} before\n`), Buffer.from(`${path} by Pi\n`)]
    versions.proven('chat', [{ row, before, after }])
  }
}

const TURN = { turnId: 'turn', undone: new Set<string>() }

async function pressOf(undos: TurnUndos, operationId: string) {
  const shown = await undos.preview('chat', TURN)
  if (!shown.ok || shown.previewId === null) {
    throw new Error('nothing to undo')
  }
  return { ...TURN, previewId: shown.previewId, operationId, working: () => false }
}

it('puts every file back when one can’t be written, and the same preview works afterwards', async () => {
  const { versions, undos, owed } = start()
  await edited(versions, ['a.txt', 'b.txt'])
  const press = await pressOf(undos, 'first')
  disk.beforeWrite = async (path) => {
    if (path === 'b.txt') {
      disk.beforeWrite = null
      throw new Error('disk full')
    }
  }

  expect(await undos.undo('chat', press)).toEqual({
    ok: false,
    reason: 'write-failed',
    path: 'b.txt'
  })
  expect([await read('a.txt'), await read('b.txt')]).toEqual(['a.txt by Pi\n', 'b.txt by Pi\n'])
  expect(owed).toEqual([['left-by-failed-undo', []]])

  expect(await undos.undo('chat', { ...press, operationId: 'second' })).toMatchObject({ ok: true })
  expect([await read('a.txt'), await read('b.txt')]).toEqual(['a.txt before\n', 'b.txt before\n'])
})

it('names a file someone saved while a failed undo was put back, and keeps their version', async () => {
  const { versions, undos, owed } = start()
  await edited(versions, ['a.txt', 'b.txt'])
  const press = await pressOf(undos, 'first')
  disk.beforeWrite = async (path) => {
    if (path === 'b.txt') {
      disk.beforeWrite = null
      await write('a.txt', 'saved by a person\n')
      throw new Error('disk full')
    }
  }

  expect(await undos.undo('chat', press)).toEqual({
    ok: false,
    reason: 'write-failed',
    path: 'b.txt',
    differs: ['a.txt']
  })
  expect(await read('a.txt')).toBe('saved by a person\n')
  expect(await read('b.txt')).toBe('b.txt by Pi\n')
  expect(owed).toEqual([['left-by-failed-undo', ['a.txt']]])
})

it('puts back an undo an exit cut short, tells it apart from a finished one, and offers it again', async () => {
  const before = start()
  await edited(before.versions, ['a.txt', 'b.txt'])
  const [held, wrote] = [Buffer.from('a.txt by Pi\n'), Buffer.from('a.txt before\n')]
  const [heldName, wroteName] = [sha256OfBackup(held), sha256OfBackup(wrote)]
  before.records.begin(
    {
      sessionId: 'chat',
      operationId: 'cut-short',
      previewId: 'preview',
      turnId: 'turn',
      folder,
      changes: [
        {
          path: 'a.txt',
          before: { sha256: heldName, mode: 0o644 },
          after: { sha256: wroteName, mode: 0o644 }
        }
      ],
      files: [{ path: 'a.txt', state: 'undone' }]
    },
    new Map([[heldName, held]])
  )
  await write('a.txt', 'a.txt before\n')
  closeTestJournalHostDatabases()

  const after = start()
  await after.undos.settleInterrupted()

  expect(await read('a.txt')).toBe('a.txt by Pi\n')
  expect(after.undos.answerOf('chat', 'cut-short')).toEqual({ ok: false, reason: 'interrupted' })
  expect(await after.undos.preview('chat', TURN)).toMatchObject({
    ok: true,
    files: [
      { path: 'a.txt', outcome: 'undo' },
      { path: 'b.txt', outcome: 'undo' }
    ]
  })
})

it('gives two presses of one preview the same answer', async () => {
  const { versions, undos } = start()
  await edited(versions, ['a.txt'])
  const press = await pressOf(undos, 'first')
  const first = await undos.undo('chat', press)
  await write('a.txt', 'a.txt by Pi\n')

  expect(await undos.undo('chat', { ...press, operationId: 'second' })).toEqual(first)
  expect(await read('a.txt')).toBe('a.txt by Pi\n')
})

it('leaves every file alone when working it out outlasts the windows’ hold, and says that', async () => {
  let clock = 0
  let holding = 0
  const { versions, undos } = start({ now: () => clock, beforeHold: () => (clock += holding) })
  await edited(versions, ['a.txt'])
  const press = await pressOf(undos, 'first')
  holding = 9_000

  expect(await undos.undo('chat', press)).toEqual({ ok: false, reason: 'too-slow' })
  expect(await read('a.txt')).toBe('a.txt by Pi\n')
})

it('has the whole hold for merging, however long the saved versions took to read', async () => {
  let clock = 0
  let reading = 0
  const { versions, undos } = start({ now: () => clock })
  await edited(versions, ['a.txt'])
  const ofTurn = versions.ofTurn.bind(versions)
  versions.ofTurn = (...args) => {
    clock += reading
    return ofTurn(...args)
  }
  const press = await pressOf(undos, 'first')
  reading = 9_000

  expect(await undos.undo('chat', press)).toMatchObject({ ok: true })
  expect(await read('a.txt')).toBe('a.txt before\n')
})

it('keeps the copies of the newest undo and drops the oldest past a chat’s bounds', async () => {
  const { records: _bounded, versions } = start()
  await edited(versions, ['a.txt'])
  const records = new TurnUndoRecords(() => openTestJournalHostDatabase(state), {
    chatUndos: 2,
    chatBytes: 1
  })
  const ids = ['one', 'two', 'three', 'four'].map((name) => {
    const bytes = Buffer.from(name)
    const id = records.begin(
      {
        sessionId: 'chat',
        operationId: name,
        previewId: name,
        turnId: 'turn',
        folder,
        changes: [],
        files: []
      },
      new Map([[sha256OfBackup(bytes), bytes]])
    )
    records.finish(id, () => undefined)
    return { id, name, bytes }
  })

  const kept = await Promise.all(
    ids.map(async ({ id, name, bytes }) => [
      records.byOperation('chat', name) !== null,
      (await records.readBackup(id)(sha256OfBackup(bytes))) !== null
    ])
  )
  expect(kept).toEqual([
    [false, false],
    [true, false],
    [true, false],
    [true, true]
  ])
})
