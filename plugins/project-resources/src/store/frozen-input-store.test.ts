import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { APP, nextOperation, PAGE, prepareResourceCommands, TWIN } from '../fixtures/command-caller'
import { copyOf } from '../fixtures/copied-text'
import { saltedDigest, type FrozenInputUse } from '../frozen-input'
import type { ResourceEntry } from '../resource-entry'
import { FrozenInputStore } from './frozen-input-store'
import { openResourcesDb } from './resources-db'

const DAY = 24 * 60 * 60 * 1000
const START = Date.UTC(2026, 0, 1)
const { host, call, save } = prepareResourceCommands()

let at = START
let db: DatabaseSync
let guide: ResourceEntry
let copies: FrozenInputStore

beforeEach(async () => {
  at = START
  // Opening the database for a command erases the copies that have expired by its own clock.
  vi.useFakeTimers({ toFake: ['Date'], now: START })
  guide = (await save(APP, PAGE)).entry
  db = openResourcesDb(host.directory)
  copies = storeFor(APP)
})
afterEach(() => db.close())

const storeFor = (projectKey: string) => new FrozenInputStore({ db, projectKey, now: () => at })
const keep = (text: string, withdrawals = 0) => copies.save(guide, copyOf(text), withdrawals)
const refOf = (id: string) => copies.require(id, 0)
const use: FrozenInputUse = {
  consumer: 'quirky.host',
  kind: 'loop',
  placeId: 'loop-1',
  name: 'Fix the tests'
}

it('hands out the same text under its own salted digest, and nothing for another reference', () => {
  const { subjectId } = keep('first\r\nsecond')
  const ref = refOf(subjectId)
  const opened = copies.usable(ref, 0)
  expect(opened).toMatchObject({ status: 'ok', text: 'first\r\nsecond' })
  expect(opened.status === 'ok' && saltedDigest(opened.salt, opened.text)).toBe(ref.digest)
  expect(ref.digest).not.toBe(ref.contentDigest)
  expect(ref).toMatchObject({ revision: `binding:1:${ref.digest}`, characters: 17 })

  expect(copies.usable({ ...ref, revision: 'binding:2' }, 0)).toEqual({ status: 'mismatch' })
  expect(copies.usable({ ...ref, digest: ref.contentDigest }, 0)).toEqual({ status: 'mismatch' })
  expect(storeFor(TWIN).usable(ref, 0)).toEqual({ status: 'missing' })
  db.exec("UPDATE frozen_inputs SET body = 'first'")
  expect(copies.usable(ref, 0)).toEqual({ status: 'mismatch' })
})

it('keeps one copy of the same content for longer, and makes another for anything else', () => {
  const first = keep('v1')
  at += DAY
  expect(keep('v1')).toEqual({ subjectId: first.subjectId, outcome: 'exists' })
  expect(refOf(first.subjectId)).toMatchObject({ capturedAt: START, expiresAt: at + 90 * DAY })

  const { source } = copyOf('')
  const others = [
    keep('v2'),
    copies.save(guide, copyOf('v1', { source: { ...source, headCommit: 'a'.repeat(40) } }), 0),
    copies.save({ ...guide, binding: { ...guide.binding, revision: 2 } }, copyOf('v1'), 0)
  ]
  expect(others.map(({ outcome }) => outcome)).toEqual(['saved', 'saved', 'saved'])
  expect(copies.textOf(first.subjectId)).toBe('v1')
  expect(copies.list({ limit: 10 }, 0)).toMatchObject({ total: 4, usable: 4 })
})

it('never allows a copy again after its resource was kept to people or its project taken back', async () => {
  const share = (expectedRevision: number, visibility: string) =>
    call('resources.share', {
      projectKey: APP,
      operationId: nextOperation(),
      id: guide.id,
      expectedRevision,
      visibility
    })
  await share(1, 'agents')
  const ref = refOf(keep('v1').subjectId)
  await share(2, 'people')
  await share(3, 'agents')
  expect(copies.usable(ref, 0)).toEqual({ status: 'withdrawn' })

  const again = keep('v1')
  expect(again.outcome).toBe('saved')
  const second = refOf(again.subjectId)
  expect(copies.usable(second, 0).status).toBe('ok')
  // The owner took the project back and allowed it again.
  expect(copies.usable(second, 1)).toEqual({ status: 'withdrawn' })
  expect(keep('v1', 1).outcome).toBe('saved')
})

it('has no text after its last day or after it was deleted, and keeps the digests', () => {
  const expired = refOf(keep('v1').subjectId)
  const deleted = refOf(keep('v2').subjectId)
  copies.delete(deleted.id)
  copies.delete(deleted.id)
  expect(copies.usable(deleted, 0)).toEqual({ status: 'deleted' })
  expect(refOf(deleted.id)).toMatchObject({
    state: 'deleted',
    contentDigest: deleted.contentDigest
  })
  expect(copies.textOf(deleted.id)).toBeNull()

  at = expired.expiresAt - 1
  expect(copies.usable(expired, 0).status).toBe('ok')
  at = expired.expiresAt
  expect(copies.usable(expired, 0)).toEqual({ status: 'expired' })
  expect(copies.textOf(expired.id)).toBeNull()
  expect(copies.list({ limit: 10 }, 0)).toMatchObject({ total: 2, usable: 0 })
})

it('remembers who opened a copy, and writes again only when that is an hour old or it ends soon', () => {
  const { id } = refOf(keep('v1').subjectId)
  const recorded = () => copies.isUseRecorded(refOf(id), use)
  expect(recorded()).toBe(false)
  copies.recordUse(refOf(id), use)
  expect(recorded()).toBe(true)
  expect(refOf(id).expiresAt).toBe(START + 90 * DAY)

  at += 31 * DAY
  expect(recorded()).toBe(false)
  copies.recordUse(refOf(id), { ...use, name: 'Fix all tests' })
  expect(refOf(id).expiresAt).toBe(at + 90 * DAY)
  copies.recordUse(refOf(id), { ...use, consumer: 'quirky.pipelines', kind: 'pipeline-run' })
  expect(copies.usesOf([id])).toMatchObject([
    { inputId: id, kind: 'loop', name: 'Fix all tests', firstAt: START, lastAt: at },
    { inputId: id, kind: 'pipeline-run', name: 'Fix the tests', firstAt: at }
  ])
})

it('keeps at most 200 copies in a project, and only counts those with text', () => {
  const saved = Array.from({ length: 200 }, (_, n) => keep(`v${n}`))
  expect(() => keep('one more')).toThrow(expect.objectContaining({ code: 'copy_limit' }))
  expect(keep('v0').outcome).toBe('exists')
  expect(storeFor(TWIN).save(guide, copyOf('v0'), 0).outcome).toBe('saved')
  copies.delete(saved[7].subjectId)
  expect(keep('one more').outcome).toBe('saved')
})

it('pages every copy newest first, also those whose resource is gone', async () => {
  const ids: string[] = []
  for (const text of ['v1', 'v2', 'v3']) {
    ids.unshift(keep(text).subjectId)
    at += 1
  }
  copies.delete(ids[1])
  await call('resources.unlink', {
    projectKey: APP,
    operationId: nextOperation(),
    id: guide.id,
    expectedRevision: 1
  })
  const first = copies.list({ limit: 2 }, 0)
  expect(first).toMatchObject({
    items: [
      { id: ids[0], hasResource: false },
      { id: ids[1], state: 'deleted' }
    ],
    total: 3,
    usable: 2
  })
  const rest = copies.list({ limit: 2, cursor: first.nextCursor ?? '' }, 0)
  expect(rest).toMatchObject({ items: [{ id: ids[2] }], nextCursor: null })
  expect(copies.list({ limit: 5, onlyUsable: true, resourceId: guide.id }, 0)).toMatchObject({
    items: [{ id: ids[0] }, { id: ids[2] }],
    total: 2
  })
  expect(copies.usable(first.items[0], 0).status).toBe('ok')
})
