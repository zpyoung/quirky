import { evaluationVerdictDigest, type EvaluationVerdict } from '../evidence/evaluation-verdict'
import {
  fixtureArm,
  fixtureCases,
  fixturePlan,
  trialCost
} from '../experiments/experiment-fixtures'
import type { ExperimentPlan } from '../experiments/experiment-plan'
import { EvaluationRecords, type StateKey } from '../records/evaluation-records'
import { RECORDS_SCHEMA } from '../records/records-schema'
import { EvaluationsDb } from '../store/evaluations-db'
import type { AnalysisSettings } from './analysis-record'
import { advanceAnalysis, startAnalysis, type AnalysisStart } from './analysis-run'
import { noteCurrentParent } from './proposal-advance'
import { listFindings } from './proposal-agent-views'
import type { HostFacts, ProposalCommand } from './proposal-command-events'
import {
  applyProposalCommand,
  decideProposal,
  type CommandAnswer,
  type Person,
  type PersonDecision
} from './proposal-commands'
import { draftProposal, type DraftAnswer, type DraftHost } from './proposal-drafting'
import {
  ANALYST,
  AS_OF,
  CANDIDATE,
  COHORT,
  draft,
  harmfulRuns,
  objective,
  OWNER,
  PARENT,
  PARENT_ARTIFACT,
  PARENT_DIGEST,
  snapshotOf,
  STALE_COMPLETION,
  STORED_CANDIDATE,
  TASK_SUCCESS,
  verdict,
  WINDOW
} from './proposal-fixtures'
import type { Proposal } from './proposal-record'
import { loadProposal, proposalDigest, proposalKey } from './proposal-store'
import { proposalHistoryEvent } from './proposal-views'

export const PROJECT = COHORT.projectKey
export const NOW = 20_000
export const FACTS: HostFacts = { currentParent: PARENT_DIGEST, searchAvailable: true }
export const AT_DESK: Person = {
  actor: { kind: 'user', id: OWNER.id },
  via: 'desktop-panel',
  decidedAt: NOW
}

export const SETTINGS: AnalysisSettings = {
  groupBy: ['taskClass', 'risk'],
  contrasts: [{ kind: 'presence' }],
  metrics: [TASK_SUCCESS],
  minimumTasks: 10,
  minimumCoverage: 0.8,
  confidence: 0.95,
  confounderShareGap: 0.3
}

export const analysisStart = (changes: Partial<AnalysisStart> = {}): AnalysisStart => ({
  projectKey: PROJECT,
  trigger: 'manual',
  schedule: { enabled: false },
  requestedBy: OWNER,
  window: WINDOW,
  patterns: [STALE_COMPLETION],
  settings: SETTINGS,
  budget: { limitMicros: 100, remainingMicros: 100, remainingIsUpperBound: false },
  ...changes
})

/** Fits `proposal-1`, whether it is a direct change or a search. */
export function planFor(
  experimentId: string,
  changes: Partial<ExperimentPlan> = {},
  costMicros = 400
): ExperimentPlan {
  const base = fixturePlan()
  const { dataset, scoring, environment, metrics } = objective()
  const arm = (armId: string, candidate: typeof PARENT) => fixtureArm(armId, { candidate })
  return {
    ...base,
    experimentId,
    basis: { ...base.basis, cohort: COHORT, dataset, scoring, environment },
    baseline: arm('baseline', PARENT),
    candidates: [arm('candidate', CANDIDATE)],
    cases: fixtureCases(20, { cohort: COHORT }),
    metrics: [
      { definition: metrics[0], role: 'primary', caseKinds: null, failureValue: 0 },
      {
        definition: { ...TASK_SUCCESS, id: 'false-alarms', direction: 'minimize' },
        role: 'guardrail',
        caseKinds: null,
        failureValue: 1
      },
      { definition: trialCost, role: 'observed', caseKinds: null, failureValue: null }
    ],
    limits: {
      ...base.limits,
      experiment: { ...base.limits.experiment, costMicros },
      perArm: { ...base.limits.perArm, costMicros: costMicros / 2 },
      perTrial: { ...base.limits.perTrial, costMicros: 10 }
    },
    ...changes
  }
}

function openDatabase(): EvaluationsDb {
  const db = new EvaluationsDb(null)
  db.db.exec(RECORDS_SCHEMA)
  return db
}

let operations = 0

/** A project whose proposals live in a real store. Each command gets its own operation ID. */
export class StoredProposals {
  readonly records: EvaluationRecords
  readonly key: StateKey
  /** A test may put its own clock here. */
  clock: { now: number } = { now: NOW }

  constructor(
    readonly db = openDatabase(),
    proposalId = 'proposal-1'
  ) {
    this.records = new EvaluationRecords(db)
    this.key = proposalKey(PROJECT, proposalId)
  }

  /** Another proposal of the same project. */
  other(proposalId: string): StoredProposals {
    return new StoredProposals(this.db, proposalId)
  }

  private nextId(): string {
    operations += 1
    return `operation-${operations}`
  }

  /** Saves nothing, as when the worker dies just before it commits. */
  dyingRecords(): EvaluationRecords {
    const { db } = this
    return new EvaluationRecords({
      db: db.db,
      transaction: (work) =>
        db.transaction(() => {
          work()
          throw new Error('worker_died')
        })
    })
  }

  finding(): string {
    const observed = snapshotOf(harmfulRuns())
    const started = startAnalysis(this.records, analysisStart(), observed, AS_OF)
    if (!started.ok) {
      throw new Error(started.reasons[0].code)
    }
    advanceAnalysis(this.records, started.key, { now: () => AS_OF, deadline: Infinity })
    return listFindings(this.records, PROJECT, {}).items[0].id
  }

  draft(
    request: { operationId?: string; findingId?: string; draft?: unknown } = {},
    host: Partial<DraftHost> = {},
    records = this.records
  ): DraftAnswer {
    const input = {
      operationId: this.nextId(),
      findingId: this.finding(),
      draft: draft(),
      ...request
    }
    return draftProposal(records, PROJECT, input, {
      proposer: ANALYST,
      origin: 'run-analysis',
      parent: { current: PARENT, artifact: PARENT_ARTIFACT },
      candidate: STORED_CANDIDATE,
      evidence: [],
      protectedPaths: ['/stages/*/gate'],
      observed: snapshotOf(harmfulRuns()),
      now: AS_OF,
      ...host
    })
  }

  get stored() {
    const stored = loadProposal(this.records, this.key)
    if (stored === null) {
      throw new Error('proposal_missing')
    }
    return stored
  }

  get proposal(): Proposal {
    return this.stored.proposal
  }

  /** The newest history entry with its facts. */
  get lastEvent(): unknown {
    const eventId = this.proposal.history.at(-1)?.eventId ?? ''
    return proposalHistoryEvent(this.records, this.key, eventId)
  }

  apply(
    command: ProposalCommand,
    request: { operationId?: string; expectedRevision?: number } = {},
    facts: Partial<HostFacts> = {},
    records = this.records
  ): CommandAnswer {
    return applyProposalCommand(
      records,
      this.key,
      {
        operationId: this.nextId(),
        expectedRevision: this.stored.revision,
        command,
        ...request
      },
      { actor: OWNER, facts: { ...FACTS, ...facts }, now: this.clock.now }
    )
  }

  decide(
    decision: { type: 'authorize'; budgetMicros: number } | { type: 'dismiss'; reason: string },
    request: { operationId?: string; expectedRevision?: number; shownDigest?: string } = {},
    person: Person = AT_DESK
  ): CommandAnswer {
    const { shownDigest = proposalDigest(this.proposal), ...rest } = request
    const shown: PersonDecision = { ...decision, shownDigest }
    return decideProposal(
      this.records,
      this.key,
      {
        operationId: this.nextId(),
        expectedRevision: this.stored.revision,
        decision: shown,
        ...rest
      },
      person,
      this.clock.now
    )
  }

  noteParent(currentParent: string): void {
    noteCurrentParent(this.records, this.key, currentParent, this.clock.now)
  }

  /** Saves results where the experiment runner saves its own. */
  judge(changes: Partial<EvaluationVerdict> = {}): EvaluationVerdict {
    const planDigest = this.proposal.links.planDigests.at(-1) ?? ''
    const result = verdict(planDigest, {
      shortlistDigest: this.proposal.links.shortlistDigest,
      ...changes
    })
    const digest = evaluationVerdictDigest(result)
    this.records.transaction(() => {
      this.records.putDocument(PROJECT, 'verdict', digest, result, NOW)
      this.records.putDocument(PROJECT, 'experiment-verdicts', planDigest, [digest], NOW)
    })
    return result
  }

  /** Drafted, authorized for 800 and queued with a plan that may spend 400. */
  queued(input: { draft?: unknown; plan?: unknown } = {}): this {
    const { plan = planFor('experiment-1'), ...request } = input
    accepted(this.draft(request))
    accepted(this.apply({ type: 'submit' }))
    accepted(this.decide({ type: 'authorize', budgetMicros: 800 }))
    accepted(this.apply({ type: 'queue', plan }))
    return this
  }
}

export function accepted<T extends { ok: boolean }>(answer: T): Extract<T, { ok: true }> {
  if (!isAccepted(answer)) {
    throw new Error(JSON.stringify(answer))
  }
  return answer
}

function isAccepted<T extends { ok: boolean }>(answer: T): answer is Extract<T, { ok: true }> {
  return answer.ok
}

export const codesOf = (
  answer: { ok: true } | { ok: false; reasons: { code: string }[] }
): string[] => (answer.ok ? [] : answer.reasons.map(({ code }) => code))
