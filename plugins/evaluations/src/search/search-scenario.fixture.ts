import { canonicalDigest, type JsonValue } from '../evidence/canonical-digest'
import { configurationDigest, type CandidateRef } from '../evidence/evidence-records'
import { searchObjectiveSchema, type SearchObjective } from '../evidence/search-objective'
import type { DevelopmentScore } from './search-score'
import { digest } from './frontier-scenario.fixture'
import { planDispatch } from './parallel-dispatch'
import type { OperationUsage } from './search-budget'
import { foldSearch, openSearch, type SearchEvent } from './search-fold'
import type { SearchInputs } from './search-outcome'
import type { SearchState } from './search-state'

export { digest }

const revision = (id: string, content: string) => ({ id, revision: 1, digest: content })

export type Artifact = {
  stages: { id: string; prompt: string; gate: string }[]
  scoring: string
}

export const artifact = (prompt: string, changes: Partial<Artifact> = {}): Artifact => ({
  stages: [{ id: 'review', prompt, gate: 'tests-pass' }],
  scoring: 'verified-defects',
  ...changes
})

const digestArtifact = (content: JsonValue) => ({
  definition: canonicalDigest('definition', content),
  contextPolicy: null
})

export const BASELINE = artifact('baseline')

const baselineConfiguration = {
  definition: revision('reviewer', digestArtifact(BASELINE).definition),
  contextPolicy: null
}

export const BASELINE_DIGEST = configurationDigest(baselineConfiguration)

export const candidateFor = (content: Artifact, id = 'candidate'): CandidateRef => ({
  id,
  configuration: {
    definition: revision(id, digestArtifact(content).definition),
    contextPolicy: null
  },
  parentDigest: BASELINE_DIGEST,
  capabilities: ['read']
})

export const PROTECTED = { evaluator: digest('1'), dataset: digest('2') }

export function objectiveWith(changes: Partial<SearchObjective> = {}): SearchObjective {
  return searchObjectiveSchema.parse({
    version: 1,
    id: 'objective-1',
    revision: 1,
    proposalId: 'proposal-1',
    author: { kind: 'agent', id: 'analyst' },
    baseline: {
      id: 'baseline',
      configuration: baselineConfiguration,
      parentDigest: digest('b'),
      capabilities: ['read']
    },
    cohort: { projectKey: 'folder:/work/project', taskClass: 'concurrency', risk: 'high' },
    dataset: revision('dataset', digest('c')),
    developmentDigest: digest('d'),
    scoring: revision('scoring', digest('e')),
    environment: digest('f'),
    targetMetricId: 'recall',
    targetValue: null,
    metrics: [
      {
        id: 'recall',
        unit: 'share',
        direction: 'maximize',
        tolerance: 0.01,
        limit: 0.8,
        category: 'quality',
        range: { min: 0, max: 1 }
      },
      {
        id: 'cost',
        unit: 'usd-micros',
        direction: 'minimize',
        tolerance: 0,
        limit: 2000,
        category: 'cost',
        range: null
      }
    ],
    constraints: ['no-critical-regression'],
    minimumUnits: 10,
    allowedChanges: [{ kind: 'prompt', path: '/stages/id=review/prompt' }],
    protectedPaths: ['/scoring', '/stages/*/gate'],
    protectedInputs: PROTECTED,
    limits: { costMicros: 10_000, activeMs: 100_000, attempts: 20, deadlineAt: 1_000_000 },
    stopAfterAttemptsWithoutProgress: 5,
    shortlistLimit: 3,
    ...changes
  })
}

export const POLICY = {
  models: ['model-a'],
  seed: 'seed-1',
  leaseMs: 1000,
  draftBound: { costMicros: 100, activeMs: 1000 },
  scoreBound: { costMicros: 50, activeMs: 500 },
  bounds: 'enforced',
  hardLimits: ['costMicros', 'activeMs']
} as const

export const PARALLEL = {
  ...POLICY,
  workers: 2,
  justification: { bottleneck: 'drafting waits on one worker', evidenceIds: ['verdict-1'] }
} as const

export const inputsFor = (objective: SearchObjective): SearchInputs => ({
  objective,
  baselineArtifact: BASELINE,
  digestArtifact
})

export type Result = {
  recall: number
  cost: number | null
  spread?: number
  samples?: number
  constraint?: 'passed' | 'failed' | 'unknown'
}

/** What a deterministic evaluator reports for one configuration. */
export function scoreFor(attemptId: string, candidateDigest: string, result: Result) {
  const { recall, cost, spread = 0, samples = 40, constraint = 'passed' } = result
  const evidence = [{ id: `report-${attemptId}`, digest: digest('9') }]
  const score: DevelopmentScore = {
    version: 1,
    attemptId,
    candidateDigest,
    baselineDigest: BASELINE_DIGEST,
    scoringDigest: digest('e'),
    developmentDigest: digest('d'),
    environment: digest('f'),
    evaluator: { kind: 'plugin', id: 'evaluator' },
    nature: 'measured',
    result: {
      configurationDigest: candidateDigest,
      constraints: [{ id: 'no-critical-regression', status: constraint, reason: null }],
      measurements: {
        recall: {
          value: recall,
          unit: 'share',
          uncertainty: { low: Math.max(0, recall - spread), high: Math.min(1, recall + spread) },
          samples,
          reason: null,
          evidence
        },
        cost: {
          value: cost,
          unit: 'usd-micros',
          uncertainty: cost === null ? null : { low: cost, high: cost },
          samples,
          reason: null,
          evidence
        }
      }
    },
    evidence: [
      {
        ...evidence[0],
        quality: 'reported',
        partition: 'development',
        nature: 'measured',
        origin: 'independent',
        observedAt: 1
      }
    ],
    evaluatedAt: 1
  }
  return score
}

export const BASELINE_SCORE = scoreFor('baseline', BASELINE_DIGEST, { recall: 0.85, cost: 1000 })

export const usage = (costMicros: number | null, activeMs: number | null = 10): OperationUsage =>
  costMicros === null
    ? { costMicros, quality: 'unavailable', activeMs, isFinal: false }
    : { costMicros, quality: 'reported', activeMs, isFinal: true }

export function startSearch(
  objective = objectiveWith(),
  policy: unknown = POLICY,
  baselineScore: unknown = BASELINE_SCORE
): SearchDriver {
  const inputs = inputsFor(objective)
  const opened = openSearch(inputs, { searchId: 'search-1', policy, baselineScore, now: 0 })
  if (!opened.ok) {
    throw new Error(opened.reasons.map(({ code }) => code).join())
  }
  return new SearchDriver(inputs, opened.state)
}

/** Folds events in order, as an owner would, and fails the test on an unexpected refusal. */
export class SearchDriver {
  constructor(
    readonly inputs: SearchInputs,
    public state: SearchState
  ) {}

  /** Codes of the reasons, after `refused:` when the event was turned away. */
  try(event: SearchEvent): string[] {
    const before = this.state
    const { state, outcome } = foldSearch(this.inputs, before, event)
    const codes = outcome.reasons.map(({ code, subject }) =>
      code === 'budget_refused' ? `${code}:${subject}` : code
    )
    if (!outcome.ok && state !== before) {
      throw new Error('a refused event changed the state')
    }
    this.state = state
    return outcome.ok ? codes : codes.map((code) => `refused:${code}`)
  }

  send(event: SearchEvent): void {
    const codes = this.try(event)
    if (codes.some((code) => code.startsWith('refused:'))) {
      throw new Error(`${event.type} ${codes.join()}`)
    }
  }

  plan(now = 1): string[] {
    const planned = planDispatch(this.inputs.objective, this.state, now)
    planned.forEach((attempt) => this.send({ type: 'plan-attempt', attempt, now }))
    return planned.map(({ attemptId }) => attemptId)
  }

  dispatch(attemptId: string, now = 1): void {
    const worker = { kind: 'agent' as const, id: `session-${attemptId}` }
    this.send({ type: 'dispatch-draft', attemptId, worker, scratchId: `scratch-${attemptId}`, now })
  }

  draft(attemptId: string, content: Artifact, cost: number | null = 80, now = 2): string[] {
    return this.try({
      type: 'record-draft',
      attemptId,
      draft: candidateFor(content, `draft-${attemptId}`),
      artifact: content,
      protectedInputs: PROTECTED,
      usage: usage(cost),
      now
    })
  }

  startScoring(attemptId: string, now = 3): void {
    this.send({ type: 'reserve-score', attemptId, now })
    this.send({ type: 'dispatch-score', attemptId, now })
  }

  score(attemptId: string, result: Result, cost: number | null = 40, now = 4): string[] {
    const { candidate } = this.state.attempts[attemptId]
    if (!candidate) {
      throw new Error('no_candidate_to_score')
    }
    const candidateDigest = configurationDigest(candidate.configuration)
    return this.try({
      type: 'record-score',
      attemptId,
      score: scoreFor(attemptId, candidateDigest, result),
      usage: usage(cost),
      now
    })
  }

  /** One whole attempt in the first free lane. */
  run(content: Artifact, result: Result): string {
    const [attemptId] = this.plan()
    this.dispatch(attemptId)
    if (this.draft(attemptId, content).length === 0) {
      this.startScoring(attemptId)
      this.score(attemptId, result)
    }
    return attemptId
  }

  stop(now = 10): void {
    this.send({ type: 'cancel', reason: 'cancelled', now })
  }

  freeze(now = 11): string[] {
    return this.try({ type: 'freeze', shortlistId: 'shortlist-1', now })
  }
}
