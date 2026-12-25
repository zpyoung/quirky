import type { EvaluationVerdict } from '../evidence/evaluation-verdict'
import {
  cohortKey,
  configurationDigest,
  type ConfigurationRef,
  type EvaluationMetric,
  type EvidenceRef
} from '../evidence/evidence-records'
import { shortlistFreezeDigest, type ShortlistFreeze } from '../evidence/search-objective'
import type { Approval } from './approval-checks'
import { approveRoute, type ApprovedRoute } from './approved-route'
import type { DeploymentUsage } from './deployment-budget'
import { deploymentDigest, type Deployment, type SelectionState } from './deployment-record'
import type { DeploymentState } from './deployment-state'
import type { LiveOutcome } from './live-outcome'
import type { QualificationEvidence } from './qualification'
import type { AssignableRun } from './run-assignment'

export const sha = (character: string): string => character.repeat(64)

export const configuration = (definition: string, contextPolicy: string): ConfigurationRef => ({
  definition: { id: 'bug-fix', revision: 1, digest: sha(definition) },
  contextPolicy: { id: 'handoff', revision: 1, digest: sha(contextPolicy) }
})

export const PRIOR = configuration('a', 'b')
export const CANDIDATE = configuration('c', 'd')
export const PROVIDERS = sha('5')
export const COHORT = { projectKey: 'project', taskClass: 'concurrency', risk: 'high' }

export const QUALITY: EvaluationMetric = {
  id: 'correct',
  unit: 'share',
  direction: 'maximize',
  tolerance: 0.3,
  limit: null,
  category: 'quality',
  range: { min: 0, max: 1 }
}
export const COST: EvaluationMetric = {
  id: 'cost',
  unit: 'usd-micros',
  direction: 'minimize',
  tolerance: 0,
  limit: null,
  category: 'cost',
  range: null
}

const DAY = 86_400_000
export const START = 100 * DAY
export const WINDOW = 10 * DAY
export const FOLLOW_UP = 5 * DAY
export const GRACE = DAY

export const deployment: Deployment = {
  version: 1,
  id: 'deployment-1',
  proposalId: 'proposal-1',
  origin: 'direct',
  cohort: COHORT,
  candidate: {
    id: 'candidate-1',
    configuration: CANDIDATE,
    parentDigest: configurationDigest(PRIOR),
    capabilities: ['read']
  },
  parent: { digest: configurationDigest(PRIOR), capabilities: ['read', 'write'] },
  prior: PRIOR,
  authors: [
    { kind: 'agent', id: 'proposer' },
    { kind: 'user', id: 'author' }
  ],
  createdBy: { kind: 'agent', id: 'proposer' },
  scoring: { id: 'scoring', revision: 1, digest: sha('3') },
  metrics: [QUALITY, COST],
  constraints: ['permissions'],
  exposure: {
    permille: 500,
    maximumRuns: 100,
    maximumUnreviewed: 100,
    endsAt: START + 40 * DAY
  },
  limits: { costMicros: 1_000_000, activeMs: null, concurrency: null },
  salt: 'salt-1',
  minimumUnitsPerArm: 20,
  shadow: 'not-applicable',
  observationWindowMs: WINDOW,
  followUpMs: FOLLOW_UP,
  confidence: 0.95,
  stopRules: { missingEvidenceRuns: 3, evidenceGraceMs: GRACE, providers: PROVIDERS },
  rollbackTriggers: ['reverted']
}

export const selection: SelectionState = {
  version: 1,
  cohortKey: cohortKey(COHORT) ?? '',
  revision: 7,
  active: PRIOR,
  trialDeploymentId: null
}

export const usage: DeploymentUsage = {
  costMicros: { spent: 1000, remaining: 900_000 },
  activeMs: null
}

export const approve = (
  phase: Approval['phase'],
  kind: Approval['kind'],
  change: Partial<Approval> = {},
  subject: Deployment = deployment
): Approval => ({
  version: 1,
  id: `${phase}-${kind}`,
  kind,
  phase,
  actor: { kind: 'user', id: `${kind}-person` },
  decision: 'approved',
  subjectDigest: deploymentDigest(subject),
  grantedAt: START - DAY,
  expiresAt: START + 60 * DAY,
  ...change
})

const arm = (ref: ConfigurationRef, correct: number, cost: number) => ({
  configurationDigest: configurationDigest(ref),
  constraints: [{ id: 'permissions', status: 'passed' as const, reason: null }],
  measurements: {
    correct: {
      value: correct,
      unit: 'share',
      uncertainty: { low: correct, high: correct },
      samples: 60,
      reason: null,
      evidence: []
    },
    cost: {
      value: cost,
      unit: 'usd-micros',
      uncertainty: { low: cost, high: cost },
      samples: 60,
      reason: null,
      evidence: []
    }
  }
})

export const verdictFor = (
  candidate: ConfigurationRef,
  { correct, cost }: { correct: number; cost: number },
  change: Partial<EvaluationVerdict> = {}
): EvaluationVerdict => ({
  version: 1,
  id: 'verdict-1',
  experimentId: 'experiment-1',
  planDigest: sha('1'),
  shortlistDigest: null,
  basis: {
    cohort: COHORT,
    dataset: { id: 'dataset', revision: 1, digest: sha('2') },
    partition: 'validation',
    scoring: deployment.scoring,
    environment: sha('4'),
    providers: PROVIDERS,
    resourceLimits: sha('6')
  },
  nature: 'measured',
  origin: 'launched',
  outcome: 'eligible',
  candidate: arm(candidate, correct, cost),
  baseline: arm(PRIOR, 0.8, 100),
  effects: {
    correct: {
      delta: {
        value: 0.1,
        unit: 'share',
        uncertainty: { low: -0.1, high: 0.3 },
        samples: 60,
        reason: null,
        evidence: []
      },
      relation: 'better',
      noWorse: true
    }
  },
  coverage: { units: 60, plannedPairs: 60, completePairs: 60, omittedPairs: 0 },
  reasons: [],
  evidenceIds: ['report-1'],
  evaluator: { kind: 'plugin', id: 'evaluator' },
  startedAt: START - 20 * DAY,
  decidedAt: START - 10 * DAY,
  ...change
})

export const qualification: QualificationEvidence = {
  verdict: verdictFor(CANDIDATE, { correct: 0.9, cost: 90 }),
  shortlist: null,
  holdoutUses: [],
  withdrawnDatasets: []
}

export const promoted: DeploymentState = {
  version: 1,
  deployment,
  phase: 'promoted',
  approvals: [],
  evaluators: [],
  evidenceAt: null,
  promotedAt: START,
  selection: null,
  restoreTo: PRIOR,
  command: null,
  trialStartedAt: START,
  stoppedAt: null,
  assignments: [],
  outcomes: [],
  exposedRunIds: [],
  reasons: [],
  history: [
    {
      event: {
        type: 'start-limited',
        eventId: 'start',
        at: START,
        selection,
        evidence: qualification
      },
      from: 'draft',
      to: 'starting-limited',
      reasons: [],
      command: null
    }
  ]
}

export function approvedRoute(): ApprovedRoute {
  const terms = {
    providers: ['provider-a', 'provider-b'],
    mandatoryChecks: [],
    expiresAt: START * 2
  }
  const made = approveRoute(promoted, terms, null)
  if (!made.ok) {
    throw new Error(made.reasons.map(({ code }) => code).join())
  }
  return made.route
}

const shortlist: ShortlistFreeze = {
  version: 1,
  id: 'shortlist-1',
  searchId: 'search-1',
  objectiveDigest: sha('7'),
  cohort: COHORT,
  candidates: [deployment.candidate],
  frozenAt: START - 30 * DAY
}
const direct = verdictFor(CANDIDATE, { correct: 0.9, cost: 90 })
const holdoutVerdict: EvaluationVerdict = {
  ...direct,
  shortlistDigest: shortlistFreezeDigest(shortlist),
  basis: { ...direct.basis, partition: 'holdout' }
}
/** A candidate from a search, checked once on an untouched holdout. */
export const holdoutQualification = {
  verdict: holdoutVerdict,
  shortlist,
  holdoutUses: [
    {
      datasetDigest: sha('2'),
      candidateDigest: configurationDigest(CANDIDATE),
      verdictId: holdoutVerdict.id,
      at: holdoutVerdict.decidedAt,
      exposedTo: []
    }
  ],
  withdrawnDatasets: []
}

export const run = (taskId: string, change: Partial<AssignableRun> = {}): AssignableRun => ({
  runId: `${taskId}-run`,
  taskId,
  cohort: COHORT,
  userChoice: null,
  isStarted: false,
  providers: PROVIDERS,
  ...change
})

export const evidence = (change: Partial<EvidenceRef> = {}): EvidenceRef => ({
  id: 'ci-report',
  digest: sha('8'),
  quality: 'reported',
  partition: 'live',
  nature: 'measured',
  origin: 'independent',
  observedAt: START,
  ...change
})

export const outcomeOf = (
  runId: string,
  observedAt: number,
  change: Partial<LiveOutcome> = {}
): LiveOutcome => ({
  version: 1,
  outcomeId: `${runId}-outcome`,
  runId,
  status: 'final',
  measurements: {
    correct: { value: 1, quality: 'reported' },
    cost: { value: 100, quality: 'reported' }
  },
  constraints: [{ id: 'permissions', status: 'passed' }],
  providers: PROVIDERS,
  evidence: [evidence({ observedAt })],
  observedAt,
  supersedes: null,
  ...change
})
