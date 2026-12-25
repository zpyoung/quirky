import { expect, it } from 'vitest'
import type { TrajectoryContext, TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import { costEvent, requestContext, usageBody } from './trace-cost-test-fixture'
import { repeatedReads } from './trace-repeated-reads'

type Content = NonNullable<TrajectoryContext['result']>
type Step = (sequence: number) => TrajectoryEvent

const content = (output: string, more: Partial<Content> = {}): Content => ({
  kind: 'read',
  output,
  source: 'app-lines-1-400',
  revision: 'content-1',
  characters: 4001,
  ...more
})

const ends =
  (result: Content | null, branch: string | null = null): Step =>
  (sequence) =>
    costEvent(
      sequence,
      {
        type: 'tool',
        phase: 'ended',
        call: `call-${sequence}`,
        name: result?.kind === 'recall' ? 'quirky_recall_output' : 'read',
        outcome: 'success',
        durationMs: 1
      },
      { branch },
      result ? { context: { version: 1, result } } : {}
    )

const sends =
  (...evicted: string[]): Step =>
  (sequence) =>
    costEvent(
      sequence,
      usageBody(sequence, [1, 1, 0, 0]),
      {},
      requestContext({ said: ['one'] }, undefined, evicted)
    )

const compacts: Step = (sequence) =>
  costEvent(sequence, {
    type: 'compaction',
    trigger: 'automatic',
    tokensBefore: 10,
    tokensAfter: 1,
    outcome: 'success'
  })

const found = (...steps: Step[]) => repeatedReads([steps.map((step, at) => step(at + 1))])

const FIRST = ends(content('out-1'))
const AGAIN = ends(content('out-2'))
const ONCE = { reads: 1, tokens: 1001, unknownSize: 0 }
const NEVER = { reads: 0, tokens: 0, unknownSize: 0 }
const SUMS = {
  avoidable: NEVER,
  revised: NEVER,
  afterCompaction: NEVER,
  afterEviction: NEVER,
  leftOut: NEVER,
  recalled: NEVER
}

it.each([
  ['the same text while the first copy was there', [FIRST, sends(), AGAIN, sends()], 'avoidable'],
  [
    'a file that had changed',
    [FIRST, sends(), ends(content('out-2', { revision: 'content-2' })), sends()],
    'revised'
  ],
  [
    'a copy that a compaction had removed',
    [FIRST, sends(), compacts, AGAIN, sends()],
    'afterCompaction'
  ],
  ['a copy that had been left out', [FIRST, sends('out-1'), AGAIN, sends()], 'afterEviction'],
  ['a repeat that was itself left out', [FIRST, sends(), AGAIN, sends('out-2')], 'leftOut']
] as const)('counts %s once, in its own sum', (_name, steps, sum) => {
  expect(found(...steps)).toEqual({ rule: 1, compared: 2, notRecorded: 0, ...SUMS, [sum]: ONCE })
})

it('calls nothing repeated for other lines, another branch or another conversation', () => {
  expect(
    found(
      FIRST,
      ends(content('out-2', { source: 'app-lines-1-3' })),
      ends(content('out-3'), 'branch-2')
    )
  ).toMatchObject({ compared: 3, ...SUMS })
  const [first, again] = [FIRST(1), AGAIN(2)]
  expect(repeatedReads([[first], [again]])).toMatchObject({ compared: 2, ...SUMS })
})

it('counts what was read back apart, and a read that says nothing as not recorded', () => {
  expect(
    found(
      FIRST,
      sends('out-1'),
      ends(
        content('out-1', {
          kind: 'recall',
          source: { unknown: 'named_by_output' },
          revision: { unknown: 'named_by_output' },
          characters: { unknown: 'redacted' }
        })
      ),
      ends(null)
    )
  ).toMatchObject({
    compared: 1,
    notRecorded: 1,
    ...SUMS,
    recalled: { reads: 1, tokens: 0, unknownSize: 1 }
  })
})
