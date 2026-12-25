import type { ResourceDerivationRequest, ResourceSourceView } from '@quirky/plugin-sdk'
import { describe, expect, it } from 'vitest'
import type { LiveCheck, LiveRunCost, LiveStage, LiveVerification } from './run-delivery-sources'
import { deriveRunDelivery } from './run-delivery'

type Readable = Extract<ResourceSourceView, { records: unknown }>
type Sources = Record<'run' | 'cost' | 'verification', ResourceSourceView>

const AT = '2026-12-14T10:00:00.000Z'
const LATER = '2026-12-14T11:00:00.000Z'
const usd = (micros: string) => ({ currency: 'USD', micros, quality: 'reported' as const })
const run = { runId: 'run_1', status: 'completed', currentStageId: null, startedAt: AT }

function stage(ordinal: number, change: Partial<LiveStage> = {}): LiveStage {
  const stageId = ['reproduce', 'build', 'review'][ordinal]!
  const idle = { attempts: 0, round: 0, pendingDecision: null }
  return { stageId, name: stageId, ordinal, status: 'passed', ...idle, ...change }
}
function check(change: Partial<LiveCheck> = {}): LiveCheck {
  const member = { memberId: 'member', hostId: 'local', outcome: 'verified' as const }
  return { ...member, attempt: 1, round: 0, digest: 'new', at: AT, ...change }
}
function verified(
  ordinal: number,
  checks: LiveCheck[],
  change: Partial<LiveVerification> = {}
): LiveVerification {
  const { stageId } = stage(ordinal)
  const gate = {
    check: 'tests-pass',
    testsBaseline: false,
    passedBy: 'gate' as const,
    hasNewerWork: false
  }
  return { stageId, ordinal, ...gate, checks, ...change }
}

function source(values: object[], change: Partial<Readable> = {}): Readable {
  return {
    state: 'current',
    schema: 1,
    revision: 7,
    freshness: { observedAt: 1, staleAt: null },
    coverage: { state: 'complete', missing: [] },
    records: values.map((value) => {
      const ordinal = 'ordinal' in value ? `stage.${value.ordinal}` : 'run'
      return { id: ordinal, value: { ...value } }
    }),
    ...change
  }
}
const stages = (...items: LiveStage[]) => source([{ ...run, finishedAt: LATER }, ...items])
const costs = (cost: LiveRunCost['cost'], ...split: LiveRunCost['stages']) =>
  source([{ runId: 'run_1', cost, stages: split }])

/** A completed run whose first stage reproduced a bug and whose build passed on the newest commit. */
const GREEN: Sources = {
  run: stages(stage(0), stage(1)),
  cost: costs(usd('4500'), { stageId: 'build', cost: usd('4500') }),
  verification: source([
    verified(0, [check({ digest: 'base' })], { testsBaseline: true }),
    verified(1, [check({ at: LATER })])
  ])
}

function derive(change: Partial<Sources> = {}) {
  const sources: ResourceDerivationRequest['sources'] = { ...GREEN, ...change }
  const { records, missing } = deriveRunDelivery({
    type: 'run-delivery',
    key: 'run_1',
    schema: 1,
    sources
  })
  const valueOf = (id: string) => records.find((record) => record.id === id)?.value
  return { records, missing, summary: valueOf('summary'), build: valueOf('stage.1') }
}

describe('verification', () => {
  it('counts a pass on the newest commit, and a reproduction on the commit before the fix', () => {
    expect(derive().summary).toMatchObject({
      delivery: 'verified',
      progress: { done: 2, total: 2 },
      verification: { state: 'verified', verified: 2, required: 2 }
    })
  })

  const verification = (...items: LiveVerification[]) => ({ verification: source(items) })
  const reproduced = verified(0, [check({ digest: 'base' })], { testsBaseline: true })
  it.each<[string, Partial<Sources>]>([
    ['the run is stale', { run: { ...stages(stage(0), stage(1)), state: 'stale' } }],
    ['the run is unavailable', { run: { state: 'unavailable' } }],
    ['the evidence is stale', { verification: { ...source([]), state: 'stale' } }],
    ['the evidence is withheld', { verification: { state: 'withheld' } }],
    ['the evidence is missing', { verification: { state: 'missing' } }],
    [
      'the evidence is partial',
      {
        verification: source([reproduced, verified(1, [check()])], {
          coverage: { state: 'partial', missing: ['checks'] }
        })
      }
    ],
    ['the evidence leaves a stage out', verification(reproduced)],
    [
      'the evidence is of another commit of the run',
      { verification: source([reproduced, verified(1, [check()])], { revision: 6 }) }
    ]
  ])('decides nothing when %s', (_name, change) => {
    expect(derive(change).summary).toMatchObject({ delivery: 'unknown' })
  })

  it.each<[string, string, Partial<Sources>]>([
    ['of an earlier attempt', 'stale', { run: stages(stage(0), stage(1, { attempts: 1 })) }],
    ['of an earlier round', 'stale', { run: stages(stage(0), stage(1, { round: 1 })) }],
    [
      'of a stage that is open again',
      'stale',
      { run: stages(stage(0), stage(1, { status: 'open' })) }
    ],
    [
      'on a commit that a later stage replaced',
      'stale',
      {
        run: stages(stage(0), stage(1), stage(2)),
        ...verification(
          reproduced,
          verified(1, [check({ digest: 'old' })]),
          verified(2, [check({ at: LATER })])
        )
      }
    ],
    [
      'that an agent worked after, in a stage without a check',
      'stale',
      {
        run: stages(stage(0), stage(1), stage(2)),
        ...verification(
          reproduced,
          verified(1, [check()]),
          verified(2, [], { check: null, passedBy: 'approved', hasNewerWork: true })
        )
      }
    ],
    [
      'that only one of two members has',
      'failed',
      verification(
        reproduced,
        verified(1, [check(), check({ memberId: 'other', outcome: 'failed' })])
      )
    ],
    [
      'that nobody could prove',
      'unverified',
      verification(reproduced, verified(1, [check({ outcome: 'unverified', digest: null })]))
    ],
    [
      'whose workspace changed after it',
      'stale',
      verification(reproduced, verified(1, [check({ outcome: 'stale' })]))
    ],
    [
      'when no workspace held anything to check',
      'unverified',
      verification(reproduced, verified(1, [check({ outcome: 'skipped' })]))
    ],
    [
      'that the owner waived',
      'unverified',
      verification(reproduced, verified(1, [], { passedBy: 'approved' }))
    ]
  ])('doesn’t count a pass %s', (_name, state, change) => {
    const { summary, build } = derive(change)
    expect(summary).toMatchObject({ delivery: 'unverified' })
    expect(build).toMatchObject({ verification: { state } })
  })

  it('lets a workspace with nothing to check pass beside a proven one', () => {
    const skipped = check({ memberId: 'other', outcome: 'skipped' })
    const { summary, build } = derive(verification(reproduced, verified(1, [check(), skipped])))
    expect(summary).toMatchObject({ delivery: 'verified' })
    expect(build).toMatchObject({
      verification: { state: 'verified', checks: [{ state: 'verified' }, { state: 'unverified' }] }
    })
  })

  it('counts work before the newest check as tested, and a lone reproduction as no test of the fix', () => {
    const approved = { check: null, passedBy: 'approved' as const, hasNewerWork: true }
    expect(
      derive(verification(verified(0, [], approved), verified(1, [check()]))).summary
    ).toMatchObject({ delivery: 'verified' })
    expect(derive(verification(reproduced, verified(1, [], approved))).summary).toMatchObject({
      delivery: 'unverified'
    })
  })

  it('claims no proof for a run whose gates ask for none', () => {
    const { summary } = derive(
      verification(verified(0, [], { check: null }), verified(1, [], { check: null }))
    )
    expect(summary).toMatchObject({
      delivery: 'unverified',
      verification: { state: null, verified: 0, required: 0 }
    })
  })
})

it('gives the same result in whatever order the records arrive', () => {
  const reversed = (view: ResourceSourceView): ResourceSourceView =>
    'records' in view ? { ...view, records: view.records.toReversed() } : view
  const sorted = ({ records }: ReturnType<typeof derive>) =>
    records.toSorted((a, b) => a.id.localeCompare(b.id))
  const { run: runs, verification } = GREEN
  expect(sorted(derive({ run: reversed(runs), verification: reversed(verification) }))).toEqual(
    sorted(derive())
  )
})

it('takes the total cost as reported instead of adding the stages up', () => {
  const split = [
    { stageId: 'reproduce', cost: usd('1000') },
    { stageId: 'build', cost: { ...usd('900'), currency: 'EUR' } }
  ]
  const mixed = { currency: null, micros: null, quality: 'unavailable' as const }
  const { summary, build, missing } = derive({ cost: costs(mixed, ...split) })
  expect(summary).toMatchObject({ delivery: 'verified', cost: mixed })
  expect(build).toMatchObject({ cost: { currency: 'EUR', micros: '900' } })
  expect(missing).toEqual(['cost.micros'])
  expect(derive().missing).toEqual([])
  expect(derive({ cost: { state: 'withheld' } }).summary).not.toHaveProperty('cost')
})
