import type { PullRequestObservation } from '@quirky/plugin-sdk'
import { StoredLoops } from '../loops/loop-store'
import { DAY_MS } from '../overview/run-overview'
import { reconcileOutcomes, type CheckpointSources } from '../outcomes/outcome-checkpoints'
import { OutcomeCollector } from '../outcomes/outcome-collection'
import { observationId, OutcomeLedger, type NewCharge } from '../outcomes/outcome-ledger'
import { buildOutcomeReport, type Cohort } from '../outcomes/outcome-report'
import type { OutcomeRule } from '../outcomes/outcome-rule'
import {
  createPipelineRunClient,
  type ProviderRun,
  type ProviderStage
} from '../pipeline-run-client'
import { EvaluationsDb } from '../store/evaluations-db'
import { RunObservations } from '../store/run-observations'
import { syncRunHistory } from '../sync/run-history-sync'
import { VerificationLedger } from '../verification/verification-ledger'
import {
  fixtureRun,
  fixtureStage,
  RunHistoryFixture,
  unavailableCost,
  type FixtureEvidence
} from './run-history-fixture'

/** Two hours after the first synthetic run starts. */
const START = Date.parse('2026-08-01T12:00:00.000Z')
const COMMIT = 'c'.repeat(40)

export const usd = (micros: string): ProviderRun['cost'] => ({
  currency: 'USD',
  micros,
  quality: 'reported'
})

export const OUTCOME_RULE: OutcomeRule = {
  windowDays: 7,
  requireChecks: true,
  requireReview: true,
  qualityBar: null,
  laborRate: null,
  allocateExperiments: false
}

/** One launched issue and how far it got. FAB-172's release fixture can be written in this form. */
export type DeliveryRecord = {
  issue: string
  run: Partial<ProviderRun> & { runId: string }
  stages: ProviderStage[]
  reviews?: FixtureEvidence['reviews']
  /** The pull request that was merged, if one was. */
  merged?: number
}

const passed = [{ outcome: 'passed' as const, commit: COMMIT, at: '2026-08-01T10:25:00.000Z' }]
const ended = { status: 'completed' as const, finishedAt: '2026-08-01T10:30:00.000Z' }

/** Made up for this plugin. They are not the records of a real worker. */
export const SYNTHETIC_DELIVERY_RECORDS: DeliveryRecord[] = [
  {
    issue: 'SHOP-1',
    run: { runId: 'run-no-worker', status: 'stopped', cost: unavailableCost },
    stages: [fixtureStage({ status: 'pending', checks: [], sessions: [] })]
  },
  {
    issue: 'SHOP-2',
    run: { runId: 'run-interrupted', status: 'stopped', cost: usd('1000000') },
    stages: [fixtureStage({ checks: [] })]
  },
  {
    issue: 'SHOP-3',
    run: { runId: 'run-undelivered', ...ended, cost: usd('2000000') },
    stages: [fixtureStage()],
    reviews: passed
  },
  {
    issue: 'SHOP-4',
    run: { runId: 'run-delivered', ...ended, cost: usd('4000000') },
    stages: [fixtureStage()],
    reviews: passed,
    merged: 4
  }
]

/** The plugin's own collection, storage and report over synthetic runs, under a clock a test sets. */
export class DeliveryOutcomeFixture {
  clock = START
  readonly db: EvaluationsDb
  ledger: OutcomeLedger
  observations: RunObservations
  verification: VerificationLedger
  collector: OutcomeCollector

  constructor(
    private readonly directory: string | null = null,
    rule: OutcomeRule = OUTCOME_RULE,
    readonly provider = new RunHistoryFixture(),
    readonly project = 'project:shop'
  ) {
    this.provider.runsVersion = 2
    this.db = new EvaluationsDb(directory)
    this.ledger = new OutcomeLedger(this.db, this.project)
    this.observations = new RunObservations(this.db)
    this.verification = new VerificationLedger(this.db, this.project)
    this.collector = new OutcomeCollector(
      this.ledger,
      this.observations,
      this.verification,
      () => this.clock
    )
    if (this.ledger.rules().length === 0) {
      this.ledger.write(() => {
        this.ledger.addRule(rule, 'owner', this.clock)
        this.ledger.setTracking(true)
      })
    }
  }

  /** The same stored data opened by a new process. */
  restart(): DeliveryOutcomeFixture {
    this.close()
    const next = new DeliveryOutcomeFixture(
      this.directory,
      OUTCOME_RULE,
      this.provider,
      this.project
    )
    next.clock = this.clock
    return next
  }

  close(): void {
    this.db.close()
  }

  passDays(days: number): void {
    this.clock += days * DAY_MS
  }

  commit(
    issue: string | null,
    run: DeliveryRecord['run'],
    { stages = [fixtureStage()], ...evidence }: FixtureEvidence & { stages?: ProviderStage[] } = {}
  ): void {
    this.provider.commit(this.project, fixtureRun(run.runId, { ...ended, ...run }), stages)
    this.provider.evidence.set(run.runId, {
      ...(issue ? { tracker: { namespace: 'linear', id: issue, uid: null } } : {}),
      reviews: passed,
      ...evidence
    })
  }

  async sync(): Promise<void> {
    const client = createPipelineRunClient({ send: this.provider.send }, Date.now() + 10_000)
    this.observations.requestFullList(this.project)
    await syncRunHistory({
      observations: this.observations,
      client,
      projectKey: this.project,
      now: () => this.clock
    })
    await this.collector.readRuns(client)
  }

  pullRequest(
    number: number,
    pr: Partial<PullRequestObservation['pr']>,
    body: string | null = ''
  ): void {
    this.collector.observePullRequest(
      {
        projectKey: this.project,
        worktreeId: 'app',
        body,
        pr: {
          number,
          title: 'A change',
          url: `https://github.com/shop/app/pull/${number}`,
          headRefName: `change-${number}`,
          state: 'open',
          checksStatus: 'success',
          ...pr
        }
      },
      'repo-app'
    )
  }

  async seed(records: readonly DeliveryRecord[]): Promise<void> {
    for (const { issue, run, stages, reviews = [] } of records) {
      this.commit(issue, run, { stages, reviews })
    }
    await this.sync()
    for (const { issue, merged } of records) {
      if (merged !== undefined) {
        this.pullRequest(merged, { state: 'merged', headRefName: `${issue}-fix` })
      }
    }
  }

  /** Recorded now for work done at the start, unless the charge says when. */
  charge(
    charge: Pick<NewCharge, 'operationId' | 'issueKey' | 'kind' | 'micros'> &
      Partial<Pick<NewCharge, 'occurredAt'>>
  ): void {
    this.ledger.write(() =>
      this.ledger.charge({
        occurredAt: START,
        ...charge,
        currency: charge.micros === null ? null : 'USD',
        source: 'manual',
        evidence: null,
        by: 'owner',
        note: 'From the invoice.',
        recordedAt: this.clock
      })
    )
  }

  /** What a person records about an issue now, also of something that happened before. */
  say(issue: string, fact: string, value = 'found', occurredAt = this.clock): string {
    const id = observationId(issue, fact, value, this.clock)
    this.ledger.write(() =>
      this.ledger.observe({
        id,
        subject: { kind: 'issue', key: `linear:${issue}` },
        fact,
        value,
        source: 'manual',
        evidence: null,
        by: 'owner',
        note: 'Read the issue.',
        occurredAt,
        recordedAt: this.clock
      })
    )
    return id
  }

  reconcile(sources: CheckpointSources): Promise<void> {
    return reconcileOutcomes({
      ledger: this.ledger,
      observations: this.observations,
      sources,
      now: () => this.clock,
      deadline: Infinity
    })
  }

  build(cohort: Partial<Cohort> = {}) {
    const [current] = this.ledger.rules()
    if (!current) {
      throw new Error('Expected a rule')
    }
    return buildOutcomeReport(
      this.ledger.records(),
      this.observations.runs(this.project),
      current.rule,
      { from: null, to: null, ...cohort },
      this.clock,
      new StoredLoops(this.db, this.project).loopsByIssue()
    )
  }

  issue(id: string) {
    const found = this.build().issues.find((issue) => issue.id === id)
    if (!found) {
      throw new Error(`No outcome for ${id}`)
    }
    return found
  }
}
