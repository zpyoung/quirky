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

describe('poor context', () => {
  it('is known when a look fails on one input and the same detector later passes on another', () => {
    const looks = [
      look(120, { input: 'work-a' }),
      look(150, { outcome: 'passed', input: 'work-b' })
    ]
    expect(find('poor-context', { looks })).toMatchObject([
      { presence: 'present', actionableAt: 150 }
    ])
  })

  it('never treats a missing input record as evidence, in either direction', () => {
    const blindThenRecorded = [
      look(120, { input: null }),
      look(150, { outcome: 'passed', input: 'work-b' })
    ]
    expect(find('poor-context', { looks: blindThenRecorded })).toMatchObject([
      { presence: 'unknown' }
    ])
    const sameInput = [
      look(120, { input: 'work-a' }),
      look(150, { outcome: 'passed', input: 'work-a' })
    ]
    expect(find('poor-context', { looks: sameInput })).toMatchObject([{ presence: 'absent' }])
  })
})

describe('wrong parallelism', () => {
  it('is known when independent reviewers judge the same input and disagree', () => {
    const looks = [
      review(120, { turn: 'shared', input: 'work-a' }),
      review(130, {
        turn: 'shared',
        outcome: 'failed',
        input: 'work-a',
        detector: { kind: 'review', id: 'other' }
      })
    ]
    expect(find('wrong-parallelism', { looks })).toMatchObject([
      { presence: 'present', actionableAt: 130 }
    ])
  })

  it('never counts healthy disagreement on different inputs, and stays unknown on missing input', () => {
    const differentWork = [
      review(120, { turn: 'shared', input: 'work-a' }),
      review(130, {
        turn: 'shared',
        outcome: 'failed',
        input: 'work-b',
        detector: { kind: 'review', id: 'other' }
      })
    ]
    expect(find('wrong-parallelism', { looks: differentWork })).toMatchObject([
      { presence: 'absent' }
    ])
    const unrecorded = [
      review(120, { turn: 'shared', input: 'work-a' }),
      review(130, { turn: 'shared', outcome: 'failed', input: null })
    ]
    expect(find('wrong-parallelism', { looks: unrecorded })).toMatchObject([
      { presence: 'unknown' }
    ])
    const agreeing = [
      review(120, { turn: 'shared', input: 'work-a' }),
      review(130, { turn: 'shared', input: 'work-a' })
    ]
    expect(find('wrong-parallelism', { looks: agreeing })).toMatchObject([{ presence: 'absent' }])
  })
})

describe('escaped defects', () => {
  it('is known at a failed delivery look or a problem after delivery', () => {
    const looks = [look(250, { detector: { kind: 'delivery', id: 'trouble' } })]
    expect(find('escaped-defects', { looks, deliveredAt: 190 })).toMatchObject([
      { presence: 'present', actionableAt: 250 }
    ])
    expect(find('escaped-defects', { deliveredAt: 190, problemAt: 260 })).toMatchObject([
      { presence: 'present', actionableAt: 260 }
    ])
  })

  it('is absent once settled without one, and unknown while the window is open', () => {
    expect(find('escaped-defects', { deliveredAt: 190 })).toMatchObject([{ presence: 'absent' }])
    expect(find('escaped-defects', { deliveredAt: 190, isSettled: false })).toMatchObject([
      { presence: 'unknown' }
    ])
    expect(find('escaped-defects', { deliveredAt: 190, problemAt: 150 })).toMatchObject([
      { presence: 'absent' }
    ])
  })
})

describe('overridden gates', () => {
  it('is known at the first override in the run', () => {
    expect(
      find('overridden-gates', {
        overridden: [
          { runId: 'first', at: 160 },
          { runId: 'first', at: 150 }
        ]
      })
    ).toMatchObject([{ presence: 'present', actionableAt: 150 }])
    expect(find('overridden-gates', { overridden: [] })).toMatchObject([{ presence: 'absent' }])
  })
})

describe('redundant stages', () => {
  it('is known at a finished stage no look belonged to', () => {
    const quiet = { quietStages: [{ runId: 'first', at: 180 }], finishedStageRuns: ['first'] }
    expect(find('redundant-stages', quiet)).toMatchObject([
      { presence: 'present', actionableAt: 180 }
    ])
    expect(find('redundant-stages', { finishedStageRuns: ['first'] })).toMatchObject([
      { presence: 'absent' }
    ])
    expect(find('redundant-stages', {})).toMatchObject([{ presence: 'unknown' }])
  })
})

describe('human rework', () => {
  const attempts = [attempt('first'), attempt('second', { startedAt: 210, endedAt: 300 })]

  it('is known at the second attempt when recorded human time meets a recorded problem', () => {
    expect(find('human-rework', { attempts, humanMs: 600_000, problemAt: 260 })).toMatchObject([
      { presence: 'absent' },
      { presence: 'present', actionableAt: 210 }
    ])
  })

  it('never counts routine human time: success, a single attempt, or an open window', () => {
    // A settled task with no problem: the human time was routine review, not rework.
    expect(find('human-rework', { attempts, humanMs: 600_000 })).toMatchObject([
      { presence: 'absent' },
      { presence: 'absent' }
    ])
    // One attempt: human time inside it cannot be told from ordinary work.
    expect(find('human-rework', { humanMs: 600_000 })).toMatchObject([{ presence: 'unknown' }])
    // Restarted, human time recorded, but whether it ended in a problem is not settled yet.
    expect(find('human-rework', { attempts, humanMs: 600_000, isSettled: false })).toMatchObject([
      { presence: 'unknown' },
      { presence: 'unknown' }
    ])
  })

  it('is absent with no recorded human time, and unknown when none was recorded at all', () => {
    expect(find('human-rework', { attempts, humanMs: 0, problemAt: 260 })).toMatchObject([
      { presence: 'absent' },
      { presence: 'absent' }
    ])
    expect(find('human-rework', { attempts, humanMs: null })).toMatchObject([
      { presence: 'unknown' },
      { presence: 'unknown' }
    ])
  })
})

it('never calls a pattern absent in a run that wasn’t read completely', () => {
  const attempts = [attempt('first', { isRead: false })]
  for (const pattern of [
    'repeated-failure',
    'no-independent-review',
    'person-stepped-in',
    'poor-context',
    'wrong-parallelism',
    'escaped-defects',
    'overridden-gates',
    'redundant-stages',
    'human-rework',
    'wasted-review-rounds',
    'pr-failure-risk'
  ]) {
    expect(find(pattern, { attempts }), pattern).toMatchObject([{ presence: 'unknown' }])
  }
})

describe('wasted review rounds', () => {
  const failedReview = (at: number, changes: Partial<PatternTask['looks'][number]> = {}) =>
    review(at, { outcome: 'failed', input: 'work-a', turn: `round-${at}`, ...changes })

  it('is known when a review fails again on the same input in a later round', () => {
    const looks = [failedReview(120), failedReview(150)]
    expect(find('wasted-review-rounds', { looks })).toMatchObject([
      { presence: 'present', actionableAt: 150 }
    ])
  })

  it('does not count a changed input, a pass between, or another reviewer', () => {
    const changed = [failedReview(120), failedReview(150, { input: 'work-b' })]
    expect(find('wasted-review-rounds', { looks: changed })).toMatchObject([{ presence: 'absent' }])
    const passedBetween = [
      failedReview(120),
      review(135, { input: 'work-a', turn: 'round-135' }),
      failedReview(150)
    ]
    expect(find('wasted-review-rounds', { looks: passedBetween })).toMatchObject([
      { presence: 'absent' }
    ])
    const otherReviewer = [
      failedReview(120),
      failedReview(150, { detector: { kind: 'review', id: 'second-reviewer' } })
    ]
    expect(find('wasted-review-rounds', { looks: otherReviewer })).toMatchObject([
      { presence: 'absent' }
    ])
  })

  it('stays unknown while a failed review has no recorded input', () => {
    const looks = [failedReview(120, { input: null })]
    expect(find('wasted-review-rounds', { looks })).toMatchObject([{ presence: 'unknown' }])
  })
})

describe('pull request failure risk', () => {
  const delivered = { deliveredAt: 190 }

  it('is known at delivery when the last look on the delivered work failed', () => {
    const looks = [look(150, { input: 'work-a' })]
    expect(find('pr-failure-risk', { ...delivered, looks })).toMatchObject([
      { presence: 'present', actionableAt: 190 }
    ])
  })

  it('is absent once the same work passed the same look before delivery', () => {
    const looks = [
      look(150, { input: 'work-a' }),
      look(170, { outcome: 'passed', input: 'work-a' })
    ]
    expect(find('pr-failure-risk', { ...delivered, looks })).toMatchObject([{ presence: 'absent' }])
    expect(find('pr-failure-risk', { ...delivered, looks: [review(150)] })).toMatchObject([
      { presence: 'absent' }
    ])
  })

  it('is not cleared by a pass on different work', () => {
    const looks = [
      look(150, { input: 'work-a' }),
      look(170, { outcome: 'passed', input: 'work-b' })
    ]
    expect(find('pr-failure-risk', { ...delivered, looks })).toMatchObject([
      { presence: 'present', actionableAt: 190 }
    ])
  })

  it('cannot tell while the work may still be delivered or an earlier attempt is unread', () => {
    expect(find('pr-failure-risk', { isSettled: false })).toMatchObject([{ presence: 'unknown' }])
    const attempts = [
      attempt('first', { isRead: false }),
      attempt('second', { startedAt: 170, endedAt: 200 })
    ]
    const looks = [look(180, { runId: 'second', input: 'work-a' })]
    expect(find('pr-failure-risk', { attempts, ...delivered, looks })).toMatchObject([
      { presence: 'unknown' },
      { presence: 'unknown' }
    ])
  })
})
