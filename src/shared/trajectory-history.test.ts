import { describe, expect, it } from 'vitest'
import type { TrajectoryEvent } from '../packages/plugin-sdk/trajectory'
import { trajectoryCompareAttempts } from './trajectory-compare'
import {
  FIXTURE_SCOPE,
  checkEvent,
  editEvent,
  launchEvent,
  settlementEvent,
  toolEndedEvent,
  toolPair,
  toolStartedEvent,
  usageEvent,
  type FixtureScope
} from './trajectory-history-fixture'
import {
  trajectoryCohortCounts,
  trajectoryPatternSearch,
  trajectoryTimeline
} from './trajectory-history-query'

const scope = { project: FIXTURE_SCOPE.project, host: FIXTURE_SCOPE.host }

function unsuccessfulAttempt(prefix: string, run: string, attempt: string): TrajectoryEvent[] {
  const at: FixtureScope = { run, attempt }
  return [
    launchEvent(`${prefix}-launch`, 1, at),
    usageEvent(`${prefix}-usage`, 2, at, { micros: '1000' }),
    ...toolPair(`${prefix}-bash`, 3, at, `${prefix}-call-1`, 'bash', 'failure'),
    settlementEvent(`${prefix}-settled`, 6, at, 'failure')
  ]
}

function successfulAttempt(prefix: string, run: string, attempt: string): TrajectoryEvent[] {
  const at: FixtureScope = { run, attempt }
  return [
    launchEvent(`${prefix}-launch`, 1, at),
    usageEvent(`${prefix}-usage`, 2, at, { micros: '1000' }),
    ...toolPair(`${prefix}-read`, 3, at, `${prefix}-call-1`, 'read', 'success'),
    checkEvent(`${prefix}-check`, 6, at, 'passed'),
    settlementEvent(`${prefix}-settled`, 7, at, 'success')
  ]
}

function okValue<V>(
  answer: { status: 'ok'; value: V } | { status: 'unavailable'; reason: string; detail: string }
): V {
  if (answer.status !== 'ok') {
    throw new Error(`expected ok, got ${JSON.stringify(answer)}`)
  }
  return answer.value
}

describe('trajectory timeline', () => {
  it('pages by scope-bound cursor and refuses another query cursor', () => {
    const events = [
      ...unsuccessfulAttempt('a', 'run-1', 'attempt-a'),
      ...successfulAttempt('b', 'run-1', 'attempt-b'),
      ...successfulAttempt('c', 'run-2', 'attempt-c')
    ]
    const first = okValue(trajectoryTimeline(events, scope, { limit: 2 }))
    expect(first.totalAttempts).toBe(3)
    expect(first.attempts).toHaveLength(2)
    expect(first.more).toBe(true)
    expect(first.cursor).not.toBeNull()
    const second = okValue(trajectoryTimeline(events, scope, { limit: 2, cursor: first.cursor }))
    expect(second.attempts.map((attempt) => attempt.ref.attempt)).toEqual(['attempt-c'])
    const foreign = trajectoryTimeline(events, scope, {
      limit: 2,
      cursor: first.cursor,
      since: '2026-12-24T11:00:00.000Z'
    })
    expect(foreign.status).toBe('unavailable')
    if (foreign.status === 'unavailable') {
      expect(foreign.reason).toBe('invalid_cursor')
    }
  })

  it('refuses a cursor whose attempt was deleted instead of skipping silently', () => {
    const events = [
      ...successfulAttempt('a', 'run-1', 'attempt-a'),
      ...successfulAttempt('b', 'run-1', 'attempt-b')
    ]
    const first = okValue(trajectoryTimeline(events, scope, { limit: 1 }))
    const remaining = events.filter((event) => event.scope.attempt !== 'attempt-a')
    const page = trajectoryTimeline(remaining, scope, { limit: 1, cursor: first.cursor })
    expect(page.status).toBe('unavailable')
    if (page.status === 'unavailable') {
      expect(page.reason).toBe('invalid_cursor')
    }
  })

  it('answers zero matches as ok, distinct from unavailable', () => {
    const page = okValue(trajectoryTimeline([], scope, {}))
    expect(page.totalAttempts).toBe(0)
    expect(page.attempts).toEqual([])
    const cancelled = trajectoryTimeline([], scope, { signal: AbortSignal.abort() })
    expect(cancelled.status).toBe('unavailable')
  })

  it('keeps interleaved sibling attempts separate and preserves the parent failure', () => {
    const parent: FixtureScope = { run: 'run-1', attempt: 'attempt-parent' }
    const child: FixtureScope = { run: 'run-1', attempt: 'attempt-child', session: 'session-2' }
    const events = [
      launchEvent('p-launch', 1, parent),
      launchEvent('c-launch', 2, child),
      toolStartedEvent('p-read-start', 3, parent, 'p-read', 'read'),
      toolStartedEvent('c-read-start', 4, child, 'c-read', 'read'),
      toolEndedEvent('c-read-end', 5, child, 'c-read', 'read', 'success'),
      toolEndedEvent('p-read-end', 6, parent, 'p-read', 'read', 'failure'),
      settlementEvent('c-settled', 7, child, 'success'),
      settlementEvent('p-settled', 8, parent, 'failure')
    ]
    const page = okValue(trajectoryTimeline(events, scope, {}))
    expect(page.attempts).toHaveLength(2)
    const byAttempt = new Map(page.attempts.map((attempt) => [attempt.ref.attempt, attempt]))
    expect(byAttempt.get('attempt-parent')?.outcome).toBe('failure')
    expect(byAttempt.get('attempt-child')?.outcome).toBe('success')
    const failures = okValue(trajectoryPatternSearch(events, scope, { hasFailure: true }))
    expect(failures.matches.map((match) => match.ref.attempt)).toEqual(['attempt-parent'])
  })
})

describe('trajectory pattern and cohort', () => {
  it('matches an ordered step sequence per attempt and rejects SQL-shaped filters', () => {
    const events = [
      ...unsuccessfulAttempt('a', 'run-1', 'attempt-a'),
      ...successfulAttempt('b', 'run-1', 'attempt-b')
    ]
    const found = okValue(
      trajectoryPatternSearch(events, scope, { sequence: ['tool:bash', 'settlement'] })
    )
    expect(found.matches.map((match) => match.ref.attempt)).toEqual(['attempt-a'])
    expect(found.matches[0]?.matchedStepIndexes).toEqual([2, 3])
    const sql = trajectoryPatternSearch(events, scope, { tool: 'bash; SELECT * FROM runs' })
    expect(sql.status).toBe('unavailable')
    const unknownKey = trajectoryPatternSearch(events, scope, { rawSql: 'select 1' })
    expect(unknownKey.status).toBe('unavailable')
    if (unknownKey.status === 'unavailable') {
      expect(unknownKey.reason).toBe('invalid_filter')
    }
  })

  it('counts cohorts with denominators and keeps unknowns visible', () => {
    const events = [
      ...unsuccessfulAttempt('a', 'run-1', 'attempt-a'),
      ...successfulAttempt('b', 'run-1', 'attempt-b'),
      ...successfulAttempt('c', 'run-1', 'attempt-c')
    ]
    const byOutcome = okValue(trajectoryCohortCounts(events, scope, 'attemptOutcome'))
    expect(byOutcome.totalAttempts).toBe(3)
    expect(byOutcome.groups).toContainEqual(
      expect.objectContaining({ key: 'failure', attempts: 1 })
    )
    expect(byOutcome.groups).toContainEqual(
      expect.objectContaining({ key: 'success', attempts: 2 })
    )
    const byTool = okValue(trajectoryCohortCounts(events, scope, 'tool'))
    expect(byTool.groups).toContainEqual(
      expect.objectContaining({ key: 'bash', calls: 1, failures: 1 })
    )
    expect(byTool.groups).toContainEqual(
      expect.objectContaining({ key: 'read', calls: 2, failures: 0 })
    )
    const invalid = trajectoryCohortCounts(events, scope, 'rawPrompt')
    expect(invalid.status).toBe('unavailable')
  })

  it('answers zero matches as ok for pattern search on an empty scope', () => {
    const found = okValue(trajectoryPatternSearch([], scope, { hasFailure: true }))
    expect(found.matches).toEqual([])
    expect(found.eligibleAttempts).toBe(0)
  })
})

describe('trajectory comparison', () => {
  function prefixedAttempt(
    prefix: string,
    attempt: string,
    diverge: 'bash' | 'edit'
  ): TrajectoryEvent[] {
    const at: FixtureScope = { run: 'run-1', attempt }
    const tail =
      diverge === 'bash'
        ? toolPair(`${prefix}-bash`, 5, at, `${prefix}-call-2`, 'bash', 'success')
        : [editEvent(`${prefix}-edit`, 5, at, 'component-a')]
    return [
      launchEvent(`${prefix}-launch`, 1, at),
      usageEvent(`${prefix}-usage`, 2, at, { micros: '2000' }),
      ...toolPair(`${prefix}-read`, 3, at, `${prefix}-call-1`, 'read', 'success'),
      ...tail,
      settlementEvent(`${prefix}-settled`, 9, at, 'success')
    ]
  }

  it('finds common steps and first divergence and counts shared-prefix spend once', () => {
    const events = [
      ...prefixedAttempt('l', 'attempt-left', 'bash'),
      ...prefixedAttempt('r', 'attempt-right', 'edit')
    ]
    const compared = okValue(
      trajectoryCompareAttempts(
        events,
        scope,
        { ...scope, run: 'run-1', attempt: 'attempt-left' },
        { ...scope, run: 'run-1', attempt: 'attempt-right' }
      )
    )
    expect(compared.method).toBe('bounded-alignment')
    expect(compared.commonSteps).toBeGreaterThanOrEqual(3)
    expect(compared.firstDivergence.leftKey).toBe('tool:bash')
    expect(compared.firstDivergence.rightKey).toBe('edit')
    expect(compared.spend.sharedPrefixSteps).toBeGreaterThanOrEqual(2)
    const combined = compared.spend.combined.find((group) => group.currency === 'USD')
    // Each side billed 2000 micros with the same 2000 in the prefix: combined is 2000, not 4000.
    expect(combined?.micros).toBe('2000')
  })

  it('leaves a shared request whose charge nobody proved out of the combined spend', () => {
    const attemptOf = (prefix: string, attempt: string): TrajectoryEvent[] => {
      const at: FixtureScope = { run: 'run-1', attempt }
      return [
        launchEvent(`${prefix}-launch`, 1, at),
        usageEvent(`${prefix}-unproven`, 2, at, {
          micros: '5000',
          charge: { unknown: 'not_reported' }
        }),
        usageEvent(`${prefix}-billed`, 3, at, { micros: '100' }),
        settlementEvent(`${prefix}-settled`, 4, at, 'success')
      ]
    }
    const compared = okValue(
      trajectoryCompareAttempts(
        [...attemptOf('l', 'attempt-left'), ...attemptOf('r', 'attempt-right')],
        scope,
        { ...scope, run: 'run-1', attempt: 'attempt-left' },
        { ...scope, run: 'run-1', attempt: 'attempt-right' }
      )
    )
    expect(compared.spend.left).toEqual([
      { currency: 'USD', quality: 'estimated', micros: '100', requests: 1 }
    ])
    expect(compared.spend.combined).toEqual(compared.spend.left)
  })

  it('refuses cross-project comparisons and absent attempts without leaking steps', () => {
    const events = [...successfulAttempt('a', 'run-1', 'attempt-a')]
    const cross = trajectoryCompareAttempts(
      events,
      scope,
      { project: 'other-project', host: FIXTURE_SCOPE.host, run: 'run-1', attempt: 'attempt-a' },
      { ...scope, run: 'run-1', attempt: 'attempt-a' }
    )
    expect(cross.status).toBe('unavailable')
    if (cross.status === 'unavailable') {
      expect(cross.reason).toBe('cross_project')
    }
    const absent = trajectoryCompareAttempts(
      events,
      scope,
      { ...scope, run: 'run-9', attempt: 'attempt-z' },
      { ...scope, run: 'run-1', attempt: 'attempt-a' }
    )
    expect(absent.status).toBe('unavailable')
    if (absent.status === 'unavailable') {
      expect(absent.reason).toBe('not_found')
      expect(JSON.stringify(absent)).not.toContain('tool:read')
    }
  })

  it('compares siblings in one run without clearing the parent failure', () => {
    const parent: FixtureScope = { run: 'run-1', attempt: 'attempt-parent' }
    const child: FixtureScope = { run: 'run-1', attempt: 'attempt-child', session: 'session-2' }
    const events = [
      launchEvent('p-launch', 1, parent),
      ...toolPair('p-bash', 2, parent, 'p-call', 'bash', 'failure'),
      settlementEvent('p-settled', 5, parent, 'failure'),
      launchEvent('c-launch', 6, child),
      ...toolPair('c-read', 7, child, 'c-call', 'read', 'success'),
      settlementEvent('c-settled', 10, child, 'success')
    ]
    const compared = okValue(
      trajectoryCompareAttempts(
        events,
        scope,
        { ...scope, run: 'run-1', attempt: 'attempt-parent' },
        { ...scope, run: 'run-1', attempt: 'attempt-child' }
      )
    )
    expect(compared.firstDivergence.leftKey).toBe('tool:bash')
    expect(compared.coverage.leftGaps).toBeDefined()
  })
})
