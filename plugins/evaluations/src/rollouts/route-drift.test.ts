import { describe, expect, it } from 'vitest'
import { approveRoute, type ApprovedRoute } from './approved-route'
import {
  approvedRoute,
  CANDIDATE,
  COHORT,
  FOLLOW_UP,
  outcomeOf,
  PRIOR,
  promoted,
  PROVIDERS,
  QUALITY,
  sha,
  START,
  verdictFor
} from './deployment-fixtures'
import type { LiveOutcome } from './live-outcome'
import {
  assessRouteDrift,
  reinstateRoute,
  suspendRoute,
  type DriftPolicy,
  type RouteRun
} from './route-drift'

const route = approvedRoute()
const policy: DriftPolicy = {
  metrics: [QUALITY],
  constraints: ['permissions'],
  confidence: 0.95,
  minimumUnits: 20,
  followUpMs: FOLLOW_UP,
  providerDigests: { 'provider-a': PROVIDERS, 'provider-b': PROVIDERS }
}
const runs = (
  provider: string,
  count: number,
  outcome: Partial<LiveOutcome> = {},
  change: Partial<RouteRun> = {}
): RouteRun[] =>
  Array.from({ length: count }, (_, index) => {
    const runId = `${provider}-${index}`
    return {
      runId,
      taskId: runId,
      cohort: COHORT,
      configuration: CANDIDATE,
      provider,
      assignedAt: START,
      outcome: outcomeOf(runId, START + FOLLOW_UP, outcome),
      ...change
    }
  })
const bad = { measurements: { correct: { value: 0, quality: 'reported' as const } } }
const earlier = [...runs('provider-a', 40), ...runs('provider-b', 40)]
const assess = (recent: RouteRun[]) => assessRouteDrift({ route, earlier, recent, policy })

describe('drift', () => {
  it('suspends for the provider that got worse and leaves the other one clear', () => {
    const drift = assess([...runs('provider-a', 40, bad), ...runs('provider-b', 40)])
    expect(drift).toMatchObject({
      status: 'suspend',
      providers: [
        { provider: 'provider-a', status: 'suspend', reasons: [{ code: 'quality_worse' }] },
        { provider: 'provider-b', status: 'keep' }
      ]
    })
    expect(suspendRoute(route, drift, START)).toMatchObject({
      status: 'suspended',
      suspension: { provider: 'provider-a', at: START }
    })
  })

  it('suspends at once for a changed provider or a confirmed critical failure', () => {
    const code = (outcome: Partial<LiveOutcome>) =>
      assess(runs('provider-a', 1, outcome)).providers[0]?.reasons[0]?.code
    expect(code({ providers: sha('9') })).toBe('provider_drift')
    expect(code({ constraints: [{ id: 'permissions', status: 'failed' }] })).toBe(
      'critical_regression'
    )
  })

  it('stays unknown on few or missing outcomes, and suspends nothing for that', () => {
    const missing = runs('provider-a', 40).map((entry) => ({ ...entry, outcome: null }))
    for (const recent of [[], runs('provider-a', 2, bad), missing]) {
      const drift = assess(recent)
      expect(drift.status).toBe('unknown')
      expect(suspendRoute(route, drift, START)).toBe(route)
    }
  })

  it('does not call a route clear when nobody reported its mandatory constraints', () => {
    const silent = runs('provider-a', 40, { constraints: [] })
    expect(assess([...silent, ...runs('provider-b', 40)])).toMatchObject({
      status: 'unknown',
      providers: [
        { status: 'unknown', reasons: [{ code: 'constraint_unknown', subject: 'permissions' }] },
        { status: 'keep' }
      ]
    })
  })

  it('ignores runs of another cohort or configuration', () => {
    const harder = runs('provider-a', 40, bad, { cohort: { ...COHORT, taskClass: 'migration' } })
    const other = runs('provider-a', 40, bad, { configuration: PRIOR })
    expect(assess([...harder, ...other]).status).toBe('unknown')
  })
})

describe('reinstating', () => {
  const suspended = suspendRoute(route, assess(runs('provider-a', 40, bad)), START)
  const fresh = verdictFor(
    CANDIDATE,
    { correct: 0.9, cost: 90 },
    { id: 'verdict-2', startedAt: START + 1, decidedAt: START + 2 }
  )
  const reinstate = (
    verdict: typeof fresh,
    providers: string | null = PROVIDERS,
    from: ApprovedRoute = suspended
  ) => {
    const result = reinstateRoute(from, verdict, { providers, now: START + 3 })
    return result.ok ? result.route.status : result.reasons.map(({ code }) => code)
  }

  it('needs an eligible experiment that started after the suspension', () => {
    expect(reinstate(fresh)).toBe('approved')
    expect(reinstate({ ...fresh, startedAt: START })).toEqual(['evidence_not_fresh'])
    expect(reinstate({ ...fresh, outcome: 'inconclusive' })).toEqual(['verdict_inconclusive'])
    expect(reinstate(fresh, sha('9'))).toEqual(['provider_drift'])
    expect(reinstate(fresh, null)).toEqual(['provider_drift'])
  })

  it('leaves a changed provider to a new deployment, also behind another cause', () => {
    const changed = runs('provider-b', 1, { providers: sha('9') })
    for (const recent of [changed, [...runs('provider-a', 40, bad), ...changed]]) {
      const drifted = suspendRoute(route, assess(recent), START)
      expect(reinstate(fresh, PROVIDERS, drifted)).toEqual(['new_deployment_needed'])
    }
  })

  it('does not approve the route again to get around the fresh evidence', () => {
    const { providers, mandatoryChecks } = route
    const terms = { providers, mandatoryChecks, expiresAt: START * 3 }
    const withdrawn = { ...route, status: 'withdrawn' as const }
    for (const stored of [suspended, withdrawn]) {
      expect(approveRoute(promoted, terms, stored)).toMatchObject({
        ok: false,
        reasons: [{ code: `route_${stored.status}` }]
      })
    }
    const back = reinstateRoute(suspended, fresh, { providers: PROVIDERS, now: START + 3 })
    const renewed = approveRoute(promoted, terms, back.ok ? back.route : null)
    expect(renewed).toMatchObject({ ok: true, route: { verdict: fresh, expiresAt: START * 3 } })
  })

  it('never brings back a withdrawn route', () => {
    expect(reinstate(fresh, PROVIDERS, { ...route, status: 'withdrawn' })).toEqual([
      'route_not_suspended'
    ])
  })
})
