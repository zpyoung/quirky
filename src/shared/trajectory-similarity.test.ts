import { describe, expect, it } from 'vitest'
import type { TrajectoryEvent } from '../packages/plugin-sdk/trajectory'
import {
  FIXTURE_SCOPE,
  checkEvent,
  editEvent,
  launchEvent,
  settlementEvent,
  toolPair,
  usageEvent,
  type FixtureScope
} from './trajectory-history-fixture'
import { findSimilarAttempts, type TrajectorySimilarAnswer } from './trajectory-similarity'

const scope = { project: FIXTURE_SCOPE.project, host: FIXTURE_SCOPE.host }

function okValue(
  answer: TrajectorySimilarAnswer
): Extract<TrajectorySimilarAnswer, { status: 'ok' }>['value'] {
  if (answer.status !== 'ok') {
    throw new Error(`expected ok, got ${JSON.stringify(answer)}`)
  }
  return answer.value
}

function verifiedAttempt(
  prefix: string,
  attempt: string,
  session = 'session-1'
): TrajectoryEvent[] {
  const at: FixtureScope = { run: 'run-1', attempt, session }
  return [
    launchEvent(`${prefix}-launch`, 1, at),
    usageEvent(`${prefix}-usage`, 2, at),
    ...toolPair(`${prefix}-bash`, 3, at, `${prefix}-call-1`, 'bash', 'failure'),
    editEvent(`${prefix}-edit`, 5, at, 'component-a'),
    checkEvent(`${prefix}-check`, 6, at, 'passed'),
    settlementEvent(`${prefix}-settled`, 7, at, 'success')
  ]
}

function retryAttempt(prefix: string, attempt: string): TrajectoryEvent[] {
  const at: FixtureScope = { run: 'run-1', attempt }
  return [
    launchEvent(`${prefix}-launch`, 1, at),
    usageEvent(`${prefix}-usage`, 2, at),
    ...toolPair(`${prefix}-bash1`, 3, at, `${prefix}-call-1`, 'bash', 'failure'),
    ...toolPair(`${prefix}-bash2`, 5, at, `${prefix}-call-2`, 'bash', 'failure'),
    settlementEvent(`${prefix}-settled`, 7, at, 'failure')
  ]
}

function stalePassAttempt(prefix: string, attempt: string): TrajectoryEvent[] {
  const at: FixtureScope = { run: 'run-1', attempt }
  return [
    launchEvent(`${prefix}-launch`, 1, at),
    usageEvent(`${prefix}-usage`, 2, at),
    checkEvent(`${prefix}-check`, 3, at, 'passed'),
    ...toolPair(`${prefix}-bash`, 4, at, `${prefix}-call-1`, 'bash', 'failure'),
    settlementEvent(`${prefix}-settled`, 7, at, 'failure')
  ]
}

function unrelatedAttempt(prefix: string, attempt: string): TrajectoryEvent[] {
  const at: FixtureScope = { run: 'run-1', attempt }
  return [
    launchEvent(`${prefix}-launch`, 1, at),
    usageEvent(`${prefix}-usage`, 2, at),
    ...toolPair(`${prefix}-read`, 3, at, `${prefix}-call-1`, 'read', 'success'),
    checkEvent(`${prefix}-check`, 6, at, 'passed'),
    settlementEvent(`${prefix}-settled`, 7, at, 'success')
  ]
}

function failedInterventionAttempt(prefix: string, attempt: string): TrajectoryEvent[] {
  const at: FixtureScope = { run: 'run-1', attempt }
  return [
    launchEvent(`${prefix}-launch`, 1, at),
    usageEvent(`${prefix}-usage`, 2, at),
    ...toolPair(`${prefix}-bash`, 3, at, `${prefix}-call-1`, 'bash', 'failure'),
    editEvent(`${prefix}-edit`, 5, at, 'component-a'),
    checkEvent(`${prefix}-check`, 6, at, 'failed'),
    settlementEvent(`${prefix}-settled`, 7, at, 'failure')
  ]
}

function confoundedAttempt(prefix: string, attempt: string): TrajectoryEvent[] {
  const at: FixtureScope = { run: 'run-1', attempt }
  return [
    launchEvent(`${prefix}-launch`, 1, at),
    ...toolPair(`${prefix}-bash`, 2, at, `${prefix}-call-1`, 'bash', 'failure'),
    usageEvent(`${prefix}-usage-a`, 4, at, { modelId: 'model-a' }),
    editEvent(`${prefix}-edit`, 5, at, 'component-a'),
    usageEvent(`${prefix}-usage-b`, 6, at, { modelId: 'model-b' }),
    checkEvent(`${prefix}-check`, 7, at, 'passed'),
    settlementEvent(`${prefix}-settled`, 8, at, 'success')
  ]
}

describe('findSimilarAttempts', () => {
  it('ranks a verified recovery above a retry, a stale pass and an unrelated success', () => {
    const events = [
      ...retryAttempt('r', 'attempt-retry'),
      ...unrelatedAttempt('u', 'attempt-unrelated'),
      ...stalePassAttempt('s', 'attempt-stale'),
      ...verifiedAttempt('v', 'attempt-verified')
    ]
    const found = okValue(findSimilarAttempts(events, scope, { failureTool: 'bash' }))
    expect(found.matches[0]?.ref.attempt).toBe('attempt-verified')
    expect(found.matches[0]?.recovery).toBe('verified')
    const order = found.matches.map((match) => match.ref.attempt)
    expect(order.indexOf('attempt-retry')).toBeLessThan(order.indexOf('attempt-unrelated'))
    expect(order.indexOf('attempt-stale')).toBeLessThan(order.indexOf('attempt-unrelated'))
  })

  it('preserves a failed intervention as a contradictory case', () => {
    const events = [...failedInterventionAttempt('f', 'attempt-failed')]
    const found = okValue(findSimilarAttempts(events, scope, { failureTool: 'bash' }))
    expect(found.matches).toHaveLength(1)
    expect(found.matches[0]?.recovery).toBe('failed-intervention')
    expect(found.matches[0]?.explanations.join(' ')).toContain('same approach failed')
  })

  it('returns insufficient evidence instead of a recommendation when nothing is verified', () => {
    const events = [
      ...failedInterventionAttempt('f', 'attempt-failed'),
      ...retryAttempt('r', 'attempt-retry')
    ]
    const found = okValue(
      findSimilarAttempts(events, scope, { failureTool: 'bash', requireVerified: true })
    )
    expect(found.matches).toEqual([])
    expect(found.insufficientEvidence).toBe(true)
    expect(found.searchedAttempts).toBe(2)
    expect(found.eligibleAttempts).toBe(2)
  })

  it('does not label a model-confounded recovery as verified', () => {
    const events = [...confoundedAttempt('c', 'attempt-confounded')]
    const found = okValue(findSimilarAttempts(events, scope, { failureTool: 'bash' }))
    expect(found.matches[0]?.recovery).toBe('confounded')
    const verifiedOnly = okValue(
      findSimilarAttempts(events, scope, { failureTool: 'bash', requireVerified: true })
    )
    expect(verifiedOnly.matches).toEqual([])
    expect(verifiedOnly.insufficientEvidence).toBe(true)
  })

  it('excludes the current session and other projects and folds duplicate restarts', () => {
    const otherProject: FixtureScope = {
      run: 'run-1',
      attempt: 'attempt-foreign',
      project: 'other-project'
    }
    const events = [
      ...verifiedAttempt('v1', 'attempt-verified', 'session-current'),
      ...verifiedAttempt('v2', 'attempt-restart'),
      launchEvent('x-launch', 1, otherProject),
      ...toolPair('x-bash', 2, otherProject, 'x-call', 'bash', 'failure')
    ]
    const found = okValue(
      findSimilarAttempts(events, scope, {
        failureTool: 'bash',
        excludeSessions: ['session-current']
      })
    )
    expect(found.searchedAttempts).toBe(2)
    expect(found.eligibleAttempts).toBe(1)
    expect(found.matches.map((match) => match.ref.attempt)).toEqual(['attempt-restart'])
    const duplicate = okValue(
      findSimilarAttempts(
        [...verifiedAttempt('d1', 'attempt-one'), ...verifiedAttempt('d2', 'attempt-two')],
        scope,
        { failureTool: 'bash' }
      )
    )
    expect(duplicate.dedupedAttempts).toBe(1)
    expect(duplicate.matches).toHaveLength(1)
  })

  it('rejects malformed filters as unavailable', () => {
    const rejected = findSimilarAttempts([], scope, { failureTool: 'bash; rm -rf' })
    expect(rejected.status).toBe('unavailable')
    if (rejected.status === 'unavailable') {
      expect(rejected.reason).toBe('invalid_filter')
    }
  })
})
