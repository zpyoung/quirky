import type { PullRequestObservation } from '@quirky/plugin-sdk'
import {
  ObservationDeadline,
  ProviderUnavailable,
  RunDetailUnavailable,
  type PipelineRunClient,
  type ProviderStage,
  type RunCorrelation,
  type RunReview,
  type RunSnapshot,
  type VerificationRecord
} from '../pipeline-run-client'
import { stageMayBeTruncated, type RunObservations } from '../store/run-observations'
import type { VerificationLedger } from '../verification/verification-ledger'
import { observationId, type OutcomeLedger } from './outcome-ledger'
import {
  identifyPullRequest,
  issueMentions,
  pullRequestIdentity,
  revertedPullRequest
} from './pull-request-identity'

const RUN_SOURCE = 'quirky.pipelines'
const HOST_SOURCE = 'quirky.pull-requests'
const NO_MENTIONS = { named: [], mentioned: [] }

/** Whether every check of the run last said verified. A skipped or waived one is not a pass. */
function verificationOf(stages: readonly ProviderStage[]): 'verified' | 'failed' | 'none' {
  const last = new Map<string, string>()
  for (const { stageId, checks } of stages) {
    for (const check of checks) {
      last.set(JSON.stringify([stageId, check.memberKey]), check.outcome)
    }
  }
  const outcomes = [...last.values()]
  if (outcomes.includes('failed')) {
    return 'failed'
  }
  return outcomes.length > 0 && outcomes.every((outcome) => outcome === 'verified')
    ? 'verified'
    : 'none'
}

/** Null when Pipelines can't show these. The rest of the run is still worth keeping. */
async function readVerification(client: PipelineRunClient, projectKey: string, runId: string) {
  try {
    return await client.verification(projectKey, runId)
  } catch (error) {
    if (
      error instanceof RunDetailUnavailable ||
      (error instanceof ProviderUnavailable && error.problem === 'unexpected_response')
    ) {
      return null
    }
    throw error
  }
}

/**
 * Null only when correlation is unavailable without a refusal: an older Pipelines with no
 * version 2 correlation, an answer that cannot be trusted, or a run detail Pipelines cannot
 * page. A denied or unreachable Pipelines propagates, so the collector records the refusal
 * and discards this run's pending reads instead of keeping the rest as if nothing changed.
 */
async function readCorrelation(client: PipelineRunClient, projectKey: string, runId: string) {
  try {
    return await client.correlation(projectKey, runId)
  } catch (error) {
    if (error instanceof RunDetailUnavailable) {
      return null
    }
    throw error
  }
}

type RunRecords = {
  correlation: RunCorrelation | null
  snapshot: RunSnapshot
  reviews: RunReview[] | null
  verification: (VerificationRecord | null)[] | null
}

export class OutcomeCollector {
  constructor(
    private readonly ledger: OutcomeLedger,
    private readonly observations: RunObservations,
    private readonly verification: VerificationLedger,
    private readonly now: () => number
  ) {}

  get isOn(): boolean {
    return (
      this.ledger.tracking().on && this.observations.observation(this.ledger.projectKey).observing
    )
  }

  /** Reads what each run was started for, who reviewed it and which commits and pull requests it made. */
  async readRuns(client: PipelineRunClient): Promise<void> {
    if (!this.isOn) {
      return
    }
    for (const runId of this.ledger.dueRunReads(this.now())) {
      const { projectKey } = this.ledger
      const run = this.observations.run(projectKey, runId)
      if (!run) {
        continue
      }
      let records: RunRecords | null = null
      let problem: ProviderUnavailable['problem'] | null = null
      try {
        records = {
          snapshot: await client.snapshot(projectKey, runId),
          reviews: await client.reviews(projectKey, runId),
          verification: await readVerification(client, projectKey, runId),
          correlation: await readCorrelation(client, projectKey, runId)
        }
      } catch (error) {
        if (error instanceof ObservationDeadline) {
          // Older runs must get their turn even if reading this one never fits in the time.
          this.ledger.write(() => {
            if (this.isOn) {
              this.ledger.delayRunRead(runId, this.now())
            }
          })
          return
        }
        if (error instanceof ProviderUnavailable) {
          problem = error.problem
        } else if (!(error instanceof RunDetailUnavailable)) {
          throw error
        }
      }
      this.ledger.write(() => {
        // Someone may have switched this off while Pipelines was answering.
        if (!this.isOn) {
          return
        }
        const stages = this.observations.stages(projectKey, runId)
        if (run.detailState === 'loaded') {
          this.saveProgress(runId, stages, run.detailTruncated)
        }
        if (records) {
          this.saveRecords(runId, records.snapshot, records.reviews ?? [])
          this.saveVerification(
            runId,
            records,
            stages,
            run.detailState === 'loaded' && !run.detailTruncated
          )
          const chargeIds = stages.flatMap(({ sessions }) =>
            sessions.flatMap(({ chargeId }) => (chargeId ? [chargeId] : []))
          )
          this.ledger.finishRunRead(runId, run.revision, chargeIds)
        } else {
          this.ledger.delayRunRead(runId, this.now())
        }
        if (records || problem) {
          this.ledger.recordSource('run_records', problem ?? 'ok')
        }
      })
      if (problem) {
        return
      }
    }
    this.ledger.write(() => this.matchPullRequests())
  }

  /** Anything that could be missing makes the run's checks partly unknown, never clean. */
  private saveVerification(
    runId: string,
    { snapshot, reviews, verification, correlation }: RunRecords,
    stages: readonly ProviderStage[],
    hasDetail: boolean
  ): void {
    const read = [...(reviews ?? []), ...(verification ?? [])].filter((record) => record !== null)
    const checks = read.filter(({ record }) => record === 'check').length
    const hasKnownWork =
      read.length > 0 ||
      stages.some(
        ({ checks: stageChecks, sessions }) => stageChecks.length > 0 || sessions.length > 0
      )
    // Absent correlation leaves completeness to the records themselves. A correlation that
    // Pipelines did show must be whole to count: never truncated, nothing unreadable, every
    // attempt complete, and not empty while the run plainly did work.
    const correlationWhole =
      correlation === null ||
      (!correlation.truncated &&
        correlation.unreadableKeys.length === 0 &&
        correlation.attempts.every(({ coverage }) => coverage === 'complete') &&
        (correlation.attempts.length > 0 || !hasKnownWork))
    const isWhole =
      hasDetail &&
      correlationWhole &&
      !stages.some(stageMayBeTruncated) &&
      snapshot.snapshot !== null &&
      reviews !== null &&
      verification !== null &&
      !verification.includes(null) &&
      checks >= stages.reduce((sum, stage) => sum + stage.checks.length, 0)
    this.verification.saveRun(
      runId,
      {
        records: read,
        coverage: isWhole ? 'complete' : 'partial',
        members: snapshot.snapshot?.members ?? [],
        correlation
      },
      this.now()
    )
  }

  private saveProgress(runId: string, stages: readonly ProviderStage[], truncated: boolean): void {
    const subject = { kind: 'run' as const, key: runId }
    const at = this.now()
    const seen = { subject, source: RUN_SOURCE, evidence: runId, occurredAt: at, recordedAt: at }
    const hasWorker = stages.some(({ sessions }) => sessions.length > 0)
    if (hasWorker || !truncated) {
      this.ledger.observeState({ ...seen, fact: 'worker', value: hasWorker ? 'started' : 'none' })
    }
    const isWhole = !truncated && !stages.some(stageMayBeTruncated)
    this.ledger.observeState({
      ...seen,
      fact: 'verification',
      value: isWhole ? verificationOf(stages) : 'unknown'
    })
  }

  private saveRecords(runId: string, run: RunSnapshot, reviews: readonly RunReview[]): void {
    const at = this.now()
    const subject = { kind: 'run' as const, key: runId }
    const said = { source: RUN_SOURCE, by: null, note: null }
    const snapshot = run.snapshot
    if (snapshot?.tracker) {
      const { namespace, id, uid } = snapshot.tracker
      this.ledger.link({
        ...said,
        kind: 'run-issue',
        from: runId,
        to: this.ledger.addIssue({ namespace, id, uid }, at),
        state: 'confirmed',
        evidence: runId,
        at
      })
    }
    for (const member of run.members ?? []) {
      if (member.finalCommit) {
        this.ledger.observeState({
          subject,
          fact: `commit:${member.key}`,
          value: member.finalCommit,
          source: RUN_SOURCE,
          evidence: runId,
          occurredAt: at,
          recordedAt: at
        })
      }
      if (member.review) {
        const { provider, repo, number } = member.review
        const { key } = pullRequestIdentity(provider, repo, number)
        const repoId = snapshot?.members.find((item) => item.key === member.key)?.repoId ?? null
        this.ledger.addPullRequest({ key, url: null, title: null, branch: null, repoId }, at)
        this.ledger.link({
          ...said,
          kind: 'run-pull-request',
          from: runId,
          to: key,
          state: 'confirmed',
          evidence: runId,
          at
        })
      }
    }
    for (const review of reviews) {
      const occurredAt = Date.parse(review.at)
      this.ledger.observe({
        ...said,
        id: observationId(RUN_SOURCE, runId, review.key),
        subject,
        fact: 'review',
        value: review.outcome,
        detail: {
          stageId: review.stageId,
          member: review.member.key,
          commit: review.commit,
          round: review.round,
          independent: review.independence === 'checked' && !review.relayed,
          findings: review.findings?.length ?? null
        },
        evidence: review.key,
        occurredAt: Number.isNaN(occurredAt) ? at : occurredAt,
        recordedAt: at
      })
    }
  }

  /** The host repeats these on every refresh, also out of order. */
  observePullRequest({ pr, body }: PullRequestObservation, repoId: string | null): void {
    const identity = identifyPullRequest(pr.url)
    if (!identity) {
      return
    }
    const branch = pr.headRefName ?? null
    const reverted = revertedPullRequest(body, identity)
    this.ledger.write(() => {
      if (!this.isOn) {
        return
      }
      const at = this.now()
      const seen = {
        subject: { kind: 'pull-request' as const, key: identity.key },
        source: HOST_SOURCE,
        evidence: pr.url,
        occurredAt: at,
        recordedAt: at
      }
      this.ledger.addPullRequest(
        {
          key: identity.key,
          url: pr.url,
          title: pr.title,
          branch,
          repoId,
          // A revert repeats the title it undoes, which names an issue it doesn't deliver.
          ...(reverted
            ? { mentions: NO_MENTIONS }
            : body === null
              ? {}
              : { mentions: issueMentions({ branch, title: pr.title, body }) })
        },
        at
      )
      this.ledger.observeState({ ...seen, fact: 'state', value: pr.state })
      this.ledger.observeState({ ...seen, fact: 'checks', value: pr.checksStatus })
      if (reverted && pr.state === 'merged') {
        this.ledger.observe({
          id: observationId(HOST_SOURCE, 'reverted', reverted.key, identity.key),
          subject: { kind: 'pull-request', key: reverted.key },
          fact: 'reverted',
          value: identity.key,
          source: HOST_SOURCE,
          evidence: pr.url,
          by: null,
          note: null,
          occurredAt: at,
          recordedAt: at
        })
      }
      this.matchPullRequests()
    })
  }

  /** One issue named in the branch or title is a link. Anything less certain waits for a person. */
  private matchPullRequests(): void {
    const issues = new Map<string, string[]>()
    for (const { id, key } of this.ledger.issues()) {
      const name = id.toUpperCase()
      issues.set(name, [...(issues.get(name) ?? []), key])
    }
    for (const { key, url, mentions } of this.ledger.pullRequests()) {
      const known = (ids: readonly string[]) => [
        ...new Set(ids.flatMap((id) => issues.get(id) ?? []))
      ]
      const named = known(mentions.named)
      const link = (to: string, state: 'proposed' | 'confirmed') =>
        this.ledger.link({
          kind: 'pull-request-issue',
          from: key,
          to,
          state,
          source: HOST_SOURCE,
          evidence: url,
          by: null,
          note: null,
          at: this.now()
        })
      for (const issue of named) {
        link(issue, named.length === 1 ? 'confirmed' : 'proposed')
      }
      for (const issue of known(mentions.mentioned)) {
        link(issue, 'proposed')
      }
    }
  }
}
