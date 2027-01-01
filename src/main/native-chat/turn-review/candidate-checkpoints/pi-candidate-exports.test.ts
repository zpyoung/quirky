// Disposable candidate copies on real files, a real git repository and the real journal
// database: materialize outside the workspace, refuse to delete the person's own new work
// unreviewed, refuse replaced paths, and never claim a deletion that did not happen.

import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { piCandidateObjectiveRevision } from '../../../../shared/pi-candidate-checkpoint'
import { EditVersions } from '../../../pi/harness-bridge/edit-versions'
import {
  closeTestJournalHostDatabases,
  openTestJournalHostDatabase
} from '../../agent-session-journal/journal-host-database-test-support'
import { PiCandidateCheckpointRecords } from './pi-candidate-checkpoint-records'
import { PiCandidateCheckpoints } from './pi-candidate-checkpoints'
import { PiCandidateExports } from './pi-candidate-exports'

let folder: string
let state: string

beforeEach(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), 'quirky-candidate-exports-folder-')))
  state = await mkdtemp(join(tmpdir(), 'quirky-candidate-exports-state-'))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: folder, encoding: 'utf8' })
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.com')
  await writeFile(join(folder, 'a.txt'), 'a start\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'start')
})
afterEach(async () => {
  closeTestJournalHostDatabases()
  await Promise.all([folder, state].map((dir) => rm(dir, { recursive: true, force: true })))
})

const REV = piCandidateObjectiveRevision()
const write = (name: string, text: string) => writeFile(join(folder, name), text)
const read = (name: string) => readFile(join(folder, name), 'utf8')

function start() {
  const database = () => openTestJournalHostDatabase(state)
  const records = new PiCandidateCheckpointRecords(database)
  const workspace = async () => ({ id: 'workspace', folder, root: folder })
  const candidates = new PiCandidateCheckpoints({
    records,
    versions: new EditVersions(database),
    workspace,
    gateway: () => undefined,
    fence: (_session, _folder, task) => task(),
    owe: () => undefined,
    proofFor: async () => null,
    logger: { warn: () => undefined }
  })
  const exportsService = new PiCandidateExports({
    records,
    workspace,
    logger: { warn: () => undefined }
  })
  return { records, candidates, exportsService }
}

it('copies a candidate outside the workspace and cleans it up exactly once', async () => {
  const { candidates, exportsService } = start()
  const recorded = await candidates.record('chat', { objectiveRevision: REV })
  expect(recorded.ok).toBe(true)
  await write('a.txt', 'a later\n')

  const exported = await exportsService.exportCandidate('chat', {
    objectiveRevision: REV,
    candidate: 1
  })
  expect(exported.ok).toBe(true)
  if (!exported.ok) {
    throw new Error('export refused')
  }
  expect(exported.export.path.endsWith('/workspace')).toBe(true)
  expect(await readFile(join(exported.export.path, 'a.txt'), 'utf8')).toBe('a start\n')
  expect(await read('a.txt')).toBe('a later\n')
  expect(await exportsService.exportsOf('chat', REV)).toEqual({
    exports: [expect.objectContaining({ id: exported.export.id, cleanedAt: null })]
  })

  expect(await exportsService.cleanupExport('chat', exported.export.id)).toEqual({
    ok: true
  })
  expect(existsSync(exported.export.path)).toBe(false)
  const listed = execFileSync('git', ['worktree', 'list', '--porcelain'], {
    cwd: folder,
    encoding: 'utf8'
  })
  expect(listed).not.toContain(exported.export.path)
  // A retry after success is the same cleanup, not an error and not a second deletion.
  expect(await exportsService.cleanupExport('chat', exported.export.id)).toEqual({
    ok: true
  })
  expect(await exportsService.cleanupExport('chat', 'no-such-export')).toEqual({
    ok: false,
    reason: 'gone'
  })
})

it('refuses to delete a copy holding new work, retained until removed by hand', async () => {
  const { candidates, exportsService } = start()
  await candidates.record('chat', { objectiveRevision: REV })
  const exported = await exportsService.exportCandidate('chat', {
    objectiveRevision: REV,
    candidate: 1
  })
  if (!exported.ok) {
    throw new Error('export refused')
  }
  await writeFile(join(exported.export.path, 'mine.txt'), 'my own work\n')

  expect(await exportsService.cleanupExport('chat', exported.export.id)).toEqual({
    ok: false,
    reason: 'changed'
  })
  expect(existsSync(join(exported.export.path, 'mine.txt'))).toBe(true)

  // No flag overrides this: the person removes their own copy by hand, then cleanup settles it.
  execFileSync('git', ['worktree', 'remove', '--force', '--', exported.export.path], {
    cwd: folder,
    encoding: 'utf8'
  })
  expect(await exportsService.cleanupExport('chat', exported.export.id)).toEqual({ ok: true })
  expect(existsSync(exported.export.path)).toBe(false)
})

it('refuses unknown candidates and candidates whose files were let go', async () => {
  const { records, candidates, exportsService } = start()
  expect(
    await exportsService.exportCandidate('chat', { objectiveRevision: REV, candidate: 99 })
  ).toEqual({ ok: false, reason: 'gone' })

  await candidates.record('chat', { objectiveRevision: REV })
  records.prune({ sessionId: 'chat', workspaceId: 'workspace', objectiveRevision: REV }, new Set())
  expect(
    await exportsService.exportCandidate('chat', { objectiveRevision: REV, candidate: 1 })
  ).toEqual({ ok: false, reason: 'view-only' })
  expect(await read('a.txt')).toBe('a start\n')
})

it('joins concurrent cleanups of one copy instead of deleting twice', async () => {
  const { candidates, exportsService } = start()
  await candidates.record('chat', { objectiveRevision: REV })
  const exported = await exportsService.exportCandidate('chat', {
    objectiveRevision: REV,
    candidate: 1
  })
  if (!exported.ok) {
    throw new Error('export refused')
  }
  const [first, second] = await Promise.all([
    exportsService.cleanupExport('chat', exported.export.id),
    exportsService.cleanupExport('chat', exported.export.id)
  ])
  expect(first).toEqual({ ok: true })
  expect(second).toEqual({ ok: true })
  expect(existsSync(exported.export.path)).toBe(false)
})

it('refuses to delete a folder that replaced the copy', async () => {
  const { candidates, exportsService } = start()
  await candidates.record('chat', { objectiveRevision: REV })
  const exported = await exportsService.exportCandidate('chat', {
    objectiveRevision: REV,
    candidate: 1
  })
  if (!exported.ok) {
    throw new Error('export refused')
  }
  await writeFile(join(exported.export.path, '.git'), 'not the export anymore\n')
  await writeFile(join(exported.export.path, 'keep.txt'), 'someone elses\n')

  expect(await exportsService.cleanupExport('chat', exported.export.id)).toEqual({
    ok: false,
    reason: 'unavailable'
  })
  expect(await readFile(join(exported.export.path, 'keep.txt'), 'utf8')).toBe('someone elses\n')
})

it('refuses to delete a foreign folder sitting at the recorded path', async () => {
  const { candidates, exportsService } = start()
  await candidates.record('chat', { objectiveRevision: REV })
  const exported = await exportsService.exportCandidate('chat', {
    objectiveRevision: REV,
    candidate: 1
  })
  if (!exported.ok) {
    throw new Error('export refused')
  }
  const parent = dirname(exported.export.path)
  await rm(exported.export.path, { recursive: true, force: true })
  await mkdir(exported.export.path)
  await writeFile(join(exported.export.path, 'keep.txt'), 'not the copy\n')
  await writeFile(join(parent, 'sibling.txt'), 'also not ours to delete\n')

  expect(await exportsService.cleanupExport('chat', exported.export.id)).toEqual({
    ok: false,
    reason: 'unavailable'
  })
  expect(await readFile(join(exported.export.path, 'keep.txt'), 'utf8')).toBe('not the copy\n')
  expect(await readFile(join(parent, 'sibling.txt'), 'utf8')).toBe('also not ours to delete\n')
})

it('settles a clean copy after a restart, from the recorded proof alone', async () => {
  const { candidates, exportsService } = start()
  await candidates.record('chat', { objectiveRevision: REV })
  const exported = await exportsService.exportCandidate('chat', {
    objectiveRevision: REV,
    candidate: 1
  })
  if (!exported.ok) {
    throw new Error('export refused')
  }
  const restarted = start().exportsService
  expect(await restarted.cleanupExport('chat', exported.export.id)).toEqual({ ok: true })
  expect(existsSync(exported.export.path)).toBe(false)
})

it('retains a copy holding only ignored files', async () => {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: folder, encoding: 'utf8' })
  await writeFile(join(folder, '.gitignore'), 'ignored.txt\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'ignore')
  const { candidates, exportsService } = start()
  await candidates.record('chat', { objectiveRevision: REV })
  const exported = await exportsService.exportCandidate('chat', {
    objectiveRevision: REV,
    candidate: 1
  })
  if (!exported.ok) {
    throw new Error('export refused')
  }
  await writeFile(join(exported.export.path, 'ignored.txt'), 'generated, still mine\n')
  expect(await exportsService.cleanupExport('chat', exported.export.id)).toEqual({
    ok: false,
    reason: 'changed'
  })
  expect(existsSync(join(exported.export.path, 'ignored.txt'))).toBe(true)
})

it('never deletes a sibling sitting beside the copy', async () => {
  const { candidates, exportsService } = start()
  await candidates.record('chat', { objectiveRevision: REV })
  const exported = await exportsService.exportCandidate('chat', {
    objectiveRevision: REV,
    candidate: 1
  })
  if (!exported.ok) {
    throw new Error('export refused')
  }
  const parent = dirname(exported.export.path)
  await writeFile(join(parent, 'sibling.txt'), 'beside the copy\n')
  expect(await exportsService.cleanupExport('chat', exported.export.id)).toEqual({
    ok: false,
    reason: 'unavailable'
  })
  expect(await readFile(join(parent, 'sibling.txt'), 'utf8')).toBe('beside the copy\n')
  const listed = await exportsService.exportsOf('chat', REV)
  expect(listed.exports[0]?.cleanedAt).toBeNull()
  await rm(join(parent, 'sibling.txt'))
  expect(await exportsService.cleanupExport('chat', exported.export.id)).toEqual({ ok: true })
  expect(existsSync(parent)).toBe(false)
})

it('settles a copy after its candidate ref expired', async () => {
  const { records, candidates, exportsService } = start()
  await candidates.record('chat', { objectiveRevision: REV })
  const exported = await exportsService.exportCandidate('chat', {
    objectiveRevision: REV,
    candidate: 1
  })
  if (!exported.ok) {
    throw new Error('export refused')
  }
  const stored = records.getCandidate(
    { sessionId: 'chat', workspaceId: 'workspace', objectiveRevision: REV },
    1
  )
  expect(stored?.heldRef).toBeTruthy()
  execFileSync('git', ['update-ref', '-d', stored?.heldRef as string], {
    cwd: folder,
    encoding: 'utf8'
  })
  expect(await exportsService.cleanupExport('chat', exported.export.id)).toEqual({ ok: true })
  expect(existsSync(exported.export.path)).toBe(false)
})

it('scopes cleanup joins to the owning session', async () => {
  const { candidates, exportsService } = start()
  await candidates.record('chat', { objectiveRevision: REV })
  const exported = await exportsService.exportCandidate('chat', {
    objectiveRevision: REV,
    candidate: 1
  })
  if (!exported.ok) {
    throw new Error('export refused')
  }
  expect(await exportsService.cleanupExport('other-chat', exported.export.id)).toEqual({
    ok: false,
    reason: 'gone'
  })
  const [owner, stranger, ownerAgain] = await Promise.all([
    exportsService.cleanupExport('chat', exported.export.id),
    exportsService.cleanupExport('other-chat', exported.export.id),
    exportsService.cleanupExport('chat', exported.export.id)
  ])
  expect(owner).toEqual({ ok: true })
  expect(ownerAgain).toEqual({ ok: true })
  expect(stranger).toEqual({ ok: false, reason: 'gone' })
  expect(existsSync(exported.export.path)).toBe(false)
})

it('refuses cleanup when the destination is a symlink to another worktree at the same commit', async () => {
  const { records, candidates, exportsService } = start()
  await candidates.record('chat', { objectiveRevision: REV })
  const exported = await exportsService.exportCandidate('chat', {
    objectiveRevision: REV,
    candidate: 1
  })
  if (!exported.ok) {
    throw new Error('export refused')
  }
  const stored = records.candidateExports.exportById('chat', exported.export.id)
  if (!stored) {
    throw new Error('export record missing')
  }
  const other = await mkdtemp(join(tmpdir(), 'quirky-candidate-exports-other-'))
  const otherPath = join(other, 'workspace')
  execFileSync('git', ['worktree', 'add', '--detach', otherPath, stored.heldCommit], {
    cwd: folder,
    encoding: 'utf8'
  })
  await rm(exported.export.path, { recursive: true, force: true })
  await symlink(otherPath, exported.export.path)

  expect(await exportsService.cleanupExport('chat', exported.export.id)).toEqual({
    ok: false,
    reason: 'unavailable'
  })
  expect(await readFile(join(otherPath, 'a.txt'), 'utf8')).toBe('a start\n')
  await rm(other, { recursive: true, force: true })
})

it('refuses cleanup when the recorded parent was redirected', async () => {
  const { candidates, exportsService } = start()
  await candidates.record('chat', { objectiveRevision: REV })
  const exported = await exportsService.exportCandidate('chat', {
    objectiveRevision: REV,
    candidate: 1
  })
  if (!exported.ok) {
    throw new Error('export refused')
  }
  const parent = dirname(exported.export.path)
  const moved = `${parent}-moved`
  await rename(parent, moved)
  await symlink(moved, parent)

  expect(await exportsService.cleanupExport('chat', exported.export.id)).toEqual({
    ok: false,
    reason: 'unavailable'
  })
  expect(await readFile(join(moved, 'workspace', 'a.txt'), 'utf8')).toBe('a start\n')
})
