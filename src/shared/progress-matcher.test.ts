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
