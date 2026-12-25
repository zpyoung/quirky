import { existsSync } from 'node:fs'
import { readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  attemptPlan,
  closeFolder,
  forgetOpeningFolders,
  openAttemptFolders,
  openFolders,
  spentWithoutResult
} from './attempt-folders'
import { ATTEMPT_FOLDER } from './attempt-folder-record'
import { loadRecording, recordedOrdinals } from './attempt-recording'
import { openRecordedFixture, type RecordedFixture } from './recorded-experiment.fixture'
import { buildTrialSchedule } from './trial-schedule'

const stop = () => {
  throw new Error('worker_stopped')
}

async function openOne(change = {}) {
  const fixture = await openRecordedFixture()
  const id = fixture.approved(change)
  const folders = await fixture.open(id)
  return { ...fixture, id, folders }
}

function recordingOf({ store }: RecordedFixture, id: string, operationId: string) {
  const plan = attemptPlan(store, id)
  const trial =
    plan && buildTrialSchedule(plan.run.frozen).find((item) => item.operationId === operationId)
  return trial ? loadRecording(store, id, trial.ordinal) : null
}

it('opens the next attempts in the frozen order, and puts nothing about the case in a folder', async () => {
  const { store, id, folders } = await openOne()
  const schedule = attemptPlan(store, id)
  expect(folders.map(({ operationId }) => operationId)).toEqual(
    schedule && buildTrialSchedule(schedule.run.frozen).map(({ operationId }) => operationId)
  )
  const [{ path }] = folders
  const names = await readdir(path ?? '')
  expect(names.toSorted()).toEqual(['.git', 'answer.js', 'package.json'])
  const texts = await Promise.all(
    ['answer.js', 'package.json', '.git/config', '.git/HEAD'].map((name) =>
      readFile(join(path ?? '', name), 'utf8')
    )
  )
  expect(texts.join(' ')).not.toMatch(/defect|control|current|shorter|hidden/)
  await Promise.all(folders.map(({ workspaceId }) => closeFolder(store, workspaceId)))
})

it('has at most ten folders open, and none twice for one attempt', async () => {
  const { store, id } = await openOne({ repetitions: 3 })
  await openAttemptFolders(store, id, Date.now() + 60_000)
  const open = openFolders(store, id)
  expect(open).toHaveLength(10)
  expect(new Set(open.map(({ operationId }) => operationId)).size).toBe(10)
  await Promise.all(open.map(({ workspaceId }) => closeFolder(store, workspaceId)))
})

it('opens an attempt again under a new ID when a crash left its folder half made', async () => {
  const fixture = await openRecordedFixture()
  const { store, workspaces } = fixture
  const id = fixture.approved()
  const saved = vi.spyOn(store.records, 'saveState').mockImplementation(stop)
  const closed = vi.spyOn(workspaces, 'close').mockImplementation(async () => stop())
  await expect(openAttemptFolders(store, id, Date.now())).rejects.toThrow('worker_stopped')
  saved.mockRestore()
  closed.mockRestore()
  forgetOpeningFolders()
  const [left] = openFolders(store, id)
  expect(left.phase).toBe('opening')

  const open = await fixture.open(id)
  expect(open.map(({ phase }) => phase)).toEqual(['open', 'open', 'open', 'open'])
  expect(open.map(({ workspaceId }) => workspaceId)).not.toContain(left.workspaceId)
  expect(open.map(({ operationId }) => operationId)).toContain(left.operationId)
  // Nobody could work in it, so it cost nothing.
  expect(spentWithoutResult(store, id)).toBe(0)
  await Promise.all(open.map(({ workspaceId }) => closeFolder(store, workspaceId)))
})

it('loses no work and records one attempt, wherever taking a result stops', async () => {
  const fixture = await openOne()
  const { store, id, folders, solve, take, workspaces } = fixture
  const [first] = folders
  await solve(first, 5)

  const reading = vi.spyOn(workspaces, 'collect').mockImplementation(async () => stop())
  await expect(take(first)).rejects.toThrow('worker_stopped')
  reading.mockRestore()
  expect(existsSync(first.path ?? '')).toBe(true)

  const saving = vi.spyOn(store.records, 'saveState').mockImplementation(stop)
  await expect(take(first)).rejects.toThrow('worker_stopped')
  saving.mockRestore()
  expect(recordedOrdinals(store, id).size).toBe(0)
  expect(await readFile(join(first.path ?? '', 'answer.js'), 'utf8')).toContain('=> 5')

  const closing = vi.spyOn(workspaces, 'close').mockImplementation(async () => stop())
  await expect(take(first)).rejects.toThrow('worker_stopped')
  closing.mockRestore()
  await take(first, { spend: null })
  expect(recordedOrdinals(store, id).size).toBe(1)
  expect(recordingOf(fixture, id, first.operationId)).toMatchObject({
    change: { kind: 'patch' },
    spend: { micros: 250_000 }
  })
  expect(existsSync(dirname(first.path ?? ''))).toBe(false)
  await Promise.all(folders.map(({ workspaceId }) => closeFolder(store, workspaceId)))
})

it('saves a result once when two windows take the same folder together', async () => {
  const fixture = await openOne()
  const { store, id, folders, solve, take, workspaces } = fixture
  const [first] = folders
  await solve(first, 5)
  const collect = workspaces.collect.bind(workspaces)
  const reading = vi.spyOn(workspaces, 'collect').mockImplementationOnce(async (...args) => {
    const change = await collect(...args)
    await take(first)
    return change
  })
  await take(first, { spend: null })
  reading.mockRestore()
  expect(recordedOrdinals(store, id).size).toBe(1)
  expect(recordingOf(fixture, id, first.operationId)).toMatchObject({ spend: { micros: 250_000 } })
  await Promise.all(folders.map(({ workspaceId }) => closeFolder(store, workspaceId)))
})

it('keeps open folders when a new worker cleans up', async () => {
  const { store, folders, id, workspaces } = await openOne()
  await workspaces.removeAbandoned()
  await workspaces.closeEndedAttempts()
  expect(openFolders(store, id).map(({ path }) => path)).toEqual(folders.map(({ path }) => path))
  await Promise.all(folders.map(({ workspaceId }) => closeFolder(store, workspaceId)))
})

it('keeps the folder when its change is too large to save', async () => {
  const { store, folders, id, take } = await openOne()
  const [first] = folders
  await writeFile(join(first.path ?? '', 'big.txt'), 'x'.repeat(300 * 1024))
  await expect(take(first)).rejects.toThrow('submission_too_large')
  expect(existsSync(join(first.path ?? '', 'big.txt'))).toBe(true)
  expect(recordedOrdinals(store, id).size).toBe(0)
  await Promise.all(folders.map(({ workspaceId }) => closeFolder(store, workspaceId)))
})

it('calls a folder that the system cleared missing, and lets someone make the attempt again', async () => {
  const { store, folders, id, take, open } = await openOne()
  const [first] = folders
  await rm(first.path ?? '', { recursive: true })
  expect(
    openFolders(store, id).find((item) => item.workspaceId === first.workspaceId)?.path
  ).toBeNull()
  await expect(take(first)).rejects.toThrow('folder_missing')
  expect(recordedOrdinals(store, id).size).toBe(0)
  const again = await open(id)
  expect(again.map(({ operationId }) => operationId).toSorted()).toEqual(
    folders.map(({ operationId }) => operationId).toSorted()
  )
  await Promise.all(again.map(({ workspaceId }) => closeFolder(store, workspaceId)))
})

it('keeps an amount that nobody knows unknown', async () => {
  const fixture = await openOne()
  const { store, id, folders, take } = fixture
  const [first] = folders
  await take(first, { spend: null, durationMs: null, environment: null })
  expect(recordingOf(fixture, id, first.operationId)).toMatchObject({
    change: null,
    spend: null,
    durationMs: null,
    environment: null
  })
  await Promise.all(folders.map(({ workspaceId }) => closeFolder(store, workspaceId)))
})

it('adds up what folders without a result cost, and knows no total once one is unknown', async () => {
  const { store, id, folders, take } = await openOne()
  const [first, second, third, last] = folders
  await take(first)
  expect(spentWithoutResult(store, id)).toBe(0)
  await closeFolder(store, second.workspaceId, 300_000)
  await rm(third.path ?? '', { recursive: true })
  await expect(take(third)).rejects.toThrow('folder_missing')
  expect(spentWithoutResult(store, id)).toBe(550_000)
  await closeFolder(store, last.workspaceId)
  expect(spentWithoutResult(store, id)).toBeNull()
})

it('calls the cost of a folder that an earlier version closed unknown', async () => {
  const { store, id, folders } = await openOne()
  const [first, ...rest] = folders
  const key = {
    projectKey: store.projectKey,
    kind: ATTEMPT_FOLDER,
    stateId: first.workspaceId
  }
  const { path: _path, workspaceId: _workspaceId, ...folder } = first
  const state = { ...folder, phase: 'missing' }
  const revision = store.records.state(key)?.revision ?? 0
  store.records.saveState(key, revision, { state, isOpen: false, at: Date.now() })
  expect(spentWithoutResult(store, id)).toBeNull()
  await Promise.all(rest.map(({ workspaceId }) => closeFolder(store, workspaceId, 0)))
})
