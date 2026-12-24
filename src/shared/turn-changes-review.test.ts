import { describe, expect, it } from 'vitest'
import {
  FileOutcomeSchema,
  readTurnChangesReview,
  TURN_REVERT_MAX_HUNK_IDS,
  TURN_REVERT_MAX_PATH_LENGTH,
  TurnRevertResultSchema,
  TurnRevertTargetSchema
} from './turn-changes-review'

const REVIEW = { commandRan: false, otherWriters: [], reverted: [] }
const HUNK_ID = '0123456789abcdef'

describe('readTurnChangesReview', () => {
  it('leaves a turn revertible when the host gave no view-only reason', () => {
    expect(readTurnChangesReview(REVIEW)).toEqual(REVIEW)
    expect(readTurnChangesReview(REVIEW)?.viewOnly).toBeUndefined()
  })

  it('reads an expired turn as expired', () => {
    expect(readTurnChangesReview({ ...REVIEW, viewOnly: 'expired' })?.viewOnly).toBe('expired')
  })

  it.each(['disk-full', '', null, 7])('reads a view-only value of %j as view only', (viewOnly) => {
    expect(readTurnChangesReview({ ...REVIEW, viewOnly })?.viewOnly).toBe('snapshot-failed')
  })

  it.each([undefined, null, 'yes', {}, { ...REVIEW, otherWriters: [{ kind: 'chat' }] }])(
    'reads %j as no review',
    (value) => {
      expect(readTurnChangesReview(value)).toBeUndefined()
    }
  )

  it('still names a writer whose kind a newer host added', () => {
    const review = readTurnChangesReview({
      ...REVIEW,
      otherWriters: [{ kind: 'background-job', name: 'Nightly' }]
    })
    expect(review?.otherWriters).toEqual([{ kind: 'terminal-agent', name: 'Nightly' }])
  })
})

describe('TurnRevertTargetSchema', () => {
  it.each([
    { kind: 'hunks', path: 'a.ts', hunkIds: [HUNK_ID] },
    { kind: 'delete-created', path: 'a.ts' },
    { kind: 'restore-path', path: 'a.ts' }
  ])('accepts a $kind target', (target) => {
    expect(TurnRevertTargetSchema.parse(target)).toEqual(target)
  })

  it.each([
    ['an unknown kind', { kind: 'everything', path: 'a.ts' }],
    ['an unknown key', { kind: 'delete-created', path: 'a.ts', force: true }],
    ['an empty path', { kind: 'delete-created', path: '' }],
    ['no hunks', { kind: 'hunks', path: 'a.ts', hunkIds: [] }],
    ['a malformed hunk id', { kind: 'hunks', path: 'a.ts', hunkIds: ['12'] }],
    ['a path over the limit', { kind: 'restore-path', path: 'a'.repeat(4097) }],
    [
      'too many hunk ids',
      { kind: 'hunks', path: 'a.ts', hunkIds: Array.from({ length: 501 }, () => HUNK_ID) }
    ]
  ])('refuses %s', (_label, target) => {
    expect(TurnRevertTargetSchema.safeParse(target).success).toBe(false)
  })

  it('accepts a target at its limits', () => {
    const target = {
      kind: 'hunks',
      path: 'a'.repeat(TURN_REVERT_MAX_PATH_LENGTH),
      hunkIds: Array.from({ length: TURN_REVERT_MAX_HUNK_IDS }, () => HUNK_ID)
    }
    expect(TurnRevertTargetSchema.safeParse(target).success).toBe(true)
  })
})

describe('TurnRevertResultSchema', () => {
  it.each([
    {
      ok: true,
      files: [
        { path: 'a.ts', state: 'reverted' },
        { path: 'b.ts', state: 'left-alone', reason: 'overlap', current: 'text' }
      ]
    },
    { ok: false, reason: 'busy' },
    { ok: false, reason: 'write-failed', differs: ['a.ts'] }
  ])('reads %j', (result) => {
    expect(TurnRevertResultSchema.parse(result)).toEqual(result)
  })

  it('never reads a state from a newer host as reverted', () => {
    expect(FileOutcomeSchema.parse({ path: 'a.ts', state: 'partly-reverted' }).state).toBe(
      'left-alone'
    )
  })

  it('keeps the file when a newer host gives a reason this build does not know', () => {
    const outcome = FileOutcomeSchema.parse({ path: 'a.ts', state: 'left-alone', reason: 'locked' })
    expect(outcome).toEqual({ path: 'a.ts', state: 'left-alone' })
  })

  // a failed write says nothing was reverted, which an unknown reason cannot promise
  it('does not take a refusal from a newer host for one it knows', () => {
    expect(TurnRevertResultSchema.parse({ ok: false, reason: 'quota', extra: 1 })).toEqual({
      ok: false,
      reason: 'unrecognized'
    })
  })
})
