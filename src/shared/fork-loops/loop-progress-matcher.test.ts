import { describe, expect, it } from 'vitest'
import type { AttemptHistory } from '../../packages/plugin-sdk/attempt-history'
import { matchProgressEvents } from '../../packages/plugin-sdk/progress-matcher'
import { createLoopAttempt, type LoopAttempt } from './loop-attempt'
import { findLoopAttemptSignals } from './loop-attempt-signals'
import {
  loopProgressEvents,
  loopProgressFindings,
  progressEventsFromAttemptHistory
} from './loop-progress-matcher'

type Step = {
  check?: 'passed' | 'failed'
  failure?: string
  input?: string
  activity?: LoopAttempt['activity']
  disposition?: LoopAttempt['disposition']
  changed?: number | null
}

function replay(steps: Step[]): LoopAttempt[] {
  return steps.map((step, index) =>
    createLoopAttempt({
      loopId: 'loop-1',
      n: index + 1,
      attempt: 1,
      scope: {
        objectiveRevision: 'objective-1',
        queueItemId: null,
        measureDefinition: 'failing-tests'
      },
      input: {
        identity: step.input ?? 'suite-1',
        parentCheckpoint: null,
        restored: false,
        steered: false
      },
      claimed: { hypothesis: null, approach: null },
      verified: {
        observations: step.check
          ? [
              {
                id: 'tests',
                source: 'check',
                outcome: step.check,
                reliability: 'stable',
                summary: null
              }
            ]
          : [],
        measurement: null,
        delta: null,
        failureSignature: step.failure ? step.failure.repeat(64) : null,
        treeAfter: `tree-${index}`,
        changedPaths: step.changed === undefined ? 0 : step.changed,
        inScope: null
      },
      activity: step.activity ?? 'work',
      time: { startedAt: index, endedAt: index + 1, activeMs: 1, externalWaitMs: 0 },
      cost: { micros: null, quality: 'unavailable', operationIds: [] },
      disposition: step.disposition ?? 'unchanged',
      actionTaken: null,
      evidence: []
    })
  )
}

const failed = (step: Step = {}): Step => ({ check: 'failed', failure: 'a', ...step })
const patternsOf = (attempts: LoopAttempt[]) =>
  loopProgressFindings(attempts, 0).map(({ pattern }) => pattern)

describe('loop progress matcher adapter', () => {
  it('flags three identical check failures on the same input', () => {
    expect(patternsOf(replay([failed(), failed(), failed()]))).toEqual(['identical-failure-retry'])
  })

  it('does not flag the same check on changed inputs', () => {
    const attempts = replay([
      failed({ input: 'suite-1' }),
      failed({ input: 'suite-2' }),
      failed({ input: 'suite-3' })
    ])
    expect(patternsOf(attempts)).toEqual([])
  })

  it('keeps diagnosis and waiting out of the retry count', () => {
    const attempts = replay([
      failed(),
      failed({ activity: 'diagnosis' }),
      failed({ activity: 'waiting' }),
      failed()
    ])
    expect(patternsOf(attempts)).toEqual([])
  })

  it('agrees with the portable history form of the same sequence', () => {
    const attempts = replay([failed(), failed(), failed()])
    const history: AttemptHistory = {
      version: 1,
      coverage: 'checks-only',
      ending: 'running',
      events: attempts.map((attempt, index) => ({
        kind: 'action',
        id: `h${index}`,
        attempt: { n: attempt.n, attempt: attempt.attempt },
        scope: 'scope-1',
        actor: 'agent',
        input: 'suite-1',
        command: 'b'.repeat(64),
        outcome: 'failed',
        errorSignature: 'a'.repeat(64),
        change: 'unchanged',
        checkDelta: 'unchanged',
        otherActivity: null
      }))
    }
    const fromHistory = matchProgressEvents(progressEventsFromAttemptHistory(history), {
      coverage: 'checks-only'
    })
    expect(fromHistory.findings.map(({ pattern }) => pattern)).toEqual(patternsOf(attempts))
    expect(fromHistory.coverage.gaps).toContain('checks-only')
    const incomplete = matchProgressEvents(progressEventsFromAttemptHistory(history), {
      coverage: 'checks-only',
      ending: 'incomplete'
    })
    expect(incomplete.coverage.gaps).toContain('incomplete-suffix')
    expect(incomplete.findings.map(({ pattern }) => pattern)).toEqual(['identical-failure-retry'])
  })

  it('maps events without leaking claimed words', () => {
    const events = loopProgressEvents(replay([failed()]), 0)
    expect(events).toHaveLength(1)
    expect(JSON.stringify(events)).not.toContain('hypothesis')
  })
})

describe('interrupted and healthy windows', () => {
  it('does not count interrupted attempts as identical failures', () => {
    const attempts = replay([
      failed(),
      failed({ disposition: 'interrupted' }),
      failed(),
      failed({ disposition: 'crashed' })
    ])
    expect(patternsOf(attempts)).toEqual([])
  })

  it('does not span a healthy sample', () => {
    const attempts = replay([
      failed(),
      failed(),
      failed({ activity: 'healthy', check: 'passed', failure: undefined }),
      failed()
    ])
    expect(patternsOf(attempts)).toEqual([])
    const events = loopProgressEvents(attempts, 0)
    expect(events.map(({ kind }) => kind)).toEqual(['check', 'check', 'wait', 'check'])
  })
})

describe('matcher findings in loop signals', () => {
  it('keeps signature-less retries out of the signals, as the signals always have', () => {
    const attempts = replay([
      { check: 'failed' },
      { check: 'failed' },
      { check: 'failed' },
      { check: 'failed' }
    ])
    // The raw matcher still sees repeated commands, but without a proven identical failure
    // the signals raise nothing, exactly as before this merge existed.
    expect(patternsOf(attempts)).toEqual(['identical-failure-retry'])
    expect(findLoopAttemptSignals({ attempts, droppedAttempts: 0 })).toEqual([])
  })

  it('does not report the same evidence twice when signals already explain it', () => {
    const attempts = replay([failed(), failed(), failed(), failed()])
    const findings = findLoopAttemptSignals({ attempts, droppedAttempts: 0 })
    // Stagnation already explains these attempts; the matcher finding must not duplicate it.
    expect(findings.map(({ signal }) => signal)).toEqual(['stagnation'])
  })

  it('keeps two repeats below the fixation window', () => {
    const attempts = replay([failed(), failed(), failed()])
    expect(findLoopAttemptSignals({ attempts, droppedAttempts: 0 })).toEqual([])
  })
})
