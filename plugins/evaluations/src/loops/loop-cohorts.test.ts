import { expect, it } from 'vitest'
import { compareLoops } from './loop-cohorts'
import type { JudgedLoop, LoopOutcome } from './loop-outcomes'
import { judgedLoop } from './loop-scenario.fixture'
import type { LoopSummary } from './loop-record'

const FAILED: LoopOutcome = { state: 'failed', from: 'issue', reason: 'reverted' }
const UNKNOWN: LoopOutcome = { state: 'unknown', from: 'loop', reason: 'issue_not_linked' }

type Change = (before: LoopSummary) => LoopSummary
const withPolicy =
  (changes: Partial<LoopSummary['policy']>): Change =>
  (before) => ({ ...before, policy: { ...before.policy, ...changes } })
const withTotal =
  (changes: Partial<LoopSummary['total']>): Change =>
  (before) => ({ ...before, total: { ...before.total, ...changes } })

const many = (
  count: number,
  name: string,
  changes: Parameters<typeof judgedLoop>[1] = {},
  summary?: Change
): JudgedLoop[] =>
  Array.from({ length: count }, (_, index) => judgedLoop(`${name}-${index}`, changes, summary))
const continues = withPolicy({ sessionPolicy: 'continue' })
const only = (loops: JudgedLoop[]) => {
  const { groups } = compareLoops(loops)
  expect(groups).toHaveLength(1)
  return groups[0]
}

it('compares nothing until each policy has 20 loops', () => {
  const almost = [...many(20, 'fresh'), ...many(19, 'same', { outcome: FAILED }, continues)]
  expect(only(almost).state).toBe('too-few')
  const enough = [...almost, ...many(1, 'last', { outcome: FAILED }, continues)]
  expect(only(enough)).toMatchObject({ state: 'ahead', ahead: { sessionPolicy: 'fresh' } })
})

it('keeps loops with a critic apart from those without', () => {
  const critic = withPolicy({
    agents: {
      exploration: 'keep-going',
      takesTurns: false,
      critic: { agent: 'claude', model: 'opus' }
    }
  })
  // explicitly no critic: agents is known and critic is null, unlike an older record's unknown
  const plain = withPolicy({
    agents: { exploration: 'keep-going', takesTurns: false, critic: null }
  })
  const group = only([...many(20, 'plain', {}, plain), ...many(20, 'critic', {}, critic)])
  expect(group.policies).toHaveLength(2)
  expect(group.policies.every(({ policy }) => policy.agents !== null)).toBe(true)
  expect(group.policies.map(({ policy }) => policy.agents?.critic?.agent ?? null)).toEqual(
    expect.arrayContaining(['claude', null])
  )
  expect(judgedLoop('legacy').summary?.policy.agents).toBeNull()
  expect(group.state).toBe('no-clear-difference')
})

it('needs 80% known outcomes, and never counts an unknown one as a pass or a failure', () => {
  const failed = many(20, 'same', { outcome: FAILED }, continues)
  const group = only([...many(15, 'fresh'), ...many(5, 'dark', { outcome: UNKNOWN }), ...failed])
  expect(group.state).toBe('too-few')
  expect(group.policies.find(({ policy }) => policy.sessionPolicy === 'fresh')).toMatchObject({
    loops: 20,
    confirmed: 15,
    failed: 0,
    unknown: 5,
    isEnough: false
  })
})

it('calls nothing better while the unknown outcomes could undo it', () => {
  const same = [
    ...many(26, 'same', {}, continues),
    ...many(14, 'broken', { outcome: FAILED }, continues)
  ]
  expect(only([...many(40, 'fresh'), ...same]).state).toBe('ahead')
  const dark = [...many(33, 'fresh'), ...many(7, 'dark', { outcome: UNKNOWN })]
  expect(only([...dark, ...same]).state).toBe('no-clear-difference')
  const sameDark = [
    ...many(26, 'same', {}, continues),
    ...many(6, 'broken', { outcome: FAILED }, continues),
    ...many(8, 'dark', { outcome: UNKNOWN }, continues)
  ]
  expect(only([...many(40, 'fresh'), ...sameDark]).state).toBe('no-clear-difference')
})

it('names no policy on a difference that the plugin’s other comparisons would call unclear', () => {
  const same = (confirmed: number) => [
    ...many(confirmed, 'same', {}, continues),
    ...many(20 - confirmed, 'broken', { outcome: FAILED }, continues)
  ]
  expect(only([...many(20, 'fresh'), ...same(13)]).state).toBe('no-clear-difference')
  expect(only([...many(20, 'fresh'), ...same(5)]).state).toBe('ahead')
})

it('counts loops without a class of work against the policy they used', () => {
  const failed = many(20, 'same', { outcome: FAILED }, continues)
  const unlinked = many(10, 'dark', { outcome: UNKNOWN, taskClass: null, risk: null })
  const result = compareLoops([...many(20, 'fresh'), ...unlinked, ...failed])
  expect(result.leftOut).toEqual([{ code: 'work_unclassified', count: 10 }])
  expect(result.groups[0].state).toBe('too-few')
})

it('counts loops it leaves out against the policy they used, so dropped failures can’t flatter it', () => {
  const failed = many(20, 'same', { outcome: FAILED }, continues)
  const stateOf = (left: JudgedLoop[]) =>
    compareLoops([...many(20, 'fresh'), ...failed, ...left]).groups.map(({ state }) => state)
  const open: Change = (before) => ({ ...before, state: 'open' })
  expect(stateOf([])).toEqual(['ahead'])
  expect(stateOf(many(10, 'edited', {}, withPolicy({ edited: true })))).toEqual(['too-few'])
  expect(stateOf(many(10, 'open', {}, open))).toEqual(['too-few'])
  // these say nothing about this kind of work, or aren't work at all
  expect(stateOf(many(10, 'else', { risk: 'high' }, open))).toEqual(['ahead'])
  const replayed: Change = (before) => ({ ...before, purpose: 'replay' })
  expect(stateOf(many(10, 'replay', {}, replayed))).toEqual(['ahead'])
})

it('never puts loops with another goal, agent, model, kind of work or risk side by side', () => {
  const other = [
    many(1, 'risk', { risk: 'high' }),
    many(1, 'task', { taskClass: 'feature' }),
    many(1, 'goal', {}, (before) => ({
      ...before,
      objective: { ...before.objective, class: 'improve' }
    })),
    many(1, 'model', {}, (before) => ({
      ...before,
      roles: { ...before.roles, worker: { agent: 'claude', model: 'model-b' } }
    })),
    many(1, 'agent', {}, (before) => ({
      ...before,
      roles: { ...before.roles, worker: { agent: 'codex', model: 'model-a' } }
    }))
  ].flat()
  const { groups } = compareLoops([...many(2, 'fresh'), ...other])
  expect(groups.map(({ policies }) => policies[0].loops)).toEqual([2, 1, 1, 1, 1, 1])
})

it('says which loops it left out and why', () => {
  const { groups, leftOut } = compareLoops([
    judgedLoop('open', {}, (before) => ({ ...before, state: 'open' })),
    { ...judgedLoop('never-read'), summary: null, isUnreadable: true },
    judgedLoop('replayed', {}, (before) => ({ ...before, purpose: 'replay' })),
    judgedLoop('edited', {}, withPolicy({ edited: true })),
    judgedLoop('no-model', {}, (before) => ({
      ...before,
      roles: { ...before.roles, worker: { agent: 'claude', model: null } }
    }))
  ])
  expect(groups).toEqual([])
  expect(Object.fromEntries(leftOut.map(({ code, count }) => [code, count]))).toEqual({
    loop_open: 1,
    loop_unreadable: 1,
    loop_not_live: 1,
    policy_edited: 1,
    model_unknown: 1
  })
})

it('leaves unknown, partial and typed-in costs out of the median, and counts them', () => {
  const cost = (micros: number | null, quality: 'reported' | 'partial' | 'unavailable') =>
    withTotal({ cost: { micros, quality } })
  const [{ cost: measured, activeMs }] = only([
    judgedLoop('a', {}, cost(1_000_000, 'reported')),
    judgedLoop('b', {}, cost(3_000_000, 'reported')),
    judgedLoop('c', {}, cost(null, 'unavailable')),
    judgedLoop('d', {}, cost(9_000_000, 'partial')),
    judgedLoop('e', {}, withTotal({ assumedMicros: 5, activeMs: null }))
  ]).policies
  expect(measured).toEqual({ median: 2_000_000, missing: 3 })
  expect(activeMs).toEqual({ median: 3_600_000, missing: 1 })
})

it('takes the session setting as unused while a handoff policy is set', () => {
  const clean = many(1, 'clean', {}, withPolicy({ handoff: 'clean' }))
  const also = many(1, 'also', {}, withPolicy({ handoff: 'clean', sessionPolicy: 'continue' }))
  expect(only([...clean, ...also]).policies).toHaveLength(1)
})
