import { describe, expect, it } from 'vitest'
import {
  createProgressObserver,
  matchProgressEvents,
  scoreProgressMatcher,
  type ProgressMatchEvent
} from '../packages/plugin-sdk/progress-matcher'
import { PROGRESS_MATCHER_CASES } from '../packages/plugin-sdk/progress-matcher-fixtures'

const digest = (char: string) => char.repeat(64)
let next = 0

function ev(partial: Partial<ProgressMatchEvent> = {}): ProgressMatchEvent {
  next += 1
  return {
    id: `t${next}`,
    kind: 'check',
    scope: 'objective-1',
    actor: 'agent',
    at: next * 1000,
    attempt: null,
    input: digest('a'),
    command: digest('b'),
    approach: null,
    outcome: 'failed',
    errorSignature: digest('c'),
    materialChange: false,
    checkDelta: 'unchanged',
    costUsd: null,
    intent: null,
    phase: null,
    ...partial
  }
}

const identicalFailures = (count: number) => Array.from({ length: count }, () => ev())

describe('labeled controls', () => {
  it('scores precision and recall on the shared fixtures', () => {
    const score = scoreProgressMatcher(PROGRESS_MATCHER_CASES, { maxUnverifiedUsd: 2 })
    expect(score.failures).toEqual([])
    expect(score.precision).toBe(1)
    expect(score.recall).toBe(1)
    expect(score.overhead.events).toBeGreaterThan(0)
  })
  it('reports the exact measured event and finding counts for the labeled controls', () => {
    // The cases are the real labeled fixtures in PROGRESS_MATCHER_CASES; every total below
    // is measured from them at runtime and cross-checked against the fixtures.
    // Overhead counts processed events and emitted findings only: it is not elapsed-time
    // or token overhead, and no such measurement is claimed here.
    const score = scoreProgressMatcher(PROGRESS_MATCHER_CASES, { maxUnverifiedUsd: 2 })
    expect(score.cases).toBe(PROGRESS_MATCHER_CASES.length)
    expect(score.truePositives).toBe(
      PROGRESS_MATCHER_CASES.reduce((sum, testCase) => sum + new Set(testCase.expect).size, 0)
    )
    expect(score.falsePositives).toBe(0)
    expect(score.falseNegatives).toBe(0)
    expect(score.precision).toBe(1)
    expect(score.recall).toBe(1)
    expect(score.overhead.events).toBe(
      PROGRESS_MATCHER_CASES.reduce((sum, testCase) => sum + testCase.events.length, 0)
    )
    const measuredFindings = PROGRESS_MATCHER_CASES.reduce(
      (sum, testCase) =>
        sum +
        matchProgressEvents(testCase.events, {
          maxUnverifiedUsd: 2,
          ending: testCase.ending
        }).findings.length,
      0
    )
    expect(score.overhead.findings).toBe(measuredFindings)
    expect(score.failures).toEqual([])
  })

  it('reports clean and stalled overhead with zero false counts, storage absent', () => {
    const options = { maxUnverifiedUsd: 2 }
    const score = scoreProgressMatcher(PROGRESS_MATCHER_CASES, options)
    expect(score.falsePositives).toBe(0)
    expect(score.falseNegatives).toBe(0)
    expect(score.truePositives).toBeGreaterThan(0)
    expect(score.overhead.findings).toBeGreaterThan(0)
    const totalEvents = PROGRESS_MATCHER_CASES.reduce(
      (sum, testCase) => sum + testCase.events.length,
      0
    )
    expect(score.overhead.events).toBe(totalEvents)
    for (const testCase of PROGRESS_MATCHER_CASES) {
      const result = matchProgressEvents(testCase.events, {
        ...options,
        ending: testCase.ending
      })
      const predicted = [...new Set(result.findings.map(({ pattern }) => pattern))].sort()
      const expected = [...new Set(testCase.expect ?? [])].sort()
      expect(predicted).toEqual(expected)
    }
    expect(scoreProgressMatcher(PROGRESS_MATCHER_CASES, options)).toEqual(score)
  })

  it('gives identical live and replay results for every fixture case', () => {
    for (const testCase of PROGRESS_MATCHER_CASES) {
      const options = { maxUnverifiedUsd: 2, ending: 'running' as const }
      const replayed = matchProgressEvents(testCase.events, options)
      const live = createProgressObserver(options)
      for (const event of testCase.events) {
        live.observe(event)
      }

      expect(live.result()).toEqual(replayed)
    }
  })
})

describe('identical retries', () => {
  it('says nothing before the third identical failure', () => {
    const observer = createProgressObserver()
    expect(observer.observe(ev())).toEqual([])
    expect(observer.observe(ev())).toEqual([])
    expect(observer.findings()).toEqual([])
    observer.observe(ev())
    expect(observer.findings().map(({ pattern }) => pattern)).toEqual(['identical-failure-retry'])
  })

  it('does not call changed arguments the same retry', () => {
    const result = matchProgressEvents([
      ev({ input: digest('1') }),
      ev({ input: digest('2') }),
      ev({ input: digest('3') })
    ])
    expect(result.findings).toEqual([])
  })

  it('recovers only when the same operation succeeds', () => {
    const unrelated = ev({
      kind: 'command',
      outcome: 'succeeded',
      errorSignature: null,
      input: digest('8'),
      command: digest('8')
    })
    const relevant = ev({ outcome: 'succeeded', errorSignature: null })
    const before = matchProgressEvents([...identicalFailures(3), unrelated])
    expect(before.findings[0]?.status).toBe('open')
    const after = matchProgressEvents([...identicalFailures(3), unrelated, relevant])
    expect(after.findings[0]?.status).toBe('recovered')
    expect(after.findings[0]?.resolution?.kind).toBe('relevant-success')
  })

  it('records why a near-run was suppressed', () => {
    const edit = ev({
      kind: 'edit',
      outcome: 'succeeded',
      errorSignature: null,
      materialChange: true,
      approach: digest('f'),
      checkDelta: 'unknown'
    })
    const result = matchProgressEvents([ev(), ev(), edit, ev()])
    expect(result.findings).toEqual([])
    expect(result.suppressed).toContainEqual(
      expect.objectContaining({ pattern: 'identical-failure-retry', reason: 'source-changed' })
    )
  })
})

describe('coverage', () => {
  it('reports an incomplete suffix instead of claiming completeness', () => {
    const running = matchProgressEvents(identicalFailures(3))
    const incomplete = matchProgressEvents(identicalFailures(3), { ending: 'incomplete' })
    expect(running.coverage.gaps).not.toContain('incomplete-suffix')
    expect(incomplete.coverage.complete).toBe(false)
    expect(incomplete.coverage.gaps).toContain('incomplete-suffix')
    expect(incomplete.findings[0]?.confidence).not.toBe(running.findings[0]?.confidence)
  })

  it('breaks a run across a malformed event and says so', () => {
    const result = matchProgressEvents([
      ev(),
      ev(),
      { bad: true } as unknown as ProgressMatchEvent,
      ev()
    ])
    expect(result.findings).toEqual([])
    expect(result.coverage.malformed).toBe(1)
    expect(result.coverage.gaps).toContain('malformed-event')
  })

  it('names checks-only coverage explicitly', () => {
    const result = matchProgressEvents(identicalFailures(3), { coverage: 'checks-only' })
    expect(result.coverage.gaps).toContain('checks-only')
    expect(result.findings.map(({ pattern }) => pattern)).toContain('identical-failure-retry')
  })

  it('keeps spend findings off until a threshold is set', () => {
    const spend = [
      ev({ command: digest('1'), errorSignature: digest('a'), costUsd: 5 }),
      ev({ command: digest('2'), errorSignature: digest('b'), costUsd: 5 }),
      ev({ command: digest('3'), errorSignature: digest('c'), costUsd: 5 })
    ]
    expect(matchProgressEvents(spend).findings).toEqual([])
    expect(
      matchProgressEvents(spend, { maxUnverifiedUsd: 10 }).findings.map(({ pattern }) => pattern)
    ).toEqual(['spend-without-gain'])
  })
})

describe('unverified time and spend', () => {
  const spendEvent = (at: number, command: string) =>
    ev({ at, command: digest(command), errorSignature: digest(command) })

  it('restarts the spend window after a known external wait', () => {
    const wait = ev({
      kind: 'wait',
      at: 40_000,
      outcome: 'unknown',
      command: null,
      errorSignature: null
    })
    const waited = [spendEvent(0, '1'), spendEvent(30_000, '2'), wait, spendEvent(50_000, '3')]
    expect(
      matchProgressEvents(waited, { maxUnverifiedMs: 60_000 }).findings.map(
        ({ pattern }) => pattern
      )
    ).toEqual([])
    const unwated = [spendEvent(0, '1'), spendEvent(30_000, '2'), spendEvent(61_000, '3')]
    expect(
      matchProgressEvents(unwated, { maxUnverifiedMs: 60_000 }).findings.map(
        ({ pattern }) => pattern
      )
    ).toEqual(['spend-without-gain'])
  })

  it('does not let one old known event qualify later unknown evidence', () => {
    const events = [
      ev({
        command: digest('1'),
        errorSignature: digest('a'),
        costUsd: 5,
        checkDelta: 'unchanged'
      }),
      ev({ command: digest('2'), errorSignature: digest('b'), costUsd: 5, checkDelta: 'unknown' }),
      ev({ command: digest('3'), errorSignature: digest('c'), costUsd: 5, checkDelta: 'unknown' })
    ]
    expect(matchProgressEvents(events, { maxUnverifiedUsd: 10 }).findings).toEqual([
      expect.objectContaining({
        pattern: 'spend-without-gain',
        confidence: 'low',
        missingEvidence: ['check-delta']
      })
    ])
  })

  it('counts a verified gain from another actor for the objective spend window', () => {
    const agent = (at: number, command: string) =>
      ev({ at, command: digest(command), errorSignature: digest(command), checkDelta: 'unknown' })
    const gain = ev({
      kind: 'check',
      actor: 'host',
      at: 40_000,
      outcome: 'succeeded',
      errorSignature: null,
      checkDelta: 'improved'
    })
    const withGain = [
      agent(0, '1'),
      agent(30_000, '2'),
      gain,
      agent(50_000, '3'),
      agent(79_000, '4')
    ]
    expect(
      matchProgressEvents(withGain, { maxUnverifiedMs: 60_000 }).findings.map(
        ({ pattern }) => pattern
      )
    ).toEqual([])
    const withoutGain = [agent(0, '1'), agent(30_000, '2'), agent(50_000, '3'), agent(79_000, '4')]
    expect(
      matchProgressEvents(withoutGain, { maxUnverifiedMs: 60_000 }).findings.map(
        ({ pattern }) => pattern
      )
    ).toEqual(['spend-without-gain'])
  })

  it('treats an event with undefined checkDelta as malformed, never as known', () => {
    const bad = { ...ev(), checkDelta: undefined }
    const result = matchProgressEvents([bad] as unknown as ProgressMatchEvent[])
    expect(result.findings).toEqual([])
    expect(result.coverage.malformed).toBe(1)
    expect(result.coverage.gaps).toContain('malformed-event')
  })

  it('names unknown check-delta instead of reading it as measured no-gain', () => {
    const unknown = ['1', '2', '3'].map((command) =>
      ev({
        command: digest(command),
        errorSignature: digest(command),
        costUsd: 5,
        checkDelta: 'unknown'
      })
    )
    expect(matchProgressEvents(unknown, { maxUnverifiedUsd: 10 }).findings).toEqual([
      expect.objectContaining({
        pattern: 'spend-without-gain',
        confidence: 'low',
        missingEvidence: ['check-delta']
      })
    ])
    const known = unknown.map((event) => ({ ...event, checkDelta: 'unchanged' as const }))
    expect(matchProgressEvents(known, { maxUnverifiedUsd: 10 }).findings).toEqual([
      expect.objectContaining({
        pattern: 'spend-without-gain',
        confidence: 'medium',
        missingEvidence: []
      })
    ])
  })
})

describe('attempt provenance', () => {
  it('names every attempt in an identical-failure run, not only the last', () => {
    const result = matchProgressEvents([
      ev({ attempt: '1' }),
      ev({ attempt: '2' }),
      ev({ attempt: '3' })
    ])
    expect(result.findings).toEqual([
      expect.objectContaining({
        pattern: 'identical-failure-retry',
        attempts: ['1', '2', '3'],
        count: 3
      })
    ])
    expect(result.findings[0]?.evidence).toHaveLength(3)
  })

  it('keeps repeated calls inside one attempt as that one attempt', () => {
    const result = matchProgressEvents([
      ev({ attempt: '1' }),
      ev({ attempt: '1' }),
      ev({ attempt: '1' })
    ])
    expect(result.findings[0]?.attempts).toEqual(['1'])
    expect(result.findings[0]?.count).toBe(3)
  })

  it('starts a fresh run after the input or the failure changes', () => {
    const changedInput = matchProgressEvents([
      ev({ attempt: '1' }),
      ev({ attempt: '2' }),
      ev({ attempt: '3', input: digest('z') }),
      ev({ attempt: '4', input: digest('z') }),
      ev({ attempt: '5', input: digest('z') })
    ])
    expect(changedInput.findings[0]?.attempts).toEqual(['3', '4', '5'])
    const changedFailure = matchProgressEvents([
      ev({ attempt: '1' }),
      ev({ attempt: '2' }),
      ev({ attempt: '3', errorSignature: digest('9') }),
      ev({ attempt: '4', errorSignature: digest('9') }),
      ev({ attempt: '5', errorSignature: digest('9') })
    ])
    expect(changedFailure.findings[0]?.attempts).toEqual(['3', '4', '5'])
  })

  it('names the attempts behind unchanged reads and a regression', () => {
    const reads = matchProgressEvents([
      ev({ kind: 'read', attempt: '1', outcome: 'succeeded', errorSignature: null }),
      ev({ kind: 'read', attempt: '2', outcome: 'succeeded', errorSignature: null }),
      ev({ kind: 'read', attempt: '3', outcome: 'succeeded', errorSignature: null })
    ])
    expect(reads.findings).toEqual([
      expect.objectContaining({ pattern: 'unchanged-read', attempts: ['1', '2', '3'] })
    ])
    const regression = matchProgressEvents([
      ev({ attempt: '1', outcome: 'succeeded', errorSignature: null, checkDelta: 'improved' }),
      ev({ attempt: '2', checkDelta: 'worse' }),
      ev({ attempt: '3', checkDelta: 'worse' })
    ])
    expect(regression.findings).toEqual([
      expect.objectContaining({ pattern: 'regression', attempts: ['1', '2', '3'] })
    ])
  })

  it('names the attempts behind alternation, spend and overlapping delegates', () => {
    const edit = (approach: string, attempt: string) =>
      ev({
        kind: 'edit',
        approach: digest(approach),
        attempt,
        outcome: 'succeeded',
        errorSignature: null,
        materialChange: true,
        checkDelta: 'unknown',
        command: digest('d')
      })
    expect(matchProgressEvents([edit('a', '1'), edit('b', '2'), edit('a', '3')]).findings).toEqual([
      expect.objectContaining({ pattern: 'alternation', attempts: ['1', '2', '3'] })
    ])
    const spend = matchProgressEvents(
      [
        ev({ attempt: '1', command: digest('1'), errorSignature: digest('a'), costUsd: 5 }),
        ev({ attempt: '2', command: digest('2'), errorSignature: digest('b'), costUsd: 5 }),
        ev({ attempt: '3', command: digest('3'), errorSignature: digest('c'), costUsd: 5 })
      ],
      { maxUnverifiedUsd: 10 }
    )
    expect(spend.findings).toEqual([
      expect.objectContaining({ pattern: 'spend-without-gain', attempts: ['1', '2', '3'] })
    ])
    const delegate = (command: string, attempt: string) =>
      ev({
        kind: 'delegate',
        attempt,
        command: digest(command),
        intent: 'implementation',
        phase: 'start',
        outcome: 'unknown',
        errorSignature: null
      })
    expect(matchProgressEvents([delegate('1', '1'), delegate('2', '2')]).findings).toEqual([
      expect.objectContaining({ pattern: 'overlapping-delegation', attempts: ['1', '2'] })
    ])
  })
})
