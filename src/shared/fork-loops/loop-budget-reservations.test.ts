import { describe, expect, it } from 'vitest'
import {
  emptyBudget,
  foldBudget,
  summarizeBudget,
  type BudgetEvent,
  type BudgetOutcome,
  type BudgetState
} from '../../packages/plugin-sdk/budget-reservations'
import { BUDGET_FIXTURES } from '../../packages/plugin-sdk/budget-reservations-fixtures'

type Fold = (state: BudgetState, event: BudgetEvent) => ReturnType<typeof foldBudget>

function replay(events: BudgetEvent[], fold: Fold = foldBudget) {
  let state = emptyBudget()
  const outcomes: BudgetOutcome[] = []
  for (const event of events) {
    const result = fold(state, event)
    state = result.state
    outcomes.push(result.outcome)
  }
  return { state, outcomes }
}

describe('budget reservation fixtures', () => {
  it.each(BUDGET_FIXTURES)('$name', ({ steps, summary }) => {
    const { state, outcomes } = replay(steps.map(({ event }) => event))
    expect(outcomes).toEqual(steps.map(({ outcome }) => outcome))
    expect(summarizeBudget(state, 'loop')).toMatchObject(summary)
  })

  it.each(BUDGET_FIXTURES)(
    'charges each step once when it is delivered twice: $name',
    ({ steps }) => {
      const events = steps.map(({ event }) => event)
      const twice: Fold = (state, event) => {
        const first = foldBudget(state, event)
        return { state: foldBudget(first.state, event).state, outcome: first.outcome }
      }
      expect(replay(events, twice).state).toEqual(replay(events).state)
    }
  )

  it.each(BUDGET_FIXTURES)('continues from stored state: $name', ({ steps }) => {
    const events = steps.map(({ event }) => event)
    const reopened: Fold = (state, event) => foldBudget(JSON.parse(JSON.stringify(state)), event)
    expect(replay(events, reopened)).toEqual(replay(events))
  })

  it('records every changed limit once, with its old value and source, and nothing refused', () => {
    const [limitDown, limitUp, stale] = [
      { grantId: 'down', from: 100, to: 60 },
      { grantId: 'up', from: 60, to: 200 },
      { grantId: 'stale', from: 100, to: 500 }
    ].map(({ grantId, from, to }): BudgetEvent => ({
      type: 'grant',
      kind: 'limit',
      allowanceId: 'loop',
      dimension: 'costMicros',
      via: 'avatar',
      now: 7,
      grantId,
      from,
      to
    }))
    const { state } = replay([
      {
        type: 'open',
        allowance: { id: 'loop', parentId: null, state: 'open', limits: { costMicros: 100 } }
      },
      limitDown,
      limitUp,
      limitUp,
      stale
    ])
    expect(state.grants).toEqual([
      expect.objectContaining({ grantId: 'down', from: 100, to: 60, via: 'avatar', at: 7 }),
      expect.objectContaining({ grantId: 'up', from: 60, to: 200, via: 'avatar', at: 7 })
    ])
    expect(summarizeBudget(state, 'loop')?.limitMicros).toBe(200)
  })
})
