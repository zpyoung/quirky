import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  configurationDigest,
  type Actor,
  type CandidateRef,
  type RevisionRef
} from '../evidence/evidence-records'
import { evaluationVerdictDigest, type EvaluationVerdict } from '../evidence/evaluation-verdict'
import {
  bindingDigestOf,
  measuredBindingOf,
  saveMeasuredBinding,
  saveMeasuredTrial
} from '../experiments/measured-approval'
import { TRIAL_CONTRACTS, type TrialAccessSupport } from '../experiments/measured-guarantees'
import type { EvaluationRecords } from '../records/evaluation-records'
import { readableRecords } from '../records/readable-records.fixture'
import { buildCohortFrontier, intendedCandidate } from '../search/cohort-frontier'
import {
  frontierEntriesFrom,
  intendedCandidateDigest,
  type FrontierRules
} from '../search/frontier-records'
import { EvaluationsDb } from '../store/evaluations-db'
import { handoffToDeployment, type DeploymentHandoffInput } from './deployment-handoff'
import {
  approveLiveTrial,
  assignUnit,
  deploymentKey,
  loadDeployment,
  openDeployment,
  qualifyDeployment,
  recordOutcome,
  rollbackDeployment
} from './deployment-store'
import type { CurrentProviderObservation } from './deployment-observation'

const sha = (character: string): string => character.repeat(64)

// Synthetic fixtures: a fake-probe binding chain for handoff tests, never measured evidence.
const SYNTHETIC_SUPPORT: TrialAccessSupport = {
  isolated: true,
  workspaceWrites: 'confined',
  filesOutsideWorkspace: 'denied',
  hardCostCap: true
}
const bindingFixture = () =>
  measuredBindingOf({
    planDigest: sha('9'),
    datasetExperimentId: 'dataset-1',
    agent: 'omp',
    model: 'synthetic-model',
    effort: null,
    costMicros: 1_000,
    activeMs: 60_000,
    probe: {
      contracts: Object.fromEntries(TRIAL_CONTRACTS.map((name) => [name, 1])),
      support: SYNTHETIC_SUPPORT
    },
    by: owner,
    at: 100,
    expiresAt: 100_000
  })
const syntheticObservation = (verdict: EvaluationVerdict): CurrentProviderObservation => ({
  projectKey: 'folder:/work',
  experimentId: verdict.experimentId,
  verdictId: verdict.id,
  verdictDigest: evaluationVerdictDigest(verdict),
  planDigest: verdict.planDigest,
  providersDigest: verdict.basis.providers ?? sha('5'),
  bindingDigest: bindingDigestOf(bindingFixture()),
  agent: 'omp',
  model: 'synthetic-model',
  sessionId: 'session-fixture-1',
  observedAt: 0
})
const rev = (id: string, character: string): RevisionRef => ({
  id,
  revision: 1,
  digest: sha(character)
})
const owner: Actor = { kind: 'user', id: 'owner' }
const priorRef: CandidateRef = {
  id: 'prior-1',
  configuration: { definition: rev('prior-def', 'a'), contextPolicy: null },
  parentDigest: sha('0'),
  capabilities: ['tools:read']
}
const priorDigest = configurationDigest(priorRef.configuration)
const candidateRef: CandidateRef = {
  id: 'candidate-1',
  configuration: { definition: rev('candidate-def', 'b'), contextPolicy: null },
  parentDigest: priorDigest,
  capabilities: ['tools:read']
}
const candidateDigest = configurationDigest(candidateRef.configuration)
const otherRef: CandidateRef = {
  id: 'other-1',
  configuration: { definition: rev('other-def', 'c'), contextPolicy: null },
  parentDigest: priorDigest,
  capabilities: ['tools:read']
}
const otherDigest = configurationDigest(otherRef.configuration)
const scoring = rev('scoring', 'e')

const rulesOf = (origin: 'launched' | 'recorded'): FrontierRules => ({
  version: 1,
  id: 'frontier-1',
  basis: {
    cohort: { projectKey: 'folder:/work', taskClass: 'bug-fix', risk: 'high' },
    dataset: rev('dataset', '2'),
    partition: 'validation',
    scoring,
    environment: sha('4'),
    providers: sha('5'),
    resourceLimits: sha('6')
  },
  nature: 'measured',
  origin,
  metrics: [
    {
      id: 'recall',
      unit: 'share',
      direction: 'maximize',
      tolerance: 0,
      limit: null,
      category: 'quality',
      range: { min: 0, max: 1 }
    },
    {
      id: 'cost',
      unit: 'usd-micros',
      direction: 'minimize',
      tolerance: 0,
      limit: null,
      category: 'cost',
      range: null
    },
    {
      id: 'time',
      unit: 'ms',
      direction: 'minimize',
      tolerance: 0,
      limit: null,
      category: 'latency',
      range: null
    }
  ],
  constraints: ['permissions'],
  minimumUnits: 30,
  uncertainty: 'supported-only',
  fixedAt: 5
})

const measured = (value: number, unit: string, id: string) => ({
  value,
  unit,
  uncertainty: { low: value, high: value },
  samples: 40,
  reason: null,
  evidence: [{ id, digest: null }]
})

function verdictOf(
  candidateDigest: string,
  [recall, cost, time]: [number, number, number],
  id: string,
  rules: FrontierRules
): EvaluationVerdict {
  return {
    version: 1,
    id,
    experimentId: 'experiment-1',
    planDigest: sha('9'),
    shortlistDigest: null,
    basis: rules.basis,
    nature: 'measured',
    origin: rules.origin,
    outcome: 'eligible',
    candidate: {
      configurationDigest: candidateDigest,
      constraints: [{ id: 'permissions', status: 'passed', reason: null }],
      measurements: {
        recall: measured(recall, 'share', id),
        cost: measured(cost, 'usd-micros', id),
        time: measured(time, 'ms', id)
      }
    },
    baseline: {
      configurationDigest: priorDigest,
      constraints: [{ id: 'permissions', status: 'passed', reason: null }],
      measurements: {
        recall: measured(0.85, 'share', id),
        cost: measured(5_000_000, 'usd-micros', id),
        time: measured(900_000, 'ms', id)
      }
    },
    effects: {},
    coverage: { units: 40, plannedPairs: 40, completePairs: 40, omittedPairs: 0 },
    reasons: [],
    evidenceIds: [id],
    evaluator: { kind: 'plugin', id: 'evaluator-1' },
    startedAt: 6,
    decidedAt: 10
  }
}

function scenario(origin: 'launched' | 'recorded' = 'launched') {
  const rules = rulesOf(origin)
  const verdictC = verdictOf(candidateDigest, [0.95, 1_200_000, 300_000], 'verdict-c', rules)
  const verdictO = verdictOf(otherDigest, [0.98, 4_500_000, 720_000], 'verdict-o', rules)
  const built = buildCohortFrontier({
    rules,
    entries: [...frontierEntriesFrom(verdictC, null), ...frontierEntriesFrom(verdictO, null)],
    baselineDigest: priorDigest,
    events: [],
    builtAt: 20
  })
  if (!built.ok) {
    throw new Error(JSON.stringify(built.reasons))
  }
  const named = intendedCandidate(
    built.frontier,
    { mode: 'ask', order: [], chosenId: candidateDigest, incumbentId: null },
    { namedBy: owner, frozenAt: 30 }
  )
  if (!named.ok) {
    throw new Error(JSON.stringify(named.reasons))
  }
  return { record: built.frontier, intended: named.intended, verdicts: [verdictC, verdictO] }
}

function inputOf(
  base: ReturnType<typeof scenario>,
  change: Partial<DeploymentHandoffInput> = {}
): DeploymentHandoffInput {
  return {
    record: base.record,
    intended: base.intended,
    verdicts: base.verdicts,
    deploymentId: 'deployment-1',
    name: 'Candidate rollout',
    author: { kind: 'agent', id: 'proposer' },
    candidate: candidateRef,
    prior: priorRef,
    scoring,
    shortlistDigest: null,
    reviewer: { actor: owner, decisionId: 'review-1', decidedAt: 100, expiresAt: 100_000 },
    budget: { currency: 'USD', costMicros: 1_000_000, activeMs: 3_600_000 },
    minimumUnits: 10,
    observationWindowMs: 86_400_000,
    liveTrialPercent: 50,
    criticalConstraints: ['permissions'],
    now: 200,
    ...change
  }
}

const codesOf = (result: ReturnType<typeof handoffToDeployment>): string[] =>
  result.ok ? [] : result.reasons.map(({ code }) => code)

it('hands the intended candidate to a deployment frozen on the pinned candidate, prior and scoring', () => {
  const base = scenario()
  const handed = handoffToDeployment(inputOf(base))
  expect(handed.ok).toBe(true)
  if (!handed.ok) {
    throw new Error(JSON.stringify(handed.reasons))
  }
  expect(handed.frozen.plan).toMatchObject({
    candidateDigest,
    priorDigest,
    scoring
  })
  expect(handed.intendedDigest).toBe(intendedCandidateDigest(base.intended))
})

it('refuses a changed candidate, a replaced frontier, recorded evidence and a simulated verdict', () => {
  const base = scenario()
  expect(codesOf(handoffToDeployment(inputOf(base, { candidate: otherRef })))).toContain(
    'handoff_candidate_changed'
  )
  expect(
    codesOf(
      handoffToDeployment(
        inputOf(base, { intended: { ...base.intended, frontierDigest: sha('0') } })
      )
    )
  ).toContain('handoff_frontier_changed')
  const recorded = scenario('recorded')
  expect(codesOf(handoffToDeployment(inputOf(recorded)))).toContain('evidence_recorded')
  const simulated = { ...base.verdicts[0], nature: 'simulated' as const }
  expect(codesOf(handoffToDeployment(inputOf(base, { verdicts: [simulated] })))).toContain(
    'evidence_simulated'
  )
  expect(codesOf(handoffToDeployment(inputOf(base, { verdicts: [] })))).toContain(
    'handoff_verdict_missing'
  )
})

it('refuses a scoring rule other than the frontier’s', () => {
  const base = scenario()
  expect(
    codesOf(handoffToDeployment(inputOf(base, { scoring: rev('other-scoring', 'f') })))
  ).toContain('deployment_scoring_changed')
})

it('qualifies a shortlisted candidate only on its untouched-holdout verdict', () => {
  const base = scenario()
  const shortlist = sha('7')
  const holdout: EvaluationVerdict = {
    ...base.verdicts[0],
    id: 'verdict-holdout',
    shortlistDigest: shortlist,
    basis: { ...base.verdicts[0].basis, partition: 'holdout' }
  }
  // The validation verdict alone cannot carry a search candidate live.
  expect(codesOf(handoffToDeployment(inputOf(base, { shortlistDigest: shortlist })))).toContain(
    'deployment_shortlist_changed'
  )
  // The frozen shortlist’s holdout verdict, saved outside the frontier’s own evidence, can.
  const handed = handoffToDeployment(
    inputOf(base, { shortlistDigest: shortlist, verdicts: [...base.verdicts, holdout] })
  )
  expect(handed.ok).toBe(true)
  if (handed.ok) {
    expect(handed.frozen.plan.shortlistDigest).toBe(shortlist)
  }
})

let db: EvaluationsDb
let records: EvaluationRecords
beforeEach(() => {
  db = new EvaluationsDb(null)
  records = readableRecords(db)
})
afterEach(() => db.close())

it('trial and rollback on the genuine pinned input restore the prior selection once', () => {
  const base = scenario()
  const handed = handoffToDeployment(inputOf(base))
  if (!handed.ok) {
    throw new Error(JSON.stringify(handed.reasons))
  }
  const key = deploymentKey('folder:/work', 'deployment-1')
  const dispatcher: Actor = { kind: 'plugin', id: 'dispatcher' }
  records.transaction(() => {
    saveMeasuredBinding({ records, projectKey: 'folder:/work' }, 'experiment-1', bindingFixture())
    saveMeasuredTrial(
      { records, projectKey: 'folder:/work' },
      {
        version: 1,
        experimentId: 'experiment-1',
        sendOperationId: 'send-1',
        trialOperationId: 'trial-1',
        ordinal: 0,
        caseId: 'case-1',
        armId: 'candidate-1',
        repeat: 1,
        workspaceId: 'workspace-1',
        bindingDigest: bindingDigestOf(bindingFixture()),
        hostWorkspaceId: 'host-ws-1',
        sessionId: 'session-fixture-1',
        model: 'synthetic-model',
        phase: 'sealed',
        problem: null,
        spendMicros: 1,
        durationMs: 1,
        inputDigest: sha('1'),
        at: 100
      },
      true
    )
  })
  expect(openDeployment(records, 'folder:/work', handed.frozen, 200)).toMatchObject({ ok: true })
  expect(loadDeployment(records, key)?.state.selectionDigest).toBe(priorDigest)
  expect(qualifyDeployment(records, key, base.verdicts[0], owner, 201)).toMatchObject({
    ok: true
  })
  expect(approveLiveTrial(records, key, owner, 202, false)).toMatchObject({ ok: true })
  expect(loadDeployment(records, key)?.state.selectionDigest).toBe(candidateDigest)
  const first = assignUnit(
    records,
    key,
    'unit-1',
    dispatcher,
    210,
    syntheticObservation(base.verdicts[0]),
    false
  )
  if (!first.ok) {
    throw new Error('assignment_refused')
  }
  expect(
    recordOutcome(records, key, 'unit-1', { kind: 'passed', costMicros: 100 }, dispatcher, 212)
  ).toMatchObject({
    ok: true
  })
  const second = assignUnit(
    records,
    key,
    'unit-2',
    dispatcher,
    213,
    syntheticObservation(base.verdicts[0]),
    false
  )
  if (!second.ok) {
    throw new Error('assignment_refused')
  }
  expect(rollbackDeployment(records, key, owner, 220)).toMatchObject({ ok: true, isNew: true })
  const rolledBack = loadDeployment(records, key)?.state
  expect(rolledBack?.phase).toBe('rolled-back')
  expect(rolledBack?.selectionDigest).toBe(priorDigest)
  expect(rolledBack?.assignments.map(({ arm }) => arm)).toEqual([
    first.assignment.arm,
    second.assignment.arm
  ])
  expect(rollbackDeployment(records, key, owner, 230)).toMatchObject({ ok: true, isNew: false })
  expect(
    recordOutcome(records, key, 'unit-2', { kind: 'critical', costMicros: 50 }, dispatcher, 240)
  ).toMatchObject({ ok: true })
  const afterLate = loadDeployment(records, key)?.state
  expect(afterLate?.phase).toBe('rolled-back')
  expect(afterLate?.selectionDigest).toBe(priorDigest)
  expect(afterLate?.assignments[1].outcome).toMatchObject({
    kind: 'critical',
    afterRollback: true
  })
})
