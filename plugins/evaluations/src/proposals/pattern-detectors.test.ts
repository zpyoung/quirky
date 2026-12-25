import { describe, expect, it } from 'vitest'
import { detectPatterns, type PatternAttempt, type PatternTask } from './pattern-detectors'

const attempt = (runId: string, changes: Partial<PatternAttempt> = {}): PatternAttempt => ({
  runId,
  startedAt: 100,
  endedAt: 200,
  costMicros: 7,
  isRead: true,
  decidedAt: [],
  ...changes
})
const look = (
  at: number,
  changes: Partial<PatternTask['looks'][number]> = {}
): PatternTask['looks'][number] => ({
  runId: 'first',
  turn: `turn-${at}`,
  at,
  detector: { kind: 'check', id: 'tests' },
  outcome: 'failed',
  independent: true,
  ...changes
})
const review = (at: number, changes: Partial<PatternTask['looks'][number]> = {}) =>
  look(at, { detector: { kind: 'review', id: 'reviewer' }, outcome: 'passed', ...changes })

/** The signals of one pattern, one for each attempt. */
function find(pattern: string, changes: Partial<PatternTask>) {
  const attempts = changes.attempts ?? [attempt('first')]
  const signals = detectPatterns({
    attempts,
    looks: [],
    reviewedAt: [],
    deliveredAt: null,
    deliveryRunIds: new Set(attempts.map(({ runId }) => runId)),
    isSettled: true,
    ...changes
  })
  return signals.map((list) => list.find((signal) => signal.pattern.id === pattern))
}

describe('repeated failure', () => {
  it('is known at the second failure of the same check, in the run that had it', () => {
    const attempts = [attempt('first'), attempt('second', { startedAt: 210, endedAt: 300 })]
    const looks = [look(120), look(250, { runId: 'second' })]
    expect(find('repeated-failure', { attempts, looks })).toMatchObject([
      { presence: 'absent', actionableAt: null },
      { presence: 'present', actionableAt: 250, timeAfterMs: 50, costAfterMicros: null }
    ])
  })

  it('needs the same check to fail in another turn', () => {
    const other = look(130, { detector: { kind: 'check', id: 'types' } })
    const overlapping = look(131, { turn: 'turn-120' })
    expect(find('repeated-failure', { looks: [look(120), other, overlapping] })).toMatchObject([
      { presence: 'absent' }
    ])
    const later = look(140, { outcome: 'timed-out' })
    expect(find('repeated-failure', { looks: [look(120), later] })).toMatchObject([
      { presence: 'absent' }
    ])
  })
})

describe('restarted work', () => {
  it('is known when the second run starts, with all that run cost', () => {
    const attempts = [attempt('first'), attempt('second', { startedAt: 210, endedAt: 300 })]
    expect(find('restarted-work', { attempts })).toMatchObject([
      { presence: 'absent' },
      { presence: 'present', actionableAt: 210, costAfterMicros: 7, timeAfterMs: 90 }
    ])
  })
})

describe('no independent review', () => {
  const delivered = { deliveredAt: 190 }

  it('is known at the delivery, and a later or dependent pass doesn’t count', () => {
    const looks = [
      review(150, { independent: false }),
      review(195),
      review(140, { outcome: 'failed' })
    ]
    expect(find('no-independent-review', { ...delivered, looks })).toMatchObject([
      { presence: 'present', actionableAt: 190 }
    ])
  })

  it('is absent once a reviewer or a person had passed the work', () => {
    expect(find('no-independent-review', { ...delivered, looks: [review(150)] })).toMatchObject([
      { presence: 'absent' }
    ])
    expect(find('no-independent-review', { ...delivered, reviewedAt: [150] })).toMatchObject([
      { presence: 'absent' }
    ])
  })

  it('can’t tell while an earlier attempt is unread or the work may still be delivered', () => {
    const attempts = [
      attempt('first', { isRead: false }),
      attempt('second', { startedAt: 170, endedAt: 200 })
    ]
    expect(find('no-independent-review', { ...delivered, attempts })).toMatchObject([
      { presence: 'unknown' },
      { presence: 'unknown' }
    ])
    expect(find('no-independent-review', { isSettled: false })).toMatchObject([
      { presence: 'unknown' }
    ])
  })
})

describe('a person stepping in', () => {
  it('is known at the first decision', () => {
    const attempts = [attempt('first', { decidedAt: [180, 130] })]
    expect(find('person-stepped-in', { attempts })).toMatchObject([
      { presence: 'present', actionableAt: 130 }
    ])
  })
})

it('never calls a pattern absent in a run that wasn’t read completely', () => {
  const attempts = [attempt('first', { isRead: false })]
  for (const pattern of ['repeated-failure', 'no-independent-review', 'person-stepped-in']) {
    expect(find(pattern, { attempts }), pattern).toMatchObject([{ presence: 'unknown' }])
  }
})
