import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { openDatasetFixture, smallCase } from '../contracts/dataset-fixture'
import { STALE_COMPLETION } from '../seeds/stale-completion'
import { verifyCase } from './case-verification'

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

async function open() {
  const datasets = await openDatasetFixture()
  cleanups.push(() => datasets.db.close())
  return datasets
}

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' })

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
