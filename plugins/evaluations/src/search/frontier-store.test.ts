import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { EvaluationRecords } from '../records/evaluation-records'
import { readableRecords } from '../records/readable-records.fixture'
import { EvaluationsDb } from '../store/evaluations-db'
import { frontierEntryDigest, type FrontierEntry, type FrontierRecord } from './frontier-records'
import {
  A,
  B,
  BASELINE,
  baseline,
  C,
  D,
  digest,
  entry,
  rules,
  specExample
} from './frontier-scenario.fixture'
import {
  freezeIntendedCandidate,
  invalidateFrontiers,
  loadFrontier,
  publishFrontier,
  readFrontier
} from './frontier-store'

const PROJECT = 'folder:/work/project'

let db: EvaluationsDb
let records: EvaluationRecords

beforeEach(() => {
  db = new EvaluationsDb(null)
  records = readableRecords(db)
})
afterEach(() => db.close())

function publish(entries: FrontierEntry[] = specExample, now = 20, changes = {}) {
  const input = { rules: { ...rules, ...changes }, entries, baselineDigest: BASELINE }
  const published = publishFrontier(records, PROJECT, input, now)
  if (!published.ok) {
    throw new Error(published.reasons.map(({ code }) => code).join())
  }
  return published
}
const current = (key: ReturnType<typeof publish>['key']) => {
  const loaded = loadFrontier(records, key)
  if (loaded === null) {
    throw new Error('frontier_missing')
  }
  return loaded
}
const standingOf = ({ rows }: FrontierRecord, id: string) =>
  rows.find(({ configurationDigest }) => configurationDigest === id)?.standing
const choose = (chosenId: string) => ({
  mode: 'ask' as const,
  order: [],
  chosenId,
  incumbentId: null
})
const namedBy = { kind: 'user', id: 'owner' } as const
const withdrawal = { kind: 'candidate-withdrawn', subject: B, at: 25 } as const
const codesOf = (result: ReturnType<typeof freezeIntendedCandidate>) =>
  result.ok ? [] : result.reasons.map(({ code }) => code)

it('replaces every affected frontier once and keeps the old records as they were', () => {
  const first = publish()
  const second = publish(specExample, 21, { id: 'frontier-2' })
  const other = publish([entry(A, [0.98, 4.5, 12])], 22, { id: 'frontier-3' })
  const before = readFrontier(records, PROJECT, first.digest)

  expect(invalidateFrontiers(records, PROJECT, withdrawal)).toEqual(
    expect.arrayContaining([first.key, second.key])
  )
  const replaced = current(first.key)
  expect(replaced.record).toMatchObject({ previousDigest: first.digest, events: [withdrawal] })
  expect([B, D].map((id) => standingOf(replaced.record, id))).toEqual(['withdrawn', 'frontier'])
  expect(readFrontier(records, PROJECT, first.digest)).toEqual(before)
  expect(before && standingOf(before, B)).toBe('frontier')
  expect(current(other.key).digest).toBe(other.digest)

  expect(invalidateFrontiers(records, PROJECT, { ...withdrawal, at: 30 })).toEqual([])
  expect(current(first.key)).toEqual(replaced)
})

it('keeps a candidate withdrawn when later results arrive', () => {
  const { key, digest: firstDigest } = publish(specExample.slice(1))
  expect(publish(specExample.slice(1), 23)).toEqual({ ok: true, key, digest: firstDigest })
  invalidateFrontiers(records, PROJECT, withdrawal)
  const { digest: withdrawnDigest } = current(key)
  publish([...specExample, entry(B, [0.99, 0.1, 1], { evidenceId: 'retry', decidedAt: 26 })], 27)
  const { record } = current(key)
  expect(record.previousDigest).toBe(withdrawnDigest)
  expect([A, B].map((id) => standingOf(record, id))).toEqual(['frontier', 'withdrawn'])
})

it('applies a withdrawal to frontiers and results that come after it', () => {
  const early = publish([entry(A, [0.98, 4.5, 12]), baseline], 22, { id: 'frontier-early' })
  publish()
  invalidateFrontiers(records, PROJECT, withdrawal)
  expect(current(early.key).digest).toBe(early.digest)

  publish(specExample, 30, { id: 'frontier-early' })
  const late = publish(specExample, 31, { id: 'frontier-late' })
  for (const { key } of [early, late]) {
    const { digest: seen, record } = current(key)
    expect(record.events).toEqual([withdrawal])
    expect([A, B].map((id) => standingOf(record, id))).toEqual(['frontier', 'withdrawn'])
    expect(
      codesOf(
        freezeIntendedCandidate(records, key, { digest: seen, choice: choose(B), namedBy }, 32)
      )
    ).toContain('choice_no_longer_valid')
  }
  expect(current(late.key).record.previousDigest).toBeNull()
})

it.each([
  ['after', false],
  ['before', true]
])('withdraws a result for good when that is said %s the result itself', (_when, isFirst) => {
  const others = specExample.filter(({ result }) => result.configurationDigest !== B)
  const result = entry(B, [0.95, 1.2, 5])
  const reported = [result, { ...result, withdrawn: 'report_retracted' }]
  const { key } = publish(others)
  for (const [index, copy] of (isFirst ? reported.toReversed() : reported).entries()) {
    publish([copy], 21 + index)
  }
  const { digest: seen, record } = current(key)
  expect(standingOf(record, B)).toBe('withdrawn')
  expect(publish([result], 30).digest).toBe(seen)
})

it('changes no frontier when one of them can not be replaced', () => {
  const [first] = [publish(), publish(specExample, 21, { id: 'frontier-2' })]
  const save = records.saveState.bind(records)
  let saved = 0
  vi.spyOn(records, 'saveState').mockImplementation((...args) => {
    saved += 1
    if (saved > 1) {
      throw new Error('worker_stopped')
    }
    save(...args)
  })
  expect(() => invalidateFrontiers(records, PROJECT, withdrawal)).toThrow('worker_stopped')
  expect(current(first.key).digest).toBe(first.digest)
})

it.each([
  ['its record', (record: string) => record, 'frontier_missing'],
  ['one of its results', () => frontierEntryDigest(specExample[0]), 'frontier_changed_in_store']
])(
  'lets a frontier that lost %s hold up neither a withdrawal nor other results',
  (_part, lost, code) => {
    const damaged = publish()
    const other = publish(specExample.slice(1), 21, { id: 'frontier-2' })
    db.db.prepare('DELETE FROM evaluation_documents WHERE digest = ?').run(lost(damaged.digest))
    expect(invalidateFrontiers(records, PROJECT, withdrawal)).toEqual([other.key])
    expect(standingOf(current(other.key).record, B)).toBe('withdrawn')
    const again = { rules, entries: specExample, baselineDigest: BASELINE }
    expect(publishFrontier(records, PROJECT, again, 30)).toMatchObject({
      ok: false,
      reasons: [{ code: 'frontier_changed_in_store' }]
    })
    expect(() => loadFrontier(records, damaged.key)).toThrow(code)
  }
)

it('names one candidate for the record that was seen, and none for a replaced one', () => {
  const { key, digest: seen } = publish()
  const freeze = (shown: string, chosenId: string, now = 30) =>
    freezeIntendedCandidate(records, key, { digest: shown, choice: choose(chosenId), namedBy }, now)

  const named = freeze(seen, B)
  expect(named).toMatchObject({ ok: true, intended: { configurationDigest: B, frozenAt: 30 } })
  expect(freeze(seen, B, 40)).toEqual(named)
  expect(codesOf(freeze(seen, C))).toEqual(['intended_already_frozen'])

  invalidateFrontiers(records, PROJECT, withdrawal)
  expect(current(key)).toMatchObject({ intended: null, isChoiceOutdated: true })
  expect(codesOf(freeze(seen, C))).toEqual(['frontier_replaced'])
  expect(codesOf(freeze(current(key).digest, B))).toContain('choice_no_longer_valid')
  expect(freeze(current(key).digest, C)).toMatchObject({ ok: true })
})

it('never shows a stored record that was edited', () => {
  const { key, digest: stored } = publish()
  db.db
    .prepare('UPDATE evaluation_documents SET document_json = replace(document_json, ?, ?)')
    .run(digest('8'), digest('9'))
  expect(() => loadFrontier(records, key)).toThrow('frontier_changed_in_store')
  expect(() => readFrontier(records, PROJECT, stored)).toThrow('frontier_changed_in_store')
})
