import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { DatasetProblem, holdsSealedCases } from '../dataset/case-store'
import type { EvaluatorVault } from '../dataset/evaluator-vault'
import type { EvaluationsDb } from '../store/evaluations-db'
import {
  parseReviewPlan,
  planDigest,
  recordingSchema,
  reviewSpendSchema,
  type PlannedReview,
  type Recording,
  type ReviewPlan,
  type Spend
} from './review-plan'
import { findingSchema } from './review-report'

const experimentRow = z.object({
  review_id: z.string(),
  plan: z.string(),
  plan_digest: z.string(),
  refusals_json: z.string().transform((text) => z.array(z.string()).parse(JSON.parse(text))),
  state: z.enum(['planned', 'refused', 'approved', 'stopped', 'finished']),
  stop_reason: z.string().nullable(),
  experiment_id: z.string().nullable(),
  created_by: z.string(),
  created_at: z.number(),
  approved_by: z.string().nullable(),
  approved_at: z.number().nullable()
})
const reviewRow = z.object({
  review_id: z.string(),
  position: z.number(),
  experiment_id: z.string(),
  task_id: z.string(),
  arm_id: z.string(),
  repeat: z.number(),
  state: z.enum(['planned', 'opening', 'running', 'completed', 'incomplete']),
  workspace_id: z.string().nullable(),
  host_workspace_id: z.string().nullable(),
  session_id: z.string().nullable(),
  input: z.string().nullable(),
  report: z.string().nullable(),
  reason: z.string().nullable(),
  ran: z.number(),
  started_at: z.number().nullable(),
  deadline_at: z.number().nullable(),
  duration_ms: z.number().nullable(),
  spend_json: z.string().nullable()
})
const inputSchema = z.strictObject({
  digest: z.string(),
  commit: z.string(),
  /** Of the change file and the shared part of the brief. Only a started agent gets those. */
  material: z.string().optional()
})
const reportSchema = z.union([
  z.strictObject({ findings: z.array(findingSchema.safeExtend({ located: z.boolean() })) }),
  z.strictObject({ problem: z.string() })
])
const rulingSchema = z.discriminatedUnion('verdict', [
  /** `defectId` is one of the case, or one that an earlier ruling added. */
  z.strictObject({ verdict: z.literal('defect'), defectId: z.string(), note: z.string() }),
  z.strictObject({ verdict: z.literal('new-defect'), note: z.string() }),
  z.strictObject({ verdict: z.literal('false-alarm'), note: z.string() })
])

export type ReviewExperiment = {
  reviewId: string
  plan: ReviewPlan
  planDigest: string
  /** Why no reviewer may start. Nothing was registered or run. */
  refusals: string[]
  state: z.infer<typeof experimentRow>['state']
  stopReason: string | null
  experimentId: string | null
  createdBy: string
  createdAt: number
  approvedBy: string | null
  approvedAt: number | null
}
/** What a review was given, to prove that every arm got the same. */
export type ReviewInput = z.infer<typeof inputSchema>
export type StoredReport = z.infer<typeof reportSchema>
export type StoredReview = PlannedReview & {
  position: number
  state: z.infer<typeof reviewRow>['state']
  workspaceId: string | null
  hostWorkspaceId: string | null
  sessionId: string | null
  input: ReviewInput | null
  /** Null until it ends, and again once a case it quotes is erased. */
  report: StoredReport | null
  reason: string | null
  ran: boolean
  startedAt: number | null
  deadlineAt: number | null
  durationMs: number | null
  spend: Spend
}
export type Ruling = z.infer<typeof rulingSchema>
export type StoredRuling = Ruling & { groupId: string; by: string; at: number }
export type ReviewEnd = {
  state: 'completed' | 'incomplete'
  reason: string | null
  ran: boolean
  report: StoredReport | null
  durationMs: number | null
  spend: Spend
}

/** One project's reviewer experiments. Plans never change once stored. */
export class ReviewStore {
  constructor(
    private readonly store: EvaluationsDb,
    private readonly vault: EvaluatorVault,
    readonly projectKey: string
  ) {}

  transaction<T>(work: () => T): T {
    return this.store.transaction(work)
  }

  add(plan: ReviewPlan, refusals: readonly string[], by: string): string {
    const reviewId = `review-${randomUUID()}`
    const { runner } = plan
    const recordings = runner.kind === 'recorded' ? runner.recordings : []
    const kept =
      runner.kind === 'recorded' ? { ...plan, runner: { ...runner, recordings: [] } } : plan
    const isPublic = !holdsSealedCases(this.store)
    this.store.transaction(() => {
      this.store.db
        .prepare(
          `INSERT INTO reviewer_experiments(project_key, review_id, plan, plan_digest,
             refusals_json, state, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          this.projectKey,
          reviewId,
          this.vault.seal(JSON.stringify(kept), `${reviewId}/plan`, isPublic),
          planDigest(plan),
          JSON.stringify(refusals),
          refusals.length > 0 ? 'refused' : 'planned',
          by,
          Date.now()
        )
      for (const [ordinal, recording] of recordings.entries()) {
        this.store.db
          .prepare(
            `INSERT INTO reviewer_recordings(project_key, review_id, ordinal, recording)
             VALUES (?, ?, ?, ?)`
          )
          .run(
            this.projectKey,
            reviewId,
            ordinal,
            this.vault.seal(JSON.stringify(recording), `${reviewId}/recording`, isPublic)
          )
      }
    })
    return reviewId
  }

  /** Newest first. */
  list(): ReviewExperiment[] {
    return this.rows().map((row) => this.stored(row))
  }

  /** Counts that say nothing about a plan or a case, and need no key. */
  stateCounts(): Partial<Record<ReviewExperiment['state'], number>> {
    const counts: Partial<Record<ReviewExperiment['state'], number>> = {}
    for (const { state } of this.rows()) {
      counts[state] = (counts[state] ?? 0) + 1
    }
    return counts
  }

  approvedIds(): string[] {
    return this.rows()
      .filter(({ state }) => state === 'approved')
      .map((row) => row.review_id)
  }

  get(reviewId: string): ReviewExperiment {
    const row = this.rows().find((item) => item.review_id === reviewId)
    if (!row) {
      throw new DatasetProblem('review_not_found')
    }
    return this.stored(row)
  }

  /** By a number that stays the same when another recording is erased. */
  recordings(reviewId: string): Map<number, Recording> {
    const rows = this.store.db
      .prepare(
        `SELECT ordinal, recording FROM reviewer_recordings
         WHERE project_key = ? AND review_id = ? ORDER BY ordinal`
      )
      .all(this.projectKey, reviewId)
      .map((row) => z.object({ ordinal: z.number(), recording: z.string() }).parse(row))
    return new Map(
      rows.map(({ ordinal, recording }) => [
        ordinal,
        recordingSchema.parse(JSON.parse(this.vault.unseal(recording, `${reviewId}/recording`)))
      ])
    )
  }

  approve(
    reviewId: string,
    experimentId: string,
    order: readonly PlannedReview[],
    by: string
  ): void {
    this.store.transaction(() => {
      this.store.db
        .prepare(
          `UPDATE reviewer_experiments SET state = 'approved', experiment_id = ?, approved_by = ?,
             approved_at = ? WHERE project_key = ? AND review_id = ?`
        )
        .run(experimentId, by, Date.now(), this.projectKey, reviewId)
      const insert = this.store.db.prepare(
        `INSERT INTO reviewer_reviews(project_key, review_id, position, experiment_id, task_id,
           arm_id, repeat) VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      for (const [position, { taskId, armId, repeat }] of order.entries()) {
        insert.run(this.projectKey, reviewId, position, experimentId, taskId, armId, repeat)
      }
    })
  }

  /** Saved first, so a comparison that can't end yet starts nothing more after a restart. */
  requestStop(reviewId: string, reason: string): void {
    this.store.transaction(() =>
      this.store.db
        .prepare(
          `UPDATE reviewer_experiments SET stop_reason = COALESCE(stop_reason, ?)
           WHERE project_key = ? AND review_id = ? AND state = 'approved'`
        )
        .run(reason, this.projectKey, reviewId)
    )
  }

  end(reviewId: string, state: 'stopped' | 'finished', reason: string | null = null): void {
    this.store.transaction(() =>
      this.store.db
        .prepare(
          `UPDATE reviewer_experiments SET state = ?, stop_reason = ?
           WHERE project_key = ? AND review_id = ? AND state = 'approved'`
        )
        .run(state, reason, this.projectKey, reviewId)
    )
  }

  /** In the random order in which they run. */
  reviews(reviewId: string): StoredReview[] {
    return this.store.db
      .prepare(
        'SELECT * FROM reviewer_reviews WHERE project_key = ? AND review_id = ? ORDER BY position'
      )
      .all(this.projectKey, reviewId)
      .map((row) => reviewRow.parse(row))
      .map((row) => {
        const place = `${reviewId}/${row.position}`
        return {
          position: row.position,
          taskId: row.task_id,
          armId: row.arm_id,
          repeat: row.repeat,
          state: row.state,
          workspaceId: row.workspace_id,
          hostWorkspaceId: row.host_workspace_id,
          sessionId: row.session_id,
          input:
            row.input === null
              ? null
              : inputSchema.parse(JSON.parse(this.vault.unseal(row.input, `${place}/input`))),
          report:
            row.report === null
              ? null
              : reportSchema.parse(JSON.parse(this.vault.unseal(row.report, `${place}/report`))),
          reason: row.reason,
          ran: row.ran === 1,
          startedAt: row.started_at,
          deadlineAt: row.deadline_at,
          durationMs: row.duration_ms,
          spend:
            row.spend_json === null ? null : reviewSpendSchema.parse(JSON.parse(row.spend_json))
        }
      })
  }

  /** Saved before the folder exists, so whatever a crash leaves behind can be found. */
  opening(reviewId: string, position: number, workspaceId: string): void {
    this.update(reviewId, position, { state: 'opening', workspace_id: workspaceId })
  }

  /** Saved before a reviewer starts, so one that did is never started twice. */
  running(
    reviewId: string,
    position: number,
    {
      input,
      isPublic,
      hostWorkspaceId,
      startedAt,
      deadlineAt
    }: {
      input: ReviewInput
      isPublic: boolean
      hostWorkspaceId: string | null
      startedAt: number
      deadlineAt: number
    }
  ): void {
    this.update(reviewId, position, {
      state: 'running',
      ran: 1,
      host_workspace_id: hostWorkspaceId,
      input: this.vault.seal(JSON.stringify(input), `${reviewId}/${position}/input`, isPublic),
      started_at: startedAt,
      deadline_at: deadlineAt
    })
  }

  started(
    reviewId: string,
    position: number,
    {
      sessionId,
      startedAt,
      deadlineAt
    }: { sessionId: string; startedAt: number; deadlineAt: number }
  ): void {
    this.update(reviewId, position, {
      session_id: sessionId,
      started_at: startedAt,
      deadline_at: deadlineAt
    })
  }

  /** Back in the queue, because nothing was started that can't be repeated. */
  unopened(reviewId: string, position: number): void {
    this.update(reviewId, position, {
      state: 'planned',
      workspace_id: null,
      session_id: null,
      ran: 0
    })
  }

  finish(reviewId: string, position: number, end: ReviewEnd, isPublic: boolean): void {
    this.update(reviewId, position, {
      state: end.state,
      reason: end.reason,
      ran: end.ran ? 1 : 0,
      report:
        end.report &&
        this.vault.seal(JSON.stringify(end.report), `${reviewId}/${position}/report`, isPublic),
      duration_ms: end.durationMs,
      spend_json: end.spend && JSON.stringify(end.spend)
    })
  }

  rulings(reviewId: string): StoredRuling[] {
    return this.store.db
      .prepare(
        `SELECT group_id, ruling, by, at FROM reviewer_rulings
         WHERE project_key = ? AND review_id = ? ORDER BY at, rowid`
      )
      .all(this.projectKey, reviewId)
      .map((row) =>
        z
          .object({ group_id: z.string(), ruling: z.string(), by: z.string(), at: z.number() })
          .parse(row)
      )
      .map((row) => ({
        ...rulingSchema.parse(
          JSON.parse(this.vault.unseal(row.ruling, `${reviewId}/${row.group_id}`))
        ),
        groupId: row.group_id,
        by: row.by,
        at: row.at
      }))
  }

  rule(
    { reviewId, experimentId }: { reviewId: string; experimentId: string },
    { groupId, taskId, isPublic }: { groupId: string; taskId: string; isPublic: boolean },
    ruling: Ruling,
    by: string
  ): void {
    this.store.transaction(() =>
      this.store.db
        .prepare(
          `INSERT INTO reviewer_rulings(project_key, review_id, group_id, experiment_id, task_id,
             ruling, by, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          this.projectKey,
          reviewId,
          groupId,
          experimentId,
          taskId,
          this.vault.seal(JSON.stringify(ruling), `${reviewId}/${groupId}`, isPublic),
          by,
          Date.now()
        )
    )
  }

  private update(
    reviewId: string,
    position: number,
    values: Partial<Omit<z.infer<typeof reviewRow>, 'review_id' | 'position'>>
  ): void {
    const columns = Object.keys(values)
    this.store.transaction(() =>
      this.store.db
        .prepare(
          `UPDATE reviewer_reviews SET ${columns.map((name) => `${name} = ?`).join(', ')}
           WHERE project_key = ? AND review_id = ? AND position = ?
             AND state NOT IN ('completed', 'incomplete')`
        )
        .run(
          ...Object.values(values).map((value) => value ?? null),
          this.projectKey,
          reviewId,
          position
        )
    )
  }

  private rows(): z.infer<typeof experimentRow>[] {
    return this.store.db
      .prepare(
        'SELECT * FROM reviewer_experiments WHERE project_key = ? ORDER BY created_at DESC, rowid DESC'
      )
      .all(this.projectKey)
      .map((row) => experimentRow.parse(row))
  }

  private stored(row: z.infer<typeof experimentRow>): ReviewExperiment {
    return {
      reviewId: row.review_id,
      plan: parseReviewPlan(JSON.parse(this.vault.unseal(row.plan, `${row.review_id}/plan`))),
      planDigest: row.plan_digest,
      refusals: row.refusals_json,
      state: row.state,
      stopReason: row.stop_reason,
      experimentId: row.experiment_id,
      createdBy: row.created_by,
      createdAt: row.created_at,
      approvedBy: row.approved_by,
      approvedAt: row.approved_at
    }
  }
}
