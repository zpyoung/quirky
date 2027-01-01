// What a candidate restore must never do to work that isn't the agent's.

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  piCandidateObjectiveRevision,
  type PiCandidatePreviewFile
} from '../../../../shared/pi-candidate-checkpoint'
import type { EditVersions } from '../../../pi/harness-bridge/edit-versions'
import { closeTestJournalHostDatabases } from '../../agent-session-journal/journal-host-database-test-support'
import {
  createCandidateFolder,
  interruptCandidateRestore,
  provePiEdit,
  startCandidateHost,
  type CandidateHostOptions
} from './pi-candidate-checkpoint-test-support'

let folder: string
let state: string

beforeEach(async () => {
  folder = await createCandidateFolder()
  state = await mkdtemp(join(tmpdir(), 'quirky-candidates-state-'))
})
afterEach(async () => {
  closeTestJournalHostDatabases()
  await Promise.all([folder, state].map((dir) => rm(dir, { recursive: true, force: true })))
})

const write = (name: string, text: string) => writeFile(join(folder, name), text)
const read = (name: string) => readFile(join(folder, name), 'utf8')
const REV = piCandidateObjectiveRevision()
const start = (options: Omit<CandidateHostOptions, 'folder' | 'state'> = {}) =>
  startCandidateHost({ folder, state, ...options })
const piEdit = (versions: EditVersions, path: string, before: string | null, after: string) =>
  provePiEdit({ folder, versions, path, before, after })
const fileOf = (files: readonly PiCandidatePreviewFile[], path: string) =>
  files.find((f) => f.path === path)

it('asks before it takes a file back that somebody else changed too', async () => {
  const { candidates, versions } = start()
  await write('.gitignore', 'secrets.txt\n')
  await write('secrets.txt', 'a secret of the person\n')
  await candidates.record('chat', { objectiveRevision: REV })
  // the person goes on with a file of Pi's, and Pi with one the candidate never held
  await piEdit(versions, 'a.txt', 'a start\n', 'a by pi\n')
  await write('a.txt', 'a by pi, then by the person\n')
  await piEdit(versions, 'b.txt', 'b start\n', 'b by pi\n')
  await piEdit(versions, 'b.txt', 'b by pi\n', 'b by pi again\n')
  await piEdit(versions, 'made.txt', null, 'made by pi\n')
  await piEdit(versions, 'secrets.txt', 'a secret of the person\n', 'a secret, edited\n')
  await write('.gitignore', '')

  const preview = await candidates.preview('chat', { objectiveRevision: REV, candidate: 1 })
  if (!preview.ok) {
    throw new Error('unreachable')
  }
  expect(fileOf(preview.files, 'a.txt')).toMatchObject({ owner: 'unknown', state: 'needs-consent' })
  expect(fileOf(preview.files, 'secrets.txt')).toMatchObject({
    change: 'remove',
    owner: 'unknown',
    state: 'needs-consent'
  })
  expect(fileOf(preview.files, 'b.txt')).toMatchObject({ owner: 'pi', state: 'ready' })
  expect(fileOf(preview.files, 'made.txt')).toMatchObject({ owner: 'pi', state: 'ready' })

  await candidates.restore('chat', {
    objectiveRevision: REV,
    candidate: 1,
    previewId: preview.previewId,
    operationId: 'op-1',
    working: () => false
  })
  expect(await read('a.txt')).toBe('a by pi, then by the person\n')
  expect(await read('secrets.txt')).toBe('a secret, edited\n')
  expect(await read('b.txt')).toBe('b start\n')
})

it('restores nothing over an interrupted restore that still has to be put back', async () => {
  await interruptCandidateRestore({ folder, state })
  const waiting = start({ unsaved: true })
  await waiting.candidates.record('another-chat', { objectiveRevision: REV })
  // the files are as half changed for another chat in the same folder
  for (const chat of ['chat', 'another-chat']) {
    expect(
      await waiting.candidates.preview(chat, { objectiveRevision: REV, candidate: 1 })
    ).toEqual({ ok: false, reason: 'unavailable' })
  }

  const settled = start()
  expect(
    await settled.candidates.preview('chat', { objectiveRevision: REV, candidate: 1 })
  ).toMatchObject({ ok: true })
  expect(await read('a.txt')).toBe('a by pi\n')
})

it('asks the windows about a file by its path in the workspace, not in the chat’s folder', async () => {
  const root = dirname(folder)
  const path = `${basename(folder)}/a.txt`
  await interruptCandidateRestore({ folder, state })
  const { candidates, named } = start({ root })
  await candidates.settleInterrupted()
  expect(named).toEqual({ asked: [path], told: [] })

  const preview = await candidates.preview('chat', { objectiveRevision: REV, candidate: 1 })
  if (!preview.ok) {
    throw new Error('unreachable')
  }
  await candidates.restore('chat', {
    objectiveRevision: REV,
    candidate: 1,
    previewId: preview.previewId,
    operationId: 'op-1',
    working: () => false
  })
  expect(named).toEqual({ asked: [path, path], told: [path] })
  expect(await read('a.txt')).toBe('a start\n')
})

it('never calls a restore done while the agent’s note about it is missing', async () => {
  const full = start({
    onOwe: () => {
      throw new Error('the disk is full')
    }
  })
  await full.candidates.record('chat', { objectiveRevision: REV })
  await piEdit(full.versions, 'a.txt', 'a start\n', 'a by pi\n')
  const preview = await full.candidates.preview('chat', { objectiveRevision: REV, candidate: 1 })
  if (!preview.ok) {
    throw new Error('unreachable')
  }
  await expect(
    full.candidates.restore('chat', {
      objectiveRevision: REV,
      candidate: 1,
      previewId: preview.previewId,
      operationId: 'op-1',
      working: () => false
    })
  ).rejects.toThrow('the disk is full')

  const { candidates } = start()
  await candidates.settleInterrupted()
  expect(await read('a.txt')).toBe('a by pi\n')
  expect(candidates.answerOf('chat', 'op-1')).toEqual({ ok: false, reason: 'interrupted' })
})
