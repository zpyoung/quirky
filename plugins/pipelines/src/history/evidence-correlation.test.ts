import { describe, expect, it } from 'vitest'
import { evidenceRecordSchema, type EvidenceRecord } from '../contracts/replay-records-v2'
import v2Fixtures from '../contracts/pipelines-exports-v2.fixtures.json'
import { correlateStageEvidence } from './evidence-correlation'

const HEAD_B = 'b'.repeat(40)
const HEAD_C = 'c'.repeat(40)

function fixtureRecords(): EvidenceRecord[] {
  return v2Fixtures['runs.evidence'].records.map((record) => evidenceRecordSchema.parse(record))
}

/** A deep copy through JSON, so a mutation never touches the shared fixture. */
function clone<T>(value: T): T {
  // SAFETY: fixture records are plain JSON data; the clone only decouples test mutations.
  return JSON.parse(JSON.stringify(value)) as T
}

/**
 * One member corrected after review, a second member whose trace stops at its attempt, and
 * one altered record nobody may read. The first check passed on the old head; only the fresh
 * check is tested against the corrected artifact.
 */
function scenario(): EvidenceRecord[] {
  const records = fixtureRecords()
  const attempt = records.find((record) => record.record === 'attempt')
  const launch = records.find((record) => record.record === 'launch')
  const output = records.find((record) => record.record === 'output')
  const check = records.find((record) => record.record === 'check')
  if (!attempt || !launch || !output || !check) {
    throw new Error('v2 evidence fixture lost a record kind this scenario needs')
  }
  const passedFirst = clone(check)
  passedFirst.key = 'chk_first'
  passedFirst.outcome = 'passed'
  if (passedFirst.result.input.kind === 'git-worktree') {
    passedFirst.result.input.head = HEAD_B
  }
  passedFirst.commit = HEAD_B

  const correction = clone(attempt)
  correction.key = 'att_2'
  correction.attempt = 2
  correction.parent = 'att_1'
  correction.resetReason = 'review-rejected'

  const relaunch = clone(launch)
  relaunch.key = 'lch_2'
  relaunch.attempt = 2
  relaunch.attemptKey = 'att_2'

  const corrected = clone(output)
  corrected.key = 'out_2'
  corrected.attempt = 2
  corrected.head = HEAD_C

  const fresh = clone(passedFirst)
  fresh.key = 'chk_fresh'
  fresh.attempt = 2
  if (fresh.result.input.kind === 'git-worktree') {
    fresh.result.input.head = HEAD_C
  }
  fresh.commit = HEAD_C

  const folderCheck = clone(fresh)
  folderCheck.key = 'chk_folder'
  folderCheck.result.input = { kind: 'folder-manifest', manifest: 'd'.repeat(64) }

  const missingTrace = clone(attempt)
  missingTrace.key = 'att_web'
  missingTrace.attempt = 3
  missingTrace.member = { key: 'web', host: 'local' }

  return [
    attempt,
    launch,
    output,
    passedFirst,
    passedFirst,
    correction,
    relaunch,
    corrected,
    fresh,
    folderCheck,
    missingTrace,
    evidenceRecordSchema.parse({ record: 'unreadable', key: 'bad_1', reason: 'altered' })
  ]
}

describe('correlateStageEvidence', () => {
  it('links only the fresh verification to the corrected artifact', () => {
    const { attempts, unreadableKeys } = correlateStageEvidence(scenario())

    expect(unreadableKeys).toEqual(['bad_1'])
    expect(attempts.map(({ memberKey, attempt }) => [memberKey, attempt])).toEqual([
      ['service', 1],
      ['service', 2],
      ['web', 3]
    ])
    const [first, correction] = attempts
    expect(first.coverage).toBe('complete')
    expect(first.testedDigest).toBe(HEAD_C)
    expect(first.checks).toEqual([
      { key: 'chk_first', outcome: 'passed', standing: 'invalidated', testedDigest: HEAD_B }
    ])
    expect(correction.parentAttemptKey).toBe('att_1')
    expect(correction.resetReason).toBe('review-rejected')
    expect(correction.checks).toEqual([
      { key: 'chk_fresh', outcome: 'passed', standing: 'current', testedDigest: HEAD_C },
      {
        key: 'chk_folder',
        outcome: 'passed',
        standing: 'unverified-input',
        testedDigest: 'd'.repeat(64)
      }
    ])
  })

  it('reports a missing child trace at partial coverage instead of dropping it', () => {
    const { attempts } = correlateStageEvidence(scenario())
    const missing = attempts.find(({ memberKey }) => memberKey === 'web')

    expect(missing?.coverage).toBe('partial')
    expect(missing?.testedDigest).toBeNull()
    expect(missing?.checks).toEqual([])
    expect(missing?.findingIds).toEqual([])
  })

  it('answers empty for no records, with nothing unreadable', () => {
    expect(correlateStageEvidence([])).toEqual({ attempts: [], unreadableKeys: [] })
  })
})
