import { describe, expect, it } from 'vitest'
import type { PoolMemberEligibility } from './loop-agent-eligibility'
import type { LoopAgentStep } from './loop-agent-plan'
import {
  chooseLoopStrategy,
  startsFreshEachTime,
  type LoopStrategyInput
} from './loop-strategy-decision'

const READY: PoolMemberEligibility = { eligible: true, notes: [] }
const LIMITED: PoolMemberEligibility = { eligible: false, reasons: ['usage-limit'] }
const MODEL_REFUSED: PoolMemberEligibility = {
  eligible: false,
  reasons: ['model-not-accepted']
}

const step = (step: LoopAgentStep, from: string, to: string, failed = false) => ({
  step,
  from,
  to,
  failed
})
const MAIN_TRIED = [step('reset', 'main', 'main'), step('new-approach', 'main', 'main')]

function input(change: Partial<LoopStrategyInput> = {}): LoopStrategyInput {
  return {
    plan: { exploration: 'other-agents', maxChanges: 20 },
    startsFresh: false,
    trigger: { kind: 'stalled' },
    current: 'main',
    members: ['main', 'a', 'b'].map((id) => ({ id, eligibility: READY })),
    changesUsed: 0,
    tried: [],
    iterationsLeft: null,
    resetsLeft: null,
    ...change
  }
}

const scheduled = (settledSinceRotation: number, change: Partial<LoopStrategyInput> = {}) =>
  chooseLoopStrategy(
    input({
      plan: { exploration: 'keep-going', rotateEvery: 2, maxChanges: 20 },
      trigger: { kind: 'scheduled', settledSinceRotation },
      ...change
    })
  )

const summary = (decision: ReturnType<typeof chooseLoopStrategy>) =>
  decision.kind === 'change'
    ? `${decision.step} ${decision.to}`
    : decision.kind === 'pause'
      ? decision.detail
      : `keep: ${decision.reason}`

/** Stalls again and again without a gain, taking each step the loop would take. */
function stallUntilPause(start: LoopStrategyInput): { taken: string[]; paused: string } {
  const taken: string[] = []
  let state = start
  for (;;) {
    const decision = chooseLoopStrategy(state)
    if (decision.kind !== 'change') {
      return { taken, paused: summary(decision) }
    }
    taken.push(summary(decision))
    if (taken.length > 100) {
      throw new Error('the loop never paused')
    }
    state = {
      ...state,
      current: decision.to,
      changesUsed: state.changesUsed + 1,
      tried: [...state.tried, step(decision.step, state.current, decision.to)]
    }
  }
}

describe('chooseLoopStrategy when progress stalls', () => {
  it('leaves the pause alone unless the person chose another level', () => {
    const plan = { exploration: 'keep-going', maxChanges: 20 } as const
    expect(summary(chooseLoopStrategy(input({ plan })))).toBe('keep: level')
  })

  it('climbs the whole ladder for each agent, then asks the person', () => {
    expect(stallUntilPause(input())).toEqual({
      taken: [
        'reset main',
        'new-approach main',
        'rotate a',
        'reset a',
        'new-approach a',
        'rotate b',
        'reset b',
        'new-approach b'
      ],
      paused: 'approaches-tried'
    })
  })

  it('never brings in another agent below the last level', () => {
    const plan = { exploration: 'new-approach', maxChanges: 20 } as const
    expect(stallUntilPause(input({ plan }))).toEqual({
      taken: ['reset main', 'new-approach main'],
      paused: 'approaches-tried'
    })
  })

  it('stops at the change limit, wherever the ladder is', () => {
    for (const maxChanges of [1, 3, 5]) {
      const plan = { exploration: 'other-agents', maxChanges } as const
      const { taken, paused } = stallUntilPause(input({ plan }))
      expect(taken).toHaveLength(maxChanges)
      expect(paused).toBe('changes-used-up')
    }
  })

  it.each<[string, Partial<LoopStrategyInput>]>([
    ['every iteration already starts fresh', { startsFresh: true }],
    ['no resets are left', { resetsLeft: 0 }],
    ['a reset already failed', { tried: [step('reset', 'main', 'main', true)] }]
  ])('asks for a new approach when %s', (_name, change) => {
    expect(summary(chooseLoopStrategy(input(change)))).toBe('new-approach main')
  })

  it('does not hand over with too few iterations left to show a gain', () => {
    const decide = (iterationsLeft: number) =>
      summary(chooseLoopStrategy(input({ tried: MAIN_TRIED, iterationsLeft })))
    expect(decide(2)).toBe('approaches-tried')
    expect(decide(3)).toBe('rotate a')
  })

  it('passes over an agent that cannot work or would not start, and says why', () => {
    const decision = chooseLoopStrategy(
      input({
        members: [
          { id: 'main', eligibility: READY },
          { id: 'a', eligibility: LIMITED },
          { id: 'b', eligibility: READY },
          { id: 'c', eligibility: READY }
        ],
        tried: [...MAIN_TRIED, step('rotate', 'main', 'b', true)]
      })
    )
    expect(decision).toMatchObject({ kind: 'change', step: 'rotate', to: 'c' })
    expect(decision.kind === 'change' && decision.skipped).toEqual([
      { step: 'reset', member: 'main', reason: 'already-tried' },
      { step: 'new-approach', member: 'main', reason: 'already-tried' },
      { step: 'rotate', member: 'a', reason: 'usage-limit' },
      { step: 'rotate', member: 'b', reason: 'already-tried' }
    ])
  })

  it('blames the agents only when one of them could have been next', () => {
    const members = [
      { id: 'main', eligibility: READY },
      { id: 'a', eligibility: LIMITED }
    ]
    expect(summary(chooseLoopStrategy(input({ members, tried: MAIN_TRIED })))).toBe(
      'no-eligible-agent'
    )
    // it had its turn before it hit its limit
    const tried = [
      ...MAIN_TRIED,
      step('rotate', 'main', 'a'),
      step('reset', 'a', 'a'),
      step('new-approach', 'a', 'a')
    ]
    expect(summary(chooseLoopStrategy(input({ members, tried, current: 'a' })))).toBe(
      'approaches-tried'
    )
  })

  it('still finds the next agent after the current one was removed from the pool', () => {
    expect(
      summary(
        chooseLoopStrategy(
          input({
            current: 'gone',
            tried: [step('reset', 'gone', 'gone'), step('new-approach', 'gone', 'gone')]
          })
        )
      )
    ).toBe('rotate main')
  })
})

describe('chooseLoopStrategy for a fixed rotation', () => {
  it('goes round in list order and passes over an agent at its limit', () => {
    const turns: string[] = []
    let current = 'main'
    for (let turn = 0; turn < 6; turn += 1) {
      const decision = scheduled(2, {
        current,
        members: ['main', 'a', 'b'].map((id) => ({
          id,
          eligibility: id === 'a' && turn >= 3 ? LIMITED : READY
        }))
      })
      current = decision.kind === 'change' ? decision.to : current
      turns.push(current)
    }
    expect(turns).toEqual(['a', 'b', 'main', 'b', 'main', 'b'])
  })

  it('waits for its turn', () => {
    expect(summary(scheduled(1))).toBe('keep: not-due')
  })

  it('goes on with the same agent once it may not start another session', () => {
    expect(summary(scheduled(2, { changesUsed: 20 }))).toBe('keep: changes-used-up')
    expect(summary(scheduled(2, { resetsLeft: 0 }))).toBe('keep: reset-limit')
  })

  it('pauses rather than break the rotation the person asked for', () => {
    const members = [
      { id: 'main', eligibility: READY },
      { id: 'a', eligibility: LIMITED }
    ]
    expect(summary(scheduled(2, { members }))).toBe('no-eligible-agent')
  })

  it('pauses and names a missing model when nobody else can take the turn', () => {
    const members = [
      { id: 'main', eligibility: READY },
      { id: 'a', eligibility: MODEL_REFUSED }
    ]

    expect(scheduled(2, { members })).toEqual({
      kind: 'pause',
      detail: 'no-eligible-agent',
      skipped: [{ step: 'rotate', member: 'a', reason: 'model-not-accepted' }]
    })
  })
})

describe('startsFreshEachTime', () => {
  it.each([
    ['continue', false],
    ['adaptive', true],
    ['handoff', true],
    ['evidence-only', true],
    ['clean', true]
  ] as const)('goes by a %s handoff, whatever the session setting says', (policy, expected) => {
    for (const sessionPolicy of ['fresh', 'continue'] as const) {
      expect(startsFreshEachTime({ sessionPolicy, handoff: { version: 1, policy } })).toBe(expected)
    }
  })

  it('keeps the session of an adaptive handoff until a person agrees to end it', () => {
    const handoff = { version: 1, policy: 'adaptive' } as const
    expect(startsFreshEachTime({ sessionPolicy: 'fresh', handoff, resetApproval: 'ask' })).toBe(
      false
    )
  })

  it('goes by the session setting of a loop without a handoff', () => {
    expect(startsFreshEachTime({ sessionPolicy: 'fresh' })).toBe(true)
    expect(startsFreshEachTime({ sessionPolicy: 'continue' })).toBe(false)
  })
})
