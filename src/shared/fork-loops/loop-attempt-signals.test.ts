import { describe, expect, it } from 'vitest'
import {
  createLoopAttempt,
  type LoopAttempt,
  type LoopAttemptMeasurement,
  type LoopAttemptObservation
} from './loop-attempt'
import { findLoopAttemptSignals, type LoopAttemptSignal } from './loop-attempt-signals'

type Step = {
  value?: number
  check?: LoopAttemptObservation['outcome']
  /** Constraint outcomes by ID, besides the check. */
  constraints?: Record<string, LoopAttemptObservation['outcome']>
  noisyCheck?: boolean
  failure?: string
  approach?: string | null
  hypothesis?: string
  tree?: string
  changed?: number | null
  inScope?: boolean | null
  scope?: Partial<LoopAttempt['scope']>
  input?: Partial<LoopAttempt['input']>
  activity?: LoopAttempt['activity']
  disposition?: LoopAttempt['disposition']
  measure?: Partial<LoopAttemptMeasurement>
}

/** Failing tests, fewer is better, unless a step says otherwise. */
function replay(steps: Step[], shared: Step = {}): LoopAttempt[] {
  return steps.map((step, index) => {
    const { value, check, failure, ...rest } = { ...shared, ...step }
    return createLoopAttempt({
      loopId: 'loop-1',
      n: index + 1,
      attempt: 1,
      scope: {
        objectiveRevision: 'objective-1',
        queueItemId: null,
        measureDefinition: 'failing-tests',
        ...rest.scope
      },
      input: {
        identity: 'suite-1',
        parentCheckpoint: null,
        restored: false,
        steered: false,
        ...rest.input
      },
      claimed: { hypothesis: rest.hypothesis ?? null, approach: rest.approach ?? null },
      verified: {
        observations: Object.entries({ ...(check && { tests: check }), ...rest.constraints }).map(
          ([id, outcome]) => ({
            id,
            source: id === 'tests' ? 'check' : 'constraint',
            outcome,
            reliability: rest.noisyCheck ? 'noisy' : 'stable',
            summary: null
          })
        ),
        measurement:
          value === undefined
            ? null
            : {
                value,
                unit: 'failures',
                reliability: 'stable',
                better: 'down',
                minimumChange: 1,
                target: null,
                ...rest.measure
              },
        delta: null,
        failureSignature: failure ? failure.repeat(64) : null,
        treeAfter: rest.tree ?? `tree-${index}`,
        changedPaths: rest.changed === undefined ? 2 : rest.changed,
        inScope: rest.inScope ?? null
      },
      activity: rest.activity ?? 'work',
      time: { startedAt: index, endedAt: index + 1, activeMs: 1, externalWaitMs: 0 },
      cost: { micros: null, quality: 'unavailable', operationIds: [] },
      disposition: rest.disposition ?? (value === undefined && !check ? 'unverified' : 'unchanged'),
      actionTaken: null,
      evidence: []
    })
  })
}

function find(steps: Step[], shared?: Step) {
  return findLoopAttemptSignals({ attempts: replay(steps, shared), droppedAttempts: 0 })
}

function signals(steps: Step[], shared?: Step): LoopAttemptSignal[] {
  return find(steps, shared).map(({ signal }) => signal)
}

function finding(signal: LoopAttemptSignal, steps: Step[], shared?: Step) {
  return find(steps, shared).find((candidate) => candidate.signal === signal)
}

const times = (count: number, step: Step): Step[] => Array.from({ length: count }, () => step)
const values = (...list: number[]): Step[] => list.map((value) => ({ value }))
const approaches = (...list: string[]): Step[] => list.map((approach) => ({ value: 5, approach }))

describe('stagnation', () => {
  it('reports three attempts with no gain over the first measurement', () => {
    expect(find(values(12, 12, 13, 12))).toEqual([
      {
        version: 1,
        signal: 'stagnation',
        scope: {
          objectiveRevision: 'objective-1',
          queueItemId: null,
          measureDefinition: 'failing-tests'
        },
        confidence: 'high',
        evidence: {
          basis: 'measurement',
          attempts: [1, 2, 3, 4].map((n) => ({ n, attempt: 1 })),
          reference: 12,
          latest: 12
        },
        minimumWindow: 3,
        missingEvidence: [],
        clearedBy: ['gain', 'steer-or-edit', 'new-scope', 'new-input', 'healthy-sample'],
        olderAttemptsDropped: 0
      }
    ])
  })

  it('two repeats raise nothing', () => {
    expect(signals(values(12, 12, 12))).toEqual([])
    expect(signals(times(3, { check: 'failed', failure: 'a' }))).toEqual([])
  })

  it('adds up gains below the minimum', () => {
    expect(signals(values(100, 97, 94, 91, 88), { measure: { minimumChange: 5 } })).toEqual([])
  })

  it('gives small steady gains time to add up, but not negligible ones', () => {
    const measure = { minimumChange: 5 }
    const steady = values(100, 99, 98, 97, 96).map((step) => ({ ...step, approach: 'inline' }))
    expect(signals(steady, { measure })).toEqual([])
    expect(
      signals(values(100, 97, 94, 91), { measure: { ...measure, reliability: 'noisy' } })
    ).toEqual([])
    expect(signals(values(100, 99.9, 99.8, 99.7), { measure })).toEqual(['stagnation'])
  })

  it('does not call a steady recovery stuck', () => {
    expect(signals(values(10, 4, 9, 8, 7, 6), { approach: 'repair' })).toEqual(['regression'])
  })

  it('counts a check that starts to pass as a gain, but not one that flaps', () => {
    const run = (...outcomes: LoopAttemptObservation['outcome'][]) =>
      outcomes.map((lint): Step => ({ constraints: { lint } }))
    const stuck: Step = { check: 'failed', failure: 'a', approach: 'a' }
    const repaired = run('failed', 'failed', 'failed', 'passed')
    expect(signals(repaired, stuck)).toEqual([])
    expect(signals(repaired, { value: 5, approach: 'a' })).toEqual([])
    expect(
      signals(run('failed', 'passed', 'failed', 'passed', 'passed', 'passed'), stuck)
    ).toContain('stagnation')
  })

  it('counts a gain that rounding leaves just under the minimum', () => {
    const measure = { better: 'up', minimumChange: 0.1 } as const
    expect(signals(values(0.2, 0.2, 0.2, 0.3), { measure })).toEqual([])
  })

  it('changes without a gain still count as stagnation', () => {
    expect(signals(values(5, 5, 5, 5), { changed: 400 })).toEqual(['stagnation'])
  })

  it('is less sure of a noisy measure and needs twice the change for a gain', () => {
    const noisy = { measure: { reliability: 'noisy', minimumChange: 2 } } as const
    expect(finding('stagnation', values(50, 51, 47, 50), noisy)?.confidence).toBe('medium')
    expect(signals(values(50, 51, 46, 50), noisy)).toEqual([])
    const check: Step = { check: 'failed', failure: 'a', noisyCheck: true }
    expect(finding('stagnation', times(4, check))?.confidence).toBe('medium')
  })

  it('starts again after a gain or a steer, even when the steered attempt has no result', () => {
    const stuck = values(12, 12, 12, 12)
    expect(signals([...stuck, { value: 11 }])).toEqual([])
    const steered = { input: { steered: true } }
    expect(signals([...stuck, { value: 12, ...steered }])).toEqual([])
    expect(signals([...stuck, { disposition: 'crashed', ...steered }])).toEqual([])
    expect(signals([...stuck, { value: 12, ...steered }, ...values(12, 12)])).toEqual([
      'stagnation'
    ])
  })

  it('does not report a target that stays met', () => {
    expect(signals(values(2, 0, 0, 0, 0), { measure: { target: 0 } })).toEqual([])
  })

  it('needs an identical failure when a check only passes or fails', () => {
    const failing = (failure?: string): Step => ({ check: 'failed', failure })
    expect(signals([failing('a'), failing('a'), failing('a'), failing('a')])).toEqual([
      'stagnation',
      'fixation'
    ])
    expect(signals([failing('a'), failing('b'), failing('c'), failing('d')])).toEqual([])
    expect(signals([failing(), failing(), failing(), failing()])).toEqual([])
  })
})

describe('alternation', () => {
  it('finds alternation when files differ', () => {
    const steps: Step[] = ['cache', 'retry', 'Cache!'].map((approach, index) => ({
      value: 5,
      approach,
      tree: `tree-${index}`,
      changed: index + 1
    }))
    expect(find(steps)).toMatchObject([
      { signal: 'alternation', confidence: 'medium', evidence: { basis: 'claimed-approach' } }
    ])
  })

  it('is surer when the pair repeats or the same tree comes back', () => {
    expect(finding('alternation', approaches('a', 'b', 'a', 'b'))?.confidence).toBe('high')
    const trees = ['t1', 't2', 't1'].map((tree) => ({ value: 5, tree }))
    expect(finding('alternation', trees)).toMatchObject({
      confidence: 'high',
      evidence: { basis: 'tree' }
    })
  })

  it('falls back to the failure when the worker states no approach', () => {
    const failures = ['a', 'b', 'a'].map((failure): Step => ({ check: 'failed', failure }))
    expect(find(failures)).toMatchObject([
      {
        signal: 'alternation',
        evidence: { basis: 'failure-signature' },
        missingEvidence: ['claimed-approach']
      }
    ])
  })

  it('still sees the pair when nothing in the workspace changes', () => {
    const unchanged = { changed: 0, tree: 'same' }
    expect(signals(approaches('a', 'b', 'a'), unchanged)).toEqual(['alternation'])
  })

  it('starts again after a gain, a steer or a new approach', () => {
    const pair = approaches('a', 'b', 'a')
    expect(signals([...pair, { value: 4, approach: 'b' }])).toEqual([])
    expect(signals([...pair, { value: 5, approach: 'b', input: { steered: true } }])).toEqual([])
    expect(signals([...pair, { value: 5, approach: 'c' }])).toEqual(['stagnation'])
  })

  it('allows returning to planned work while a check has yet to pass', () => {
    const steps = ['api', 'tests', 'api'].map((approach, index): Step => ({
      check: 'failed',
      failure: 'abc'[index],
      approach
    }))
    expect(signals(steps)).toEqual([])
    expect(signals(steps.map((step) => ({ ...step, failure: 'a' })))).toEqual(['alternation'])
  })
})

describe('diminishing returns', () => {
  it('reports gains that shrink to a quarter', () => {
    expect(find(values(100, 60, 48, 44))).toMatchObject([
      {
        signal: 'diminishing-returns',
        confidence: 'medium',
        evidence: { reference: 100, latest: 44 },
        missingEvidence: ['target']
      }
    ])
    expect(signals(values(100, 60, 48, 37))).toEqual([])
  })

  it('judges gains by the remaining distance when there is a target', () => {
    const target = { measure: { target: 0 } }
    expect(signals(values(12, 6, 2, 1), target)).toEqual([])
    expect(finding('diminishing-returns', values(100, 60, 48, 44), target)).toMatchObject({
      missingEvidence: []
    })
  })

  it('starts again after a larger gain', () => {
    expect(signals(values(100, 60, 48, 44, 20))).toEqual([])
  })
})

describe('regression', () => {
  it('compares with the best value and clears on recovery', () => {
    expect(find(values(10, 4, 9))).toMatchObject([
      { signal: 'regression', confidence: 'high', evidence: { reference: 4, latest: 9 } }
    ])
    expect(signals(values(10, 4, 9, 4))).toEqual([])
  })

  it('needs a second reading before reporting a noisy regression', () => {
    const noisy = { measure: { reliability: 'noisy' } } as const
    expect(signals(values(10, 4, 9), noisy)).toEqual([])
    expect(finding('regression', values(10, 4, 9, 9), noisy)).toMatchObject({
      confidence: 'medium',
      minimumWindow: 2
    })
  })

  it('ignores a noisy measure with no minimum change', () => {
    const measure = { reliability: 'noisy', minimumChange: 0 } as const
    expect(signals(values(50, 49, 50, 51), { measure })).toEqual([])
  })

  it('reports a pass that became a fail', () => {
    const broken: Step[] = [{ check: 'passed' }, { check: 'failed', failure: 'a' }]
    expect(find(broken)).toMatchObject([
      { signal: 'regression', confidence: 'high', evidence: { basis: 'check-outcome' } }
    ])
    expect(signals(broken, { noisyCheck: true })).toEqual([])
    expect(signals([...broken, { check: 'passed' }])).toEqual([])
  })

  it('clears when a checkpoint is restored, before the next result', () => {
    const restored: Step = { disposition: 'crashed', input: { restored: true } }
    expect(signals([...values(10, 4, 9), restored])).toEqual([])
  })
})

describe('fixation', () => {
  it('reports one approach with changes and no gain, and is surer of a recurring failure', () => {
    const same = approaches('a', 'a', 'a', 'a')
    expect(finding('fixation', same)).toMatchObject({
      confidence: 'medium',
      evidence: { basis: 'claimed-approach' }
    })
    expect(finding('fixation', same, { failure: 'f' })).toMatchObject({
      confidence: 'high',
      evidence: { basis: 'failure-signature' }
    })
  })

  it('different diagnoses are not fixation', () => {
    const tried = approaches('a', 'b', 'c', 'd').map((step) => ({ ...step, failure: 'f' }))
    expect(signals(tried)).toEqual(['stagnation'])
    const hypotheses = ['a', 'b', 'c', 'd'].map((hypothesis) => ({ value: 5, hypothesis }))
    expect(signals(hypotheses, { failure: 'f' })).toEqual(['stagnation'])
  })

  it('does not call two approaches the same when only a redacted path differs', () => {
    const paths = ['a', 'b', 'c', 'd'].map((name) => `patch /Users/me/repo/${name}.ts`)
    expect(signals(approaches(...paths))).toEqual(['stagnation'])
  })

  it('leaves an idle repeat to stagnation', () => {
    expect(signals(approaches('a', 'a', 'a', 'a'), { changed: 0 })).toEqual(['stagnation'])
  })

  it('is less sure in a folder workspace, where changes are unknown', () => {
    expect(finding('fixation', approaches('a', 'a', 'a', 'a'), { changed: null })).toMatchObject({
      confidence: 'low',
      missingEvidence: ['changed-paths']
    })
  })

  it('starts again after a new approach or a gain', () => {
    const same = approaches('a', 'a', 'a', 'a')
    expect(signals([...same, { value: 5, approach: 'b' }])).not.toContain('fixation')
    expect(signals([...same, { value: 1, approach: 'a' }])).toEqual([])
  })
})

describe('objective drift', () => {
  const outside: Step = { inScope: false }

  it('reports three attempts outside the declared scope', () => {
    expect(find([outside, outside, outside])).toMatchObject([
      { signal: 'objective-drift', confidence: 'medium', evidence: { basis: 'objective-scope' } }
    ])
  })

  it('stays silent without a declared scope and clears on in-scope work or an objective edit', () => {
    expect(signals([{}, {}, {}])).toEqual([])
    expect(signals([outside, outside, outside, { inScope: true }])).toEqual([])
    const edited = { inScope: false, scope: { objectiveRevision: 'objective-2' } }
    expect(signals([outside, outside, outside, edited])).toEqual([])
  })
})

describe('what is compared', () => {
  const stuck = values(5, 5, 5, 5)

  it.each<[string, Step]>([
    ['queue item', { scope: { queueItemId: 'item-2' } }],
    ['objective revision', { scope: { objectiveRevision: 'objective-2' } }],
    ['measure', { scope: { measureDefinition: 'coverage' } }],
    ['input', { input: { identity: 'suite-2' } }]
  ])('starts again for a new %s', (_name, changed) => {
    expect(signals(stuck)).toEqual(['stagnation'])
    expect(signals([...stuck, { value: 5, ...changed }])).toEqual([])
    expect(signals([...stuck, ...stuck.slice(1).map((step) => ({ ...step, ...changed }))])).toEqual(
      []
    )
  })

  it('is less sure when the input is unknown', () => {
    expect(finding('stagnation', stuck, { input: { identity: null } })).toMatchObject({
      confidence: 'medium',
      missingEvidence: ['input-identity']
    })
  })

  it.each<[string, Step[]]>([
    ['an unmeasured rewrite', times(8, { approach: 'rewrite', changed: 300 })],
    [
      'a rewrite whose failures keep changing',
      [...'abcdef'].map((failure) => ({ check: 'failed', failure, approach: 'rewrite' }))
    ],
    [
      'initial diagnosis',
      values(5, 5, 5, 5, 5).map((step) => ({ ...step, activity: 'diagnosis' }))
    ],
    ['waiting', [{ value: 5 }, ...times(5, { value: 5, activity: 'waiting' })]],
    [
      'healthy samples',
      values(3, 3, 3, 3, 3).map((step) => ({ ...step, activity: 'healthy', changed: 0 }))
    ],
    ['research with no changed files', times(6, { changed: 0, tree: 'same' })],
    ['crashed attempts', values(5, 5, 5, 5, 5).map((step) => ({ ...step, disposition: 'crashed' }))]
  ])('%s raises nothing', (_name, steps) => {
    expect(signals(steps)).toEqual([])
  })

  it('does not blame a repair for the drift a healthy monitor found', () => {
    const healthy: Step = { value: 0, check: 'passed', activity: 'healthy' }
    expect(signals([healthy, healthy, { value: 7, check: 'failed' }])).toEqual([])
  })

  it('looks past an attempt whose measure is missing', () => {
    expect(signals([...values(5, 5, 5), {}, { value: 5 }])).toEqual(['stagnation'])
  })

  it('gives the same answer whatever order stored rows arrive in', () => {
    const attempts = replay([...values(10, 4, 9, 9, 9), {}])
    expect(findLoopAttemptSignals({ attempts: attempts.toReversed(), droppedAttempts: 0 })).toEqual(
      findLoopAttemptSignals({ attempts, droppedAttempts: 0 })
    )
  })

  it('reads the newest 200 attempts and counts every older one', () => {
    const attempts = replay(times(205, { value: 5 }))
    expect(findLoopAttemptSignals({ attempts, droppedAttempts: 7 })).toMatchObject([
      { signal: 'stagnation', olderAttemptsDropped: 12 }
    ])
  })
})
