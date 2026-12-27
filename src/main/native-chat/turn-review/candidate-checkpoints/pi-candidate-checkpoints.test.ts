// Candidate checkpoints on real files, a real git repository and the real journal database.

import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  piCandidateObjectiveRevision,
  type PiCandidatePreviewFile,
  type PiCandidateVerification
} from '../../../../shared/pi-candidate-checkpoint'
import { EditVersions } from '../../../pi/harness-bridge/edit-versions'
import { sourceRootIdentity } from '../../../plugins/plugin-source-capture'
import {
  closeTestJournalHostDatabases,
  openTestJournalHostDatabase
} from '../../agent-session-journal/journal-host-database-test-support'
import { sha256OfBackup } from '../revert/backed-up-changes'
import { PiCandidateCheckpointRecords } from './pi-candidate-checkpoint-records'
import { PiCandidateCheckpoints } from './pi-candidate-checkpoints'
import { piCheckpointSnapshot } from '../../../pi/rpc-runtime-registration'
import type { CheckEvidenceNow } from '../../check-plan/host-check-plan'

let folder: string
let state: string

beforeEach(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), 'quirky-candidates-folder-')))
  state = await mkdtemp(join(tmpdir(), 'quirky-candidates-state-'))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: folder, encoding: 'utf8' })
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.com')
  await writeFile(join(folder, 'a.txt'), 'a start\n')
  await writeFile(join(folder, 'b.txt'), 'b start\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'start')
})
afterEach(async () => {
  closeTestJournalHostDatabases()
  await Promise.all([folder, state].map((dir) => rm(dir, { recursive: true, force: true })))
})

const write = (name: string, text: string) => writeFile(join(folder, name), text)
const read = (name: string) => readFile(join(folder, name), 'utf8')
const REV = piCandidateObjectiveRevision()

function start({
  unsaved = false,
  onFenceEntry
}: { unsaved?: boolean; onFenceEntry?: () => Promise<void> } = {}) {
  const database = () => openTestJournalHostDatabase(state)
  const versions = new EditVersions(database)
  const records = new PiCandidateCheckpointRecords(database)
  const owed: [string, string, readonly string[]][] = []
  const proof: { current: (input: string) => PiCandidateVerification | null } = {
    current: (input) => ({ ref: 'check-1', status: 'passed', input, at: Date.now() })
  }
  const candidates = new PiCandidateCheckpoints({
    records,
    versions,
    workspace: async () => ({ id: 'workspace', folder }),
    gateway: () => ({
      collect: async ({ paths }: { paths: string[] }) => ({
        texts: unsaved ? paths.map((path) => ({ clientId: 'c1', path, text: 'held' })) : [],
        silentPaths: [],
        combinedDiffPaths: [],
        release: async () => undefined
      })
    }),
    fence: async (_session, _folder, task) => {
      await onFenceEntry?.()
      return task()
    },
    owe: (sessionId, operationId, paths) => owed.push([sessionId, operationId, paths]),
    proofFor: async (_sessionId, { input }) => proof.current(input),
    logger: { warn: () => undefined }
  })
  return { versions, records, candidates, owed, proof }
}

/** A Pi edit Quirky can prove: the file really holds `after` afterwards. */
async function piEdit(versions: EditVersions, path: string, before: string, after: string) {
  const workspace = { id: 'workspace', root: await sourceRootIdentity(folder) }
  await write(path, after)
  const row = versions.started('chat', {
    callId: path,
    turnId: 'turn',
    tool: 'edit',
    workspace,
    path
  })
  expect(row).not.toBeNull()
  expect(
    versions.proven('chat', [{ row, before: Buffer.from(before), after: Buffer.from(after) }])
  ).toBe(true)
}

const fileOf = (files: readonly PiCandidatePreviewFile[], path: string) =>
  files.find((f) => f.path === path)

it('keeps baseline, current and best verified apart per objective revision, promoted only on host proof', async () => {
  const { candidates, versions, proof } = start()
  const baseline = await candidates.record('chat', { objectiveRevision: REV })
  expect(baseline.ok).toBe(true)
  await piEdit(versions, 'a.txt', 'a start\n', 'a better\n')
  const current = await candidates.record('chat', { objectiveRevision: REV })
  expect(current.ok).toBe(true)
  if (!baseline.ok || !current.ok) {
    throw new Error('unreachable')
  }

  // no host proof, failed proof, and proof bound to another tree never promote
  proof.current = () => null
  expect(await candidates.promote('chat', { objectiveRevision: REV, candidate: 2 })).toMatchObject({
    ok: false,
    reason: 'unavailable'
  })
  proof.current = (input) => ({ ref: 'check-1', status: 'failed', input, at: 1 })
  expect(await candidates.promote('chat', { objectiveRevision: REV, candidate: 2 })).toMatchObject({
    ok: false
  })
  proof.current = () => ({ ref: 'check-1', status: 'passed', input: 'some-other-tree', at: 1 })
  expect(await candidates.promote('chat', { objectiveRevision: REV, candidate: 2 })).toMatchObject({
    ok: false
  })
  proof.current = (input) => ({ ref: 'check-1', status: 'passed', input, at: Date.now() })
  expect(await candidates.promote('chat', { objectiveRevision: REV, candidate: 2 })).toMatchObject({
    ok: true
  })

  const list = await candidates.list('chat', REV)
  const roles = new Map(list.candidates.map((c) => [c.reference.candidate, c.roles]))
  expect(roles.get(1)).toContain('baseline')
  expect(roles.get(2)).toContain('current')
  expect(roles.get(2)).toContain('best')
  expect(list.candidates.find((c) => c.reference.candidate === 2)?.verification?.ref).toBe(
    'check-1'
  )

  // proof bound to a tree the workspace no longer holds cannot promote an older candidate
  await piEdit(versions, 'a.txt', 'a better\n', 'a newer\n')
  expect(await candidates.promote('chat', { objectiveRevision: REV, candidate: 2 })).toMatchObject({
    ok: false,
    reason: 'unavailable'
  })

  // an invented revision is not an objective: it lists empty and recording under it is refused
  const other = await candidates.list('chat', 'rev-2')
  expect(other.candidates).toEqual([])
  expect(await candidates.record('chat', { objectiveRevision: 'rev-2' })).toEqual({
    ok: false,
    reason: 'stale-objective'
  })
})

it('previews diff, losses and outstanding edits, then restores Pi work with a rescue copy', async () => {
  const { candidates, versions, records, owed } = start()
  await candidates.record('chat', { objectiveRevision: REV })
  await piEdit(versions, 'a.txt', 'a start\n', 'a by pi\n')
  await write('b.txt', 'b by a person\n')

  const preview = await candidates.preview('chat', { objectiveRevision: REV, candidate: 1 })
  expect(preview.ok).toBe(true)
  if (!preview.ok) {
    throw new Error('unreachable')
  }
  expect(fileOf(preview.files, 'a.txt')).toMatchObject({
    owner: 'pi',
    state: 'ready',
    change: 'replace'
  })
  expect(fileOf(preview.files, 'b.txt')).toMatchObject({ owner: 'unknown', state: 'needs-consent' })
  expect(preview.losses).toEqual(['a.txt', 'b.txt'])
  expect(preview.outstanding).toEqual(['b.txt'])
  expect(preview.diff).toContain('a.txt')

  // by default only Pi's proven work goes back; the person's edit stays
  const restored = await candidates.restore('chat', {
    objectiveRevision: REV,
    candidate: 1,
    previewId: preview.previewId,
    operationId: 'op-1',
    working: () => false
  })
  expect(restored).toEqual({
    ok: true,
    files: expect.arrayContaining([{ path: 'a.txt', state: 'restored' }])
  })
  expect(await read('a.txt')).toBe('a start\n')
  expect(await read('b.txt')).toBe('b by a person\n')
  expect(owed).toEqual([['chat', 'op-1', ['a.txt']]])

  // the rescue copy holds what a.txt held before the restore
  const stored = records.byOperation('chat', 'op-1')
  expect(stored?.state).toBe('applied')
  if (!stored) {
    throw new Error('unreachable')
  }
  const rescue = await records.readBackup(stored.id)(sha256OfBackup(Buffer.from('a by pi\n')))
  expect(rescue?.toString('utf8')).toBe('a by pi\n')

  // epoch moved and the restored state is the new current candidate
  const list = await candidates.list('chat', REV)
  expect(list.epoch).toBe(1)
  expect(list.candidates.at(-1)).toMatchObject({ roles: ['current'], restoredFrom: 1 })
})

it('refuses a restore whose files moved since the preview, and one asked for while busy or unsaved', async () => {
  const { candidates, versions } = start()
  await candidates.record('chat', { objectiveRevision: REV })
  await piEdit(versions, 'a.txt', 'a start\n', 'a by pi\n')
  const preview = await candidates.preview('chat', { objectiveRevision: REV, candidate: 1 })
  if (!preview.ok) {
    throw new Error('unreachable')
  }
  expect(
    await candidates.restore('chat', {
      objectiveRevision: REV,
      candidate: 1,
      previewId: preview.previewId,
      operationId: 'busy-op',
      working: () => true
    })
  ).toEqual({ ok: false, reason: 'busy' })
  expect(await read('a.txt')).toBe('a by pi\n')

  // a refusal ends its preview; a fresh one names the new state
  await write('a.txt', 'a moved\n')
  const moved = await candidates.preview('chat', { objectiveRevision: REV, candidate: 1 })
  if (!moved.ok) {
    throw new Error('unreachable')
  }
  await write('a.txt', 'a moved again\n')
  expect(
    await candidates.restore('chat', {
      objectiveRevision: REV,
      candidate: 1,
      previewId: moved.previewId,
      operationId: 'moved-op',
      working: () => false
    })
  ).toEqual({ ok: false, reason: 'changed' })
  expect(await read('a.txt')).toBe('a moved again\n')

  const unsaved = start({ unsaved: true })
  const held = await unsaved.candidates.preview('chat', { objectiveRevision: REV, candidate: 1 })
  if (!held.ok) {
    throw new Error('unreachable')
  }
  expect(
    await unsaved.candidates.restore('chat', {
      objectiveRevision: REV,
      candidate: 1,
      previewId: held.previewId,
      operationId: 'unsaved-op',
      working: () => false
    })
  ).toEqual({ ok: false, reason: 'unsaved' })
  expect(await read('a.txt')).toBe('a moved again\n')
})

it('reconciles a repeated restore instead of reapplying it, across a restart', async () => {
  const { candidates, versions } = start()
  await candidates.record('chat', { objectiveRevision: REV })
  await piEdit(versions, 'a.txt', 'a start\n', 'a by pi\n')
  const preview = await candidates.preview('chat', { objectiveRevision: REV, candidate: 1 })
  if (!preview.ok) {
    throw new Error('unreachable')
  }
  const first = await candidates.restore('chat', {
    objectiveRevision: REV,
    candidate: 1,
    previewId: preview.previewId,
    operationId: 'op-1',
    working: () => false
  })
  expect(first.ok).toBe(true)
  await write('a.txt', 'a newer work\n')

  // same preview, new operation: the first answer, and nothing written again
  expect(
    await candidates.restore('chat', {
      objectiveRevision: REV,
      candidate: 1,
      previewId: preview.previewId,
      operationId: 'op-2',
      working: () => false
    })
  ).toEqual(first)
  expect(await read('a.txt')).toBe('a newer work\n')

  // a new process on the same database: same operation, same answer
  closeTestJournalHostDatabases()
  const after = start()
  expect(
    await after.candidates.restore('chat', {
      objectiveRevision: REV,
      candidate: 1,
      previewId: preview.previewId,
      operationId: 'op-1',
      working: () => false
    })
  ).toEqual(first)
  expect(await read('a.txt')).toBe('a newer work\n')
})

it('refuses a repeated restore asked under another objective revision or candidate', async () => {
  const { candidates, versions } = start()
  await candidates.record('chat', { objectiveRevision: REV })
  await piEdit(versions, 'a.txt', 'a start\n', 'a by pi\n')
  const preview = await candidates.preview('chat', { objectiveRevision: REV, candidate: 1 })
  if (!preview.ok) {
    throw new Error('unreachable')
  }
  const first = await candidates.restore('chat', {
    objectiveRevision: REV,
    candidate: 1,
    previewId: preview.previewId,
    operationId: 'op-1',
    working: () => false
  })
  expect(first.ok).toBe(true)
  await write('a.txt', 'a newer work\n')

  // The same operation or preview under another objective is not that objective's restore.
  for (const replay of [
    { objectiveRevision: 'rev-2', candidate: 1, operationId: 'op-1' },
    { objectiveRevision: 'rev-2', candidate: 1, operationId: 'op-2' },
    { objectiveRevision: REV, candidate: 2, operationId: 'op-3' }
  ]) {
    expect(
      await candidates.restore('chat', {
        ...replay,
        previewId: preview.previewId,
        working: () => false
      })
    ).toEqual({ ok: false, reason: 'changed' })
    expect(await read('a.txt')).toBe('a newer work\n')
  }

  // Asked as it was first asked, after a restart, it still reconciles to the first answer.
  closeTestJournalHostDatabases()
  const after = start()
  expect(
    await after.candidates.restore('chat', {
      objectiveRevision: REV,
      candidate: 1,
      previewId: preview.previewId,
      operationId: 'op-1',
      working: () => false
    })
  ).toEqual(first)
  expect(await read('a.txt')).toBe('a newer work\n')
})

it('puts back a restore an exit cut short, and says so', async () => {
  const { candidates, versions, records } = start()
  await candidates.record('chat', { objectiveRevision: REV })
  await piEdit(versions, 'a.txt', 'a start\n', 'a by pi\n')
  const held = Buffer.from('a by pi\n')
  const wrote = Buffer.from('a start\n')
  records.beginRestore(
    {
      sessionId: 'chat',
      operationId: 'cut-short',
      previewId: 'preview-x',
      candidateSeq: 1,
      workspaceId: 'workspace',
      objectiveRevision: REV,
      folder,
      changes: [
        {
          path: 'a.txt',
          before: { sha256: sha256OfBackup(held), mode: 0o644 },
          after: { sha256: sha256OfBackup(wrote), mode: 0o644 }
        }
      ],
      files: [{ path: 'a.txt', state: 'restored' }]
    },
    new Map([[sha256OfBackup(held), held]])
  )
  await write('a.txt', 'a start\n')
  closeTestJournalHostDatabases()

  const after = start()
  await after.candidates.settleInterrupted()
  expect(await read('a.txt')).toBe('a by pi\n')
  expect(after.candidates.answerOf('chat', 'cut-short')).toEqual({
    ok: false,
    reason: 'interrupted'
  })
})

it('keeps a plain folder view-only: listed, never restorable', async () => {
  const plain = await realpath(await mkdtemp(join(tmpdir(), 'quirky-candidates-plain-')))
  try {
    await writeFile(join(plain, 'a.txt'), 'plain start\n')
    const database = () => openTestJournalHostDatabase(state)
    const candidates = new PiCandidateCheckpoints({
      records: new PiCandidateCheckpointRecords(database),
      versions: new EditVersions(database),
      workspace: async () => ({ id: 'plain-workspace', folder: plain }),
      gateway: () => ({
        collect: async () => ({
          texts: [],
          silentPaths: [],
          combinedDiffPaths: [],
          release: async () => undefined
        })
      }),
      fence: (_session, _folder, task) => task(),
      owe: () => undefined,
      logger: { warn: () => undefined }
    })
    const recorded = await candidates.record('chat', { objectiveRevision: REV })
    expect(recorded).toMatchObject({
      ok: true,
      candidate: { reference: { input: null }, recovery: { state: 'none' } }
    })
    expect(await candidates.preview('chat', { objectiveRevision: REV, candidate: 1 })).toEqual({
      ok: false,
      reason: 'view-only'
    })
    const list = await candidates.list('chat', REV)
    expect(list.candidates).toHaveLength(1)
    expect(list.candidates[0]?.recovery.state).toBe('none')
  } finally {
    await rm(plain, { recursive: true, force: true })
  }
})

it('lets go of old candidates of one objective without letting go of another objective’s trees', async () => {
  const { candidates } = start()
  for (let i = 0; i < 25; i += 1) {
    await write('a.txt', `rev1 state ${i}\n`)
    expect(await candidates.record('chat', { objectiveRevision: REV })).toMatchObject({ ok: true })
  }

  const advanced = await candidates.setObjective('chat', { expectedCurrent: null })
  expect(advanced.ok).toBe(true)
  if (!advanced.ok) {
    throw new Error('unreachable')
  }
  await write('a.txt', 'rev2 state\n')
  const kept = await candidates.record('chat', { objectiveRevision: advanced.objective.revision })
  expect(kept.ok).toBe(true)

  const rev2 = await candidates.list('chat', advanced.objective.revision)
  expect(rev2.candidates).toHaveLength(1)
  expect(rev2.candidates[0]?.recovery.state).toBe('full')

  const rev1 = await candidates.list('chat', REV)
  const released = rev1.candidates.filter((c) => c.recovery.state === 'none')
  expect(released.length).toBeGreaterThan(0)
})

it('restores unowned work only when its path is named and inclusion is asked for', async () => {
  const { candidates, versions } = start()
  await candidates.record('chat', { objectiveRevision: REV })
  await piEdit(versions, 'a.txt', 'a start\n', 'a by pi\n')
  await write('b.txt', 'b by a person\n')

  const preview = await candidates.preview('chat', { objectiveRevision: REV, candidate: 1 })
  if (!preview.ok) {
    throw new Error('unreachable')
  }
  // naming the file without asking to include unowned work is refused, files untouched
  expect(
    await candidates.restore('chat', {
      objectiveRevision: REV,
      candidate: 1,
      previewId: preview.previewId,
      operationId: 'named-no-include',
      paths: ['b.txt'],
      working: () => false
    })
  ).toEqual({ ok: false, reason: 'changed' })
  expect(await read('b.txt')).toBe('b by a person\n')

  const again = await candidates.preview('chat', { objectiveRevision: REV, candidate: 1 })
  if (!again.ok) {
    throw new Error('unreachable')
  }
  // a blanket include is not enough: unowned work stays unless named
  expect(
    await candidates.restore('chat', {
      objectiveRevision: REV,
      candidate: 1,
      previewId: again.previewId,
      operationId: 'blanket-include',
      includeNotOwned: true,
      working: () => false
    })
  ).toMatchObject({ ok: true })
  expect(await read('a.txt')).toBe('a start\n')
  expect(await read('b.txt')).toBe('b by a person\n')

  const third = await candidates.preview('chat', { objectiveRevision: REV, candidate: 1 })
  if (!third.ok) {
    throw new Error('unreachable')
  }
  expect(
    await candidates.restore('chat', {
      objectiveRevision: REV,
      candidate: 1,
      previewId: third.previewId,
      operationId: 'named-include',
      paths: ['b.txt'],
      includeNotOwned: true,
      working: () => false
    })
  ).toMatchObject({ ok: true })
  expect(await read('b.txt')).toBe('b start\n')
})

async function interruptedRestore() {
  const before = start()
  await before.candidates.record('chat', { objectiveRevision: REV })
  await piEdit(before.versions, 'a.txt', 'a start\n', 'a by pi\n')
  const held = Buffer.from('a by pi\n')
  const wrote = Buffer.from('a start\n')
  before.records.beginRestore(
    {
      sessionId: 'chat',
      operationId: 'cut-short',
      previewId: 'preview-x',
      candidateSeq: 1,
      workspaceId: 'workspace',
      objectiveRevision: REV,
      folder,
      changes: [
        {
          path: 'a.txt',
          before: { sha256: sha256OfBackup(held), mode: 0o644 },
          after: { sha256: sha256OfBackup(wrote), mode: 0o644 }
        }
      ],
      files: [{ path: 'a.txt', state: 'restored' }]
    },
    new Map([[sha256OfBackup(held), held]])
  )
  await write('a.txt', 'a start\n')
  closeTestJournalHostDatabases()
  return before
}

it('does not put back an interrupted restore into a folder that is no longer the workspace', async () => {
  const { rename, mkdir } = await import('node:fs/promises')
  await interruptedRestore()
  const aside = `${folder}-aside`
  await rename(folder, aside)
  await mkdir(folder)
  await writeFile(join(folder, 'a.txt'), 'a stranger\n')
  try {
    const swapped = start()
    await swapped.candidates.settleInterrupted()
    // the stranger folder is left exactly as it stands, and the restore stays applying
    expect(await readFile(join(folder, 'a.txt'), 'utf8')).toBe('a stranger\n')
    expect(swapped.candidates.answerOf('chat', 'cut-short')).toBeNull()
  } finally {
    await rm(folder, { recursive: true, force: true })
    await rename(aside, folder)
  }
  const restored = start()
  await restored.candidates.settleInterrupted()
  expect(await read('a.txt')).toBe('a by pi\n')
  expect(restored.candidates.answerOf('chat', 'cut-short')).toEqual({
    ok: false,
    reason: 'interrupted'
  })
})

it('waits to put back an interrupted restore while an editor holds unsaved text in its files', async () => {
  await interruptedRestore()
  const held = start({ unsaved: true })
  await held.candidates.settleInterrupted()
  expect(await read('a.txt')).toBe('a start\n')
  expect(held.candidates.answerOf('chat', 'cut-short')).toBeNull()

  const clear = start()
  await clear.candidates.settleInterrupted()
  expect(await read('a.txt')).toBe('a by pi\n')
  expect(clear.candidates.answerOf('chat', 'cut-short')).toEqual({
    ok: false,
    reason: 'interrupted'
  })
})

it('refuses promotion when the files change while proof is being resolved', async () => {
  const { candidates, versions, proof } = start()
  await candidates.record('chat', { objectiveRevision: REV })
  await piEdit(versions, 'a.txt', 'a start\n', 'a by pi\n')
  await candidates.record('chat', { objectiveRevision: REV })

  proof.current = (input) => {
    // an edit lands while the host is resolving its proof
    writeFileSync(join(folder, 'a.txt'), 'a tampered\n')
    return { ref: 'check-1', status: 'passed', input, at: 1 }
  }
  expect(await candidates.promote('chat', { objectiveRevision: REV, candidate: 2 })).toEqual({
    ok: false,
    reason: 'unavailable'
  })
  const list = await candidates.list('chat', REV)
  expect(list.candidates.find((c) => c.reference.candidate === 2)?.verification).toBeNull()
  expect(list.candidates.find((c) => c.reference.candidate === 2)?.roles).not.toContain('best')
})

it('scopes candidates, verification and previews to the host objective, through restart', async () => {
  const { candidates, versions } = start()
  await candidates.record('chat', { objectiveRevision: REV })
  await piEdit(versions, 'a.txt', 'a start\n', 'a better\n')
  await candidates.record('chat', { objectiveRevision: REV })
  expect(await candidates.promote('chat', { objectiveRevision: REV, candidate: 2 })).toMatchObject({
    ok: true
  })

  // before any explicit choice the legacy revision is current, and an ordinary recording
  // round leaves it exactly where it was
  const initial = await candidates.objectiveState('chat')
  expect(initial?.current).toMatchObject({ revision: REV, seq: 0, label: null })

  // an unknown association cannot become an objective, and a wrong expectation cannot advance one
  expect(await candidates.record('chat', { objectiveRevision: 'invented' })).toEqual({
    ok: false,
    reason: 'stale-objective'
  })
  expect(await candidates.setObjective('chat', { expectedCurrent: 'invented' })).toEqual({
    ok: false,
    reason: 'stale-objective'
  })
  expect((await candidates.list('chat', 'invented')).candidates).toEqual([])

  const advanced = await candidates.setObjective('chat', {
    expectedCurrent: null,
    label: 'Second goal'
  })
  expect(advanced).toMatchObject({
    ok: true,
    objective: { revision: 'host-obj-1', seq: 1, label: 'Second goal' }
  })
  if (!advanced.ok) {
    throw new Error('unreachable')
  }

  // the earlier objective is browsable and keeps its verified best, but nothing under it can
  // be recorded, promoted or previewed any more
  const legacy = await candidates.list('chat', REV)
  expect(legacy.candidates).toHaveLength(2)
  expect(legacy.candidates.find((c) => c.reference.candidate === 2)?.roles).toContain('best')
  expect(await candidates.record('chat', { objectiveRevision: REV })).toEqual({
    ok: false,
    reason: 'stale-objective'
  })
  expect(await candidates.promote('chat', { objectiveRevision: REV, candidate: 2 })).toEqual({
    ok: false,
    reason: 'stale-objective'
  })
  expect(await candidates.preview('chat', { objectiveRevision: REV, candidate: 1 })).toEqual({
    ok: false,
    reason: 'stale-objective'
  })

  // the new objective starts empty: no inherited baseline and no inherited best
  const fresh = await candidates.list('chat', advanced.objective.revision)
  expect(fresh.candidates).toEqual([])
  await piEdit(versions, 'a.txt', 'a better\n', 'a newest\n')
  const pinned = await candidates.record('chat', { objectiveRevision: advanced.objective.revision })
  expect(pinned).toMatchObject({ ok: true, candidate: { roles: ['baseline', 'current'] } })

  // a preview made under this objective cannot restore after the owner advances again
  const preview = await candidates.preview('chat', {
    objectiveRevision: advanced.objective.revision,
    candidate: 1
  })
  expect(preview.ok).toBe(true)
  if (!preview.ok) {
    throw new Error('unreachable')
  }
  const again = await candidates.setObjective('chat', {
    expectedCurrent: advanced.objective.revision
  })
  expect(again).toMatchObject({ ok: true, objective: { revision: 'host-obj-2', seq: 2 } })
  expect(
    await candidates.restore('chat', {
      objectiveRevision: advanced.objective.revision,
      candidate: 1,
      previewId: preview.previewId,
      operationId: 'op-advance',
      working: () => false
    })
  ).toEqual({ ok: false, reason: 'stale-objective' })
  expect(await read('a.txt')).toBe('a newest\n')

  // a new process on the same database still answers from the durable host objective
  closeTestJournalHostDatabases()
  const after = start()
  const restarted = await after.candidates.objectiveState('chat')
  expect(restarted?.current.revision).toBe('host-obj-2')
  expect(restarted?.objectives.map((objective) => objective.revision)).toEqual([
    REV,
    'host-obj-1',
    'host-obj-2'
  ])
  expect(await after.candidates.record('chat', { objectiveRevision: 'host-obj-1' })).toEqual({
    ok: false,
    reason: 'stale-objective'
  })
  expect(await after.candidates.record('chat', { objectiveRevision: 'host-obj-2' })).toMatchObject({
    ok: true
  })
  expect((await after.candidates.list('chat', REV)).candidates).toHaveLength(2)
})

it('never turns an unknown chat or workspace into an objective', async () => {
  const { candidates, records } = start()
  await candidates.record('chat', { objectiveRevision: REV })

  const elsewhere = new PiCandidateCheckpoints({
    records,
    versions: new EditVersions(() => openTestJournalHostDatabase(state)),
    workspace: async () => ({ id: 'other-workspace', folder }),
    gateway: () => undefined,
    fence: (_session, _folder, task) => task(),
    owe: () => undefined,
    logger: { warn: () => undefined }
  })
  // the same words on the wrong replica see none of this chat's candidates or objectives
  expect(await elsewhere.objectiveState('chat')).toMatchObject({
    current: { revision: REV, seq: 0 }
  })
  expect((await elsewhere.list('chat', REV)).candidates).toEqual([])
  expect(await elsewhere.preview('chat', { objectiveRevision: REV, candidate: 1 })).toMatchObject({
    ok: false,
    reason: 'gone'
  })

  const nowhere = new PiCandidateCheckpoints({
    records,
    versions: new EditVersions(() => openTestJournalHostDatabase(state)),
    workspace: async () => null,
    gateway: () => undefined,
    fence: (_session, _folder, task) => task(),
    owe: () => undefined,
    logger: { warn: () => undefined }
  })
  expect(await nowhere.objectiveState('chat')).toBeNull()
  expect(await nowhere.setObjective('chat', { expectedCurrent: null })).toEqual({
    ok: false,
    reason: 'gone'
  })
})

it('refuses a restore when the objective advances while it waits for the fence', async () => {
  let armed = false
  const { candidates, versions } = start({
    onFenceEntry: async () => {
      if (!armed) {
        return
      }
      armed = false
      await candidates.setObjective('chat', { expectedCurrent: REV })
    }
  })
  await candidates.record('chat', { objectiveRevision: REV })
  await piEdit(versions, 'a.txt', 'a start\n', 'a by pi\n')
  const preview = await candidates.preview('chat', { objectiveRevision: REV, candidate: 1 })
  expect(preview.ok).toBe(true)
  if (!preview.ok) {
    throw new Error('unreachable')
  }
  armed = true
  expect(
    await candidates.restore('chat', {
      objectiveRevision: REV,
      candidate: 1,
      previewId: preview.previewId,
      operationId: 'op-fence-race',
      working: () => false
    })
  ).toEqual({ ok: false, reason: 'stale-objective' })
  expect(await read('a.txt')).toBe('a by pi\n')
  expect((await candidates.objectiveState('chat'))?.current.revision).toBe('host-obj-1')
})

it('refuses a recording whose objective moved while its tree was pinned, letting the held tree go', async () => {
  const { candidates, versions, records } = start()
  await candidates.record('chat', { objectiveRevision: REV })
  await write('a.txt', 'a pinned\n')
  const original = versions.latestPosition.bind(versions)
  let advanced = false
  versions.latestPosition = (sessionId: string) => {
    if (!advanced) {
      advanced = true
      records.candidateObjectives.addObjectiveIfCurrent(
        { sessionId: 'chat', workspaceId: 'workspace' },
        REV,
        null
      )
    }
    return original(sessionId)
  }
  expect(await candidates.record('chat', { objectiveRevision: REV })).toEqual({
    ok: false,
    reason: 'stale-objective'
  })
  expect((await candidates.list('chat', REV)).candidates).toHaveLength(1)
  expect((await candidates.list('chat', 'host-obj-1')).candidates).toEqual([])
  expect(records.heldRefs('chat')).toHaveLength(1)
})

it('refuses promotion when the objective advances while proof is resolved', async () => {
  const { candidates, versions, records, proof } = start()
  await candidates.record('chat', { objectiveRevision: REV })
  await piEdit(versions, 'a.txt', 'a start\n', 'a better\n')
  await candidates.record('chat', { objectiveRevision: REV })
  proof.current = (input) => {
    records.candidateObjectives.addObjectiveIfCurrent(
      { sessionId: 'chat', workspaceId: 'workspace' },
      REV,
      null
    )
    return { ref: 'check-1', status: 'passed', input, at: Date.now() }
  }
  expect(await candidates.promote('chat', { objectiveRevision: REV, candidate: 2 })).toEqual({
    ok: false,
    reason: 'stale-objective'
  })
  const list = await candidates.list('chat', REV)
  expect(list.candidates.find((c) => c.reference.candidate === 2)?.verification).toBeNull()
})

it('accepts same-objective proof from before the pin, and refuses proof from before the objective', async () => {
  const { candidates, versions, proof } = start()
  await candidates.record('chat', { objectiveRevision: REV })
  await piEdit(versions, 'a.txt', 'a start\n', 'a better\n')
  await candidates.record('chat', { objectiveRevision: REV })
  // gathered under this same (legacy) objective on this exact tree, before the pin: valid
  proof.current = (input) => ({ ref: 'check-1', status: 'passed', input, at: 1 })
  expect(await candidates.promote('chat', { objectiveRevision: REV, candidate: 2 })).toMatchObject({
    ok: true
  })
  const advanced = await candidates.setObjective('chat', { expectedCurrent: REV })
  expect(advanced.ok).toBe(true)
  if (!advanced.ok) {
    throw new Error('unreachable')
  }
  // the same tree pinned under the new objective: the old proof predates the objective
  await candidates.record('chat', { objectiveRevision: advanced.objective.revision })
  expect(
    await candidates.promote('chat', {
      objectiveRevision: advanced.objective.revision,
      candidate: 1
    })
  ).toEqual({ ok: false, reason: 'unavailable' })
  proof.current = (input) => ({ ref: 'check-1', status: 'passed', input, at: Date.now() })
  expect(
    await candidates.promote('chat', {
      objectiveRevision: advanced.objective.revision,
      candidate: 1
    })
  ).toMatchObject({ ok: true })
})

it('advances exactly once when the same ask is repeated after a lost answer', async () => {
  const { candidates } = start()
  expect(
    await candidates.setObjective('chat', { expectedCurrent: null, label: 'Goal' })
  ).toMatchObject({ ok: true, objective: { revision: 'host-obj-1', label: 'Goal' } })
  expect(await candidates.setObjective('chat', { expectedCurrent: null, label: 'Goal' })).toEqual({
    ok: false,
    reason: 'stale-objective'
  })
  const state = await candidates.objectiveState('chat')
  expect(state?.objectives.map((objective) => objective.revision)).toEqual(['host-obj-1'])
})

it('stores explicit allowed paths on the objective the owner sets, normalized and durable', async () => {
  const { candidates } = start()
  const set = await candidates.setObjective('chat', {
    expectedCurrent: null,
    allowedPaths: ['src/', 'docs/guide.md', 'src']
  })
  expect(set).toMatchObject({
    ok: true,
    objective: { revision: 'host-obj-1', allowedPaths: ['src', 'docs/guide.md'] }
  })
  const state = await candidates.objectiveState('chat')
  expect(state?.current.allowedPaths).toEqual(['src', 'docs/guide.md'])
  // paths that escape the workspace cannot be set at all
  expect(
    await candidates.setObjective('chat', {
      expectedCurrent: 'host-obj-1',
      allowedPaths: ['../escape']
    })
  ).toEqual({ ok: false, reason: 'unavailable' })
  // a './'-prefixed path is ambiguous under the shared contract (a '.' segment is refused,
  // never rewritten), so it cannot be set either
  expect(
    await candidates.setObjective('chat', {
      expectedCurrent: 'host-obj-1',
      allowedPaths: ['./public/file.txt']
    })
  ).toEqual({ ok: false, reason: 'unavailable' })
  // the legacy objective carries no allowed_paths field, and the stored scope survives
  // closing and reopening the very same host over the same journal file
  expect(state?.objectives.find((objective) => objective.seq === 0)?.allowedPaths).toBeUndefined()
  closeTestJournalHostDatabases()
  const restarted = await candidates.objectiveState('chat')
  expect(restarted?.current.allowedPaths).toEqual(['src', 'docs/guide.md'])
})

it('bounds the listed objective history to the newest revisions', async () => {
  const { candidates } = start()
  let expected: string | null = null
  for (let i = 0; i < 55; i += 1) {
    const set = await candidates.setObjective('chat', { expectedCurrent: expected })
    expect(set.ok).toBe(true)
    if (!set.ok) {
      throw new Error('unreachable')
    }
    expected = set.objective.revision
  }
  const state = await candidates.objectiveState('chat')
  expect(state?.current.revision).toBe('host-obj-55')
  expect(state?.objectives).toHaveLength(50)
  expect(state?.objectives[0]?.revision).toBe('host-obj-6')
  expect(state?.objectives.at(-1)?.revision).toBe('host-obj-55')
})

it('keeps objectives, labels and previews apart across sessions of one workspace', async () => {
  const { candidates, versions } = start()
  await candidates.record('chat-a', { objectiveRevision: REV })
  const advanced = await candidates.setObjective('chat-a', {
    expectedCurrent: null,
    label: 'A goal'
  })
  expect(advanced.ok).toBe(true)
  if (!advanced.ok) {
    throw new Error('unreachable')
  }
  expect(await candidates.objectiveState('chat-a')).toMatchObject({
    current: { revision: 'host-obj-1', label: 'A goal' }
  })
  expect(await candidates.objectiveState('chat-b')).toMatchObject({
    current: { revision: REV, seq: 0, label: null }
  })
  await candidates.record('chat-b', { objectiveRevision: REV })
  await piEdit(versions, 'a.txt', 'a start\n', 'a by pi\n')
  await candidates.record('chat-a', { objectiveRevision: advanced.objective.revision })
  const preview = await candidates.preview('chat-a', {
    objectiveRevision: advanced.objective.revision,
    candidate: 1
  })
  expect(preview.ok).toBe(true)
  if (!preview.ok) {
    throw new Error('unreachable')
  }
  expect(
    await candidates.restore('chat-b', {
      objectiveRevision: advanced.objective.revision,
      candidate: 1,
      previewId: preview.previewId,
      operationId: 'op-cross-session',
      working: () => false
    })
  ).toEqual({ ok: false, reason: 'changed' })
  expect(await read('a.txt')).toBe('a by pi\n')
  const bList = await candidates.list('chat-b', REV)
  expect(bList.candidates[0]?.reference.sessionId).toBe('chat-b')
})

it('reports unavailable, never a manufactured revision, when the objective store is closed', async () => {
  const database = openTestJournalHostDatabase(state)
  const closedRecords = new PiCandidateCheckpointRecords(() => database)
  database.close()
  const sealed = new PiCandidateCheckpoints({
    records: closedRecords,
    versions: new EditVersions(() => database),
    workspace: async () => ({ id: 'workspace', folder }),
    gateway: () => undefined,
    fence: (_session, _folder, task) => task(),
    owe: () => undefined,
    logger: { warn: () => undefined }
  })
  expect(await sealed.objectiveState('chat')).toBeNull()
  expect(await sealed.setObjective('chat', { expectedCurrent: null })).toEqual({
    ok: false,
    reason: 'unavailable'
  })
})

/** Real host evidence for snapshot scope: objective, list and preview come from the real
 *  candidate service over this real git workspace and journal; only the check-plan surface
 *  is stubbed, with a fresh pass bound after the objective began. Synthetic fixture. */
async function realHostSnapshot(candidates: PiCandidateCheckpoints) {
  const evidenceNow = async (): Promise<CheckEvidenceNow> =>
    ({
      items: [{ id: 'check:a', title: 'Unit A', status: 'passed' }],
      passedAt: { 'check:a': Date.now() },
      failures: {},
      input: 'tree-live',
      claimed: []
    }) as unknown as CheckEvidenceNow
  return piCheckpointSnapshot(
    {
      checkPlan: { evidenceNow },
      candidateCheckpoints: {
        objective: async () => {
          const state = await candidates.objectiveState('chat')
          if (!state) {
            throw new Error('objective unavailable')
          }
          return state
        },
        list: (params: { sessionId: string; objectiveRevision: string }) =>
          candidates.list(params.sessionId, params.objectiveRevision),
        preview: (params: { sessionId: string; objectiveRevision: string; candidate: number }) =>
          candidates.preview(params.sessionId, {
            objectiveRevision: params.objectiveRevision,
            candidate: params.candidate
          })
      }
    },
    'chat'
  )
}

it('confirms in-scope from real host preview evidence for a proven edit inside allowed paths', async () => {
  const { candidates, versions } = start()
  const set = await candidates.setObjective('chat', {
    expectedCurrent: null,
    allowedPaths: ['a.txt']
  })
  if (!set.ok) {
    throw new Error('unreachable')
  }
  expect(
    await candidates.record('chat', { objectiveRevision: set.objective.revision })
  ).toMatchObject({ ok: true })
  await piEdit(versions, 'a.txt', 'a start\n', 'a changed\n')
  const snap = await realHostSnapshot(candidates)
  expect(snap?.scope).toEqual({
    verdict: 'in-scope',
    reason: 'within-allowed-paths',
    changedCount: 1,
    outsideCount: 0,
    required: true
  })
})

it('confirms out-of-scope from real host preview evidence for a proven edit outside allowed paths', async () => {
  const { candidates, versions } = start()
  const set = await candidates.setObjective('chat', {
    expectedCurrent: null,
    allowedPaths: ['a.txt']
  })
  if (!set.ok) {
    throw new Error('unreachable')
  }
  expect(
    await candidates.record('chat', { objectiveRevision: set.objective.revision })
  ).toMatchObject({ ok: true })
  await piEdit(versions, 'b.txt', 'b start\n', 'b changed\n')
  const snap = await realHostSnapshot(candidates)
  expect(snap?.scope).toMatchObject({
    verdict: 'out-of-scope',
    reason: 'outside-allowed-paths',
    outsideCount: 1,
    required: true
  })
})

it('stays unknown from real host preview evidence when an unproven actor changed the file', async () => {
  const { candidates } = start()
  const set = await candidates.setObjective('chat', {
    expectedCurrent: null,
    allowedPaths: ['a.txt']
  })
  if (!set.ok) {
    throw new Error('unreachable')
  }
  expect(
    await candidates.record('chat', { objectiveRevision: set.objective.revision })
  ).toMatchObject({ ok: true })
  await write('a.txt', 'changed by hand\n')
  const snap = await realHostSnapshot(candidates)
  expect(snap?.scope).toMatchObject({
    verdict: 'unknown',
    reason: 'changed-by-unknown-owner',
    required: true
  })
})
