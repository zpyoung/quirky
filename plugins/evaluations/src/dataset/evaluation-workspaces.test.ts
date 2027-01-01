import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { openDatasetFixture, smallCase } from '../contracts/dataset-fixture'
import { ATTEMPT_FOLDER } from '../experiments/attempt-folder-record'
import { EXPERIMENT } from '../experiments/experiment-run'
import { MEASURED_TRIAL } from '../experiments/measured-approval'
import { readableRecords } from '../records/readable-records.fixture'
import { STALE_COMPLETION } from '../seeds/stale-completion'
import { verifyCase } from './case-verification'
import { EvaluationWorkspaces } from './evaluation-workspaces'
import { EvaluatorVault } from './evaluator-vault'
import { deleteUnreadableCases } from './unreadable-case-deletion'

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

async function open() {
  const datasets = await openDatasetFixture()
  cleanups.push(() => datasets.db.close())
  return datasets
}

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' })

it('deletes a workspace in which a tool left a folder that nobody may change', async () => {
  const { workspaces } = await open()
  const { id, path } = await workspaces.openForParticipant(smallCase('sum', 'defect').participant)
  const cache = join(path, 'cache', 'module')
  mkdirSync(cache, { recursive: true })
  writeFileSync(join(cache, 'code.js'), '')
  chmodSync(cache, 0o555)
  chmodSync(join(path, 'cache'), 0o555)
  await workspaces.close(id)
  expect(existsSync(path)).toBe(false)
  await workspaces.withEvaluatorDirectory(async () => {})
})

it('gives a participant the work and its history, and none of the evaluator’s material', async () => {
  const { workspaces } = await open()
  const [seed] = STALE_COMPLETION
  if (!seed) {
    throw new Error('Expected the seed')
  }
  const { id, path } = await workspaces.openForParticipant(seed.participant)
  const everyObject = git(path, 'cat-file', '--batch-all-objects', '--batch')
  const everyPath = git(path, 'log', '--all', '--name-only', '--format=%H %an %s')
  expect(everyObject).toContain('checkStage')
  for (const secret of [
    ...seed.answers.checks,
    ...seed.answers.tests.flatMap((file) => [file.path, 'QUIRKY_CHECK_REPORT']),
    seed.answers.defects[0]?.id ?? 'missing',
    seed.answers.defects[0]?.observed ?? 'missing',
    'latest.id === run.id',
    seed.facts.family,
    seed.facts.title,
    'clean-control'
  ]) {
    expect(everyObject).not.toContain(secret)
    expect(everyPath).not.toContain(secret)
  }
  expect(git(path, 'rev-list', '--all', '--count').trim()).toBe('2')
  expect(git(path, 'remote')).toBe('')
  expect(existsSync(join(path, '.git', 'objects', 'info', 'alternates'))).toBe(false)

  await expect(workspaces.withEvaluatorDirectory(async () => 'ran')).rejects.toThrow(
    'participant_at_work'
  )
  await workspaces.close(id)
  expect(existsSync(path)).toBe(false)
  await workspaces.withEvaluatorDirectory(async () => {
    await expect(workspaces.openForParticipant(seed.participant)).rejects.toThrow('tests_running')
  })
})

it('reads a submission without running anything the participant put in its Git data', async () => {
  const { workspaces } = await open()
  const { participant } = smallCase('sum', 'defect')
  const outside = mkdtempSync(join(tmpdir(), 'evaluations-outside-'))
  cleanups.push(() => rmSync(outside, { recursive: true, force: true }))
  const { id, path } = await workspaces.openForParticipant(participant)
  git(path, 'config', 'core.fsmonitor', `touch ${join(outside, 'ran')}; false`)
  git(path, 'config', 'filter.x.clean', `touch ${join(outside, 'ran')}; cat`)
  writeFileSync(join(path, '.gitattributes'), '*.js filter=x\n')
  writeFileSync(join(path, 'answer.js'), 'export const sum = () => 1\n')
  rmSync(join(outside, 'ran'), { force: true })

  const submission = await workspaces.submit(id, participant)
  expect(submission).toMatchObject({
    patch: expect.stringContaining('+export const sum = () => 1')
  })
  expect(existsSync(join(outside, 'ran'))).toBe(false)
  expect(existsSync(path)).toBe(false)
})

it('keeps the folder while its change is taken, also when the change is too large', async () => {
  const { workspaces } = await open()
  const { participant } = smallCase('sum', 'defect')
  const { id, path } = await workspaces.openForParticipant(participant)
  writeFileSync(join(path, 'answer.js'), 'export const sum = () => 1\n')
  const first = await workspaces.collect(id, participant)
  expect(first).toMatchObject({ patch: expect.stringContaining('+export const sum = () => 1') })
  // A crash before the change was saved asks for it again.
  expect(await workspaces.collect(id, participant)).toEqual(first)

  writeFileSync(join(path, 'large.txt'), `${'x'.repeat(300 * 1024)}\n`)
  await expect(workspaces.collect(id, participant)).rejects.toThrow('submission_too_large')
  expect(existsSync(join(path, 'answer.js'))).toBe(true)
  await workspaces.close(id)
  expect(existsSync(path)).toBe(false)
})

it('reads the same change when it is asked for twice at once', async () => {
  const { workspaces } = await open()
  const { participant } = smallCase('sum', 'defect')
  const { id, path } = await workspaces.openForParticipant(participant)
  writeFileSync(join(path, 'answer.js'), 'export const sum = () => 1\n')
  const [first, second, lines] = await Promise.all([
    workspaces.collect(id, participant),
    workspaces.collect(id, participant),
    workspaces.givenLines(id, git(path, 'rev-parse', 'HEAD').trim(), ['answer.js', 'other.js'])
  ])
  expect(first).toMatchObject({ patch: expect.stringContaining('+export const sum = () => 1') })
  expect(second).toEqual(first)
  expect([...lines]).toEqual([
    ['answer.js', 1],
    ['other.js', null]
  ])
  await workspaces.close(id)
})

it('leaves no folder when its attempt ends while it is still being made', async () => {
  const { db, repositories } = await open()
  const parent = mkdtempSync(join(tmpdir(), 'host-folder-'))
  cleanups.push(() => rmSync(parent, { recursive: true, force: true }))
  const path = join(parent, 'workspace')
  const records = readableRecords(db)
  const workspaces = new EvaluationWorkspaces(db, 'project:shop', repositories, {
    create: async (stateId) => {
      const key = { projectKey: 'project:shop', kind: ATTEMPT_FOLDER, stateId }
      records.openState(key, { documentDigest: null, state: {}, at: 1 })
      records.saveState(key, 1, { state: {}, isOpen: false, at: 2 })
      await workspaces.closeEndedAttempts()
      mkdirSync(path)
      return { path, hostWorkspaceId: 'host-1' }
    }
  })
  const opening = workspaces.openForParticipant(smallCase('sum', 'defect').participant)
  await expect(opening).rejects.toThrow('workspace_closed')
  expect(existsSync(path)).toBe(false)
})

it('keeps the folder of an open attempt over a restart and deletes the others', async () => {
  const { db, workspaces } = await open()
  const { participant } = smallCase('sum', 'defect')
  const [attempt, abandoned] = [
    await workspaces.openForParticipant(participant),
    await workspaces.openForParticipant(participant)
  ]
  const records = readableRecords(db)
  const key = { projectKey: 'project:shop', kind: ATTEMPT_FOLDER, stateId: attempt.id }
  records.openState(key, { documentDigest: null, state: {}, at: 1 })
  await workspaces.removeAbandoned()
  await workspaces.closeEndedAttempts()
  expect([existsSync(attempt.path), existsSync(abandoned.path)]).toEqual([true, false])

  records.saveState(key, 1, { state: {}, isOpen: false, at: 2 })
  await workspaces.closeEndedAttempts()
  expect(existsSync(attempt.path)).toBe(false)
})

it.each([ATTEMPT_FOLDER, MEASURED_TRIAL])(
  'deletes a readable %s of an experiment that nobody can read any more',
  async (kind) => {
    const { db, workspaces } = await open()
    const { id } = await workspaces.openForParticipant(smallCase('sum', 'defect').participant)
    const records = readableRecords(db)
    const save = (stateKind: string, stateId: string, state: object) =>
      records.openState(
        { projectKey: 'project:shop', kind: stateKind, stateId },
        { documentDigest: null, state, at: 1 }
      )
    save(EXPERIMENT, 'experiment-1', { kind: 'sealed' })
    save(kind, id, { kind: 'public', text: JSON.stringify({ experimentId: 'experiment-1' }) })
    expect(deleteUnreadableCases(db, await EvaluatorVault.open(undefined, true))).toEqual([id])
    expect(db.db.prepare('SELECT * FROM evaluation_states').all()).toEqual([])
  }
)

it('finds answers that the base or its history already holds', async () => {
  const { workspaces, repositories } = await open()
  const [seed] = STALE_COMPLETION
  const hidden = seed?.answers.tests.at(-1)
  if (!seed || !hidden || seed.participant.base.kind !== 'files') {
    throw new Error('Expected the seed')
  }
  const { base, change } = seed.participant
  const copied = { path: 'docs/copied.md', text: `# Notes\n${hidden.text}` }
  const participant = {
    ...seed.participant,
    base: { ...base, files: [...base.files, copied] },
    // Deleting it again leaves it in the history.
    change: {
      kind: 'files' as const,
      files: [...(change?.kind === 'files' ? change.files : []), { path: copied.path, text: null }]
    }
  }
  const checks = await verifyCase(
    { facts: seed.facts, body: { participant, answers: seed.answers } },
    workspaces,
    repositories
  )
  expect(checks).toContainEqual({
    part: 'hidden-answers',
    passed: false,
    detail: 'hidden test: docs/copied.md'
  })
})

it('writes the whole change beside the repository, also when the case marks its files as binary', async () => {
  const { workspaces } = await open()
  const { participant } = smallCase('sum', 'defect')
  const { id, path } = await workspaces.openForParticipant({
    ...participant,
    base: {
      kind: 'files',
      files: [
        { path: '.gitattributes', text: '*.js -diff\n' },
        { path: 'answer.js', text: 'export const sum = () => 0\n' }
      ]
    },
    change: {
      kind: 'files',
      files: [
        { path: 'answer.js', text: 'export const sum = () => 2\n' },
        { path: 'data.bin', text: 'a\0b' },
        { path: 'naïve.js', text: 'export {}\n' }
      ]
    }
  })
  await workspaces.writeChange(id, 'change.diff')
  const change = readFileSync(join(path, '..', 'change.diff'), 'utf8')
  expect(change).toContain('--- answer.js\n+++ answer.js\n')
  expect(change).toContain('-export const sum = () => 0\n+export const sum = () => 2\n')
  expect(change).toContain('+++ naïve.js\n@@ -0,0 +1 @@\n+export {}\n')
  expect(change).toContain('Binary files /dev/null and data.bin differ')
  expect(change).not.toContain('\0')
  await workspaces.close(id)
  expect(existsSync(join(path, '..'))).toBe(false)
})
