import {
  configurationDigest,
  type Actor,
  type ConfigurationRef
} from '../evidence/evidence-records'
import { evaluationVerdictDigest } from '../evidence/evaluation-verdict'
import { VERDICT_DOCUMENT } from '../experiments/experiment-run'
import type { EvaluationRecords, StateKey } from '../records/evaluation-records'
import { readableRecords } from '../records/readable-records.fixture'
import { EvaluationsDb } from '../store/evaluations-db'
import type { Approval } from './approval-checks'
import { checkDeployment } from './deployment-check'
import {
  COHORT,
  configuration,
  deployment,
  FOLLOW_UP,
  outcomeOf,
  qualification,
  START,
  verdictFor,
  WINDOW
} from './deployment-fixtures'
import type { Deployment } from './deployment-record'
import {
  advancePhase,
  createDeployment,
  recordDecision,
  stopDeployment
} from './deployment-service'
import type { QualificationEvidence } from './qualification'
import type { Assignment } from './run-assignment'
import { ScriptedOwner } from './scripted-owner.fixture'
import type { OutcomeSource } from './selection-owner'
import type { ShadowReviewer } from './shadow-reviewer'
import { readDeployment } from './stored-deployment'

export const PROJECT = COHORT.projectKey
export const MINUTE = 60_000
export const person: Actor = { kind: 'user', id: 'owner' }
export const reviewerSession: Actor = { kind: 'agent', id: 'review-session' }
export const failedCheck = { constraints: [{ id: 'permissions', status: 'failed' as const }] }

export const codesOf = (result: { ok?: boolean; reasons?: { code: string }[] }): string[] =>
  (result.reasons ?? []).map(({ code }) => code)

/** A step whose process died never answers. */
export const orDead = async <T>(step: Promise<T>): Promise<T | 'dead'> =>
  Promise.race([
    step,
    new Promise<'dead'>((resolve) => {
      setImmediate(() => resolve('dead'))
    })
  ])

const nobody = (): never => {
  throw new Error('no_shadow_reviews_here')
}
const reviewer: ShadowReviewer = {
  enforcesLimits: true,
  start: nobody,
  find: nobody,
  observe: nobody,
  result: nobody,
  stop: nobody
}

export const candidateOf = (
  ref: ConfigurationRef,
  parentDigest = deployment.candidate.parentDigest
): Deployment['candidate'] => ({ ...deployment.candidate, configuration: ref, parentDigest })

/** One new database and one execution owner, on a clock that only the test moves. */
export class DeploymentScene {
  readonly db = new EvaluationsDb(null)
  records: EvaluationRecords
  readonly owner = new ScriptedOwner()
  outcomes: OutcomeSource = this.owner.outcomeSource
  private actions = 0

  constructor() {
    this.records = readableRecords(this.db)
    this.putVerdict(qualification.verdict)
  }

  restart(): void {
    this.records = readableRecords(this.db)
  }

  putVerdict(verdict: QualificationEvidence['verdict']): void {
    if (verdict) {
      const digest = evaluationVerdictDigest(verdict)
      this.records.putDocument(PROJECT, VERDICT_DOCUMENT, digest, verdict, 1)
    }
  }

  evidenceFor(
    ref: ConfigurationRef,
    change: Parameters<typeof verdictFor>[2] = {}
  ): QualificationEvidence {
    const id = `verdict-${ref.definition.digest[0]}`
    const verdict = verdictFor(ref, { correct: 0.9, cost: 90 }, { id, ...change })
    this.putVerdict(verdict)
    return { ...qualification, verdict }
  }

  /** What `running` needs for a candidate that is tried on top of a promoted one. */
  onTopOf(
    prior: ConfigurationRef,
    candidate: ConfigurationRef
  ): [Partial<Deployment>, QualificationEvidence] {
    const digest = configurationDigest(prior)
    const { baseline } = verdictFor(candidate, { correct: 0.9, cost: 90 })
    return [
      {
        candidate: candidateOf(candidate, digest),
        parent: { ...deployment.parent, digest },
        prior
      },
      this.evidenceFor(candidate, { baseline: { ...baseline, configurationDigest: digest } })
    ]
  }

  /** A failed check that is only reported after the run was called good. */
  correct({ runId }: Pick<Assignment, 'runId'>): void {
    this.owner.outcomes.set(
      runId,
      outcomeOf(runId, this.owner.now, {
        ...failedCheck,
        outcomeId: `${runId}-correction`,
        supersedes: `${runId}-outcome`
      })
    )
  }

  create(
    operationId = 'create-1',
    change: Partial<Deployment> = {},
    { projectKey = PROJECT, actor = deployment.createdBy } = {}
  ) {
    const draft = { ...deployment, ...change }
    return createDeployment(this.records, { projectKey, operationId, draft }, actor, START)
  }

  open(operationId?: string, change?: Partial<Deployment>, actor?: Actor) {
    const created = this.create(operationId, change, { actor })
    if (!created.ok) {
      throw new Error(codesOf(created).join())
    }
    return this.follow(created.key)
  }

  damage({ stateId }: StateKey): void {
    this.db.db
      .prepare(
        "UPDATE evaluation_states SET state_json = '{}' WHERE state_id = ? AND kind = 'deployment'"
      )
      .run(stateId)
  }

  drawnIn(arm: Assignment['arm'], deploymentId?: string): Assignment[] {
    return this.owner.drawn.filter(
      (entry) =>
        entry.arm === arm && (deploymentId === undefined || entry.deploymentId === deploymentId)
    )
  }

  follow(key: StateKey) {
    const { owner } = this
    const clock = { now: () => owner.now }
    const ports = () => ({ owner, outcomes: this.outcomes })
    const read = () => readDeployment(this.records, key)
    const action = () => ({
      operationId: `${key.stateId.slice(-8)}-${(this.actions += 1)}`,
      expectedRevision: read().revision
    })
    const decide = (
      phase: Approval['phase'],
      kind: Approval['kind'],
      actor: Actor,
      change: Partial<Parameters<typeof recordDecision>[2]> = {}
    ) =>
      recordDecision(
        this.records,
        key,
        {
          ...action(),
          kind,
          phase,
          decision: 'approved',
          subjectDigest: this.records.state(key)?.documentDigest ?? '',
          expiresAt: START + 60 * WINDOW,
          decidedAt: owner.now,
          ...change
        },
        actor,
        owner.now
      )
    const steps = {
      key,
      read,
      action,
      decide,
      phase: () => read().lifecycle.phase,
      codes: () => codesOf(read().lifecycle),
      sends: () => this.records.sends(key),
      approve: (phase: Approval['phase'], change: Parameters<typeof decide>[3] = {}) => {
        for (const [kind, actor] of [
          ['review', reviewerSession],
          ['owner', person]
        ] as const) {
          const decided = decide(phase, kind, actor, change)
          if (!decided.ok) {
            throw new Error(codesOf(decided).join())
          }
        }
      },
      start: (evidence = qualification, by = action()) =>
        advancePhase(this.records, ports(), key, by, { type: 'start-limited', evidence }, clock),
      promote: (by = action()) =>
        advancePhase(this.records, ports(), key, by, { type: 'promote' }, clock),
      stop: (operationId = action().operationId, actor = person) =>
        stopDeployment(this.records, key, operationId, actor, owner.now),
      check: () => checkDeployment(this.records, { ...ports(), reviewer }, key, clock),
      wait: (ms = MINUTE) => {
        owner.now += ms
        return steps.check()
      },
      /** Draws both arms full, reports every run and waits for the end of the window. */
      finish: async () => {
        const startedAt = owner.now
        const own = (arm: Assignment['arm']) => this.drawnIn(arm, key.stateId)
        while (Math.min(own('candidate').length, own('baseline').length) < 60) {
          owner.startRun(`${key.stateId}-task-${owner.drawn.length}`)
        }
        owner.now = startedAt + FOLLOW_UP
        for (const { runId } of [...own('candidate'), ...own('baseline')]) {
          owner.outcomes.set(runId, outcomeOf(runId, owner.now))
        }
        await steps.check()
        owner.now = startedAt + WINDOW
      }
    }
    return steps
  }

  async running(operationId?: string, change?: Partial<Deployment>, evidence = qualification) {
    const trial = this.open(operationId, change)
    trial.approve('limited')
    const started = await trial.start(evidence)
    if (trial.phase() !== 'limited') {
      throw new Error(`not_running:${codesOf(started).join()}`)
    }
    return trial
  }

  /** A clean trial that is ready to be promoted. */
  async promotable(...input: Parameters<DeploymentScene['running']>) {
    const trial = await this.running(...input)
    await trial.finish()
    return trial
  }

  async promoted(...input: Parameters<DeploymentScene['running']>) {
    const trial = await this.promotable(...input)
    trial.approve('promotion')
    const result = await trial.promote()
    if (trial.phase() !== 'promoted') {
      throw new Error(`not_promoted:${codesOf(result).join()}`)
    }
    return trial
  }
}

/** The configuration that a second deployment tries on top of the first one. */
export const NEXT = configuration('e', 'd')
