import { z } from 'zod'
import type {
  NewLoopObservation,
  ObservationValue
} from '../../shared/fork-loops/adaptive-observation'
import type { LoopCriticReviewView } from '../../shared/fork-loops/loop-agent-report'
import { readCriticAnswer, type CriticReading } from '../../shared/fork-loops/loop-critic-answer'
import type { LoopCriticReview } from '../../shared/fork-loops/loop-critic-gate'
import { CRITIC_SIGNAL_ID } from '../../shared/fork-loops/loop-critic-hold'
import {
  dismissFinding,
  LoopFindingSchema,
  type LoopFinding
} from '../../shared/fork-loops/loop-finding'
import type { RubricArtifact } from '../../shared/fork-loops/rubric-assessment'
import { isTuiAgent } from '../../shared/tui-agent-config'
import { LoopStoreError } from './loop-database'
import { parseJson } from './loop-json-columns'
import { writeLoopRecords, type LoopRecordsDatabase } from './loop-database-write'
import type { LoopStore } from './loop-store'

const REVIEWED_WORK_MOVED = 'the workspace changed while it was being reviewed'

const DetailSchema = z.object({
  reason: z.string().nullable(),
  isUnreadable: z.boolean(),
  open: z.array(z.string()),
  unsupported: z.array(z.object({ claim: z.string(), artifact: z.string() }))
})
const CriticSchema = z.object({
  agent: z.string().refine(isTuiAgent),
  model: z.string(),
  reportedModel: z.string().nullable()
})
const ReviewRowSchema = z.object({
  seq: z.number(),
  scope: z.string(),
  objective_revision: z.number(),
  input: z.string().nullable(),
  n: z.number(),
  attempt: z.number(),
  critic_json: z.string(),
  result: z.enum(['clear', 'objected', 'unknown']),
  detail_json: z.string(),
  at: z.number()
})
const FindingRowSchema = z.object({ finding_json: z.string() })

export type StoredCriticReview = LoopCriticReview & LoopCriticReviewView

/** What a critic was shown and said, before the host has read any meaning into it. */
export type LoopCriticReply = Pick<LoopFinding, 'scope' | 'objectiveRevision'> & {
  iteration: { n: number; attempt: number }
  builderSession: number
  /** The workspace it was asked about. */
  input: string | null
  /** Digest of what it read. */
  subject: string
  artifacts: readonly RubricArtifact[]
  critic: LoopCriticReviewView['critic']
  /** `failure` is why there is no answer to read. */
  outcome: { answer: unknown } | { failure: string; isUnreadable: boolean }
}

function toReview(raw: unknown): StoredCriticReview {
  const row = ReviewRowSchema.parse(raw)
  return {
    review: row.seq,
    scope: row.scope,
    objectiveRevision: row.objective_revision,
    input: row.input,
    n: row.n,
    attempt: row.attempt,
    critic: parseJson(CriticSchema, row.critic_json),
    result: row.result,
    ...parseJson(DetailSchema, row.detail_json),
    at: row.at
  }
}

const UNREAD: Record<Extract<CriticReading, { result: 'unknown' }>['reason'], string> = {
  'unusable-answer': 'its answer could not be read',
  'only-unsupported': 'it quoted nothing that is really in the work'
}

/** What a review found, as it is filed. */
type Verdict = {
  result: LoopCriticReview['result']
  raised: LoopFinding[]
  closed: LoopFinding[]
  detail: z.infer<typeof DetailSchema>
}

function unknown(reason: string, more: Partial<Verdict['detail']> = {}): Verdict {
  const detail = { reason, isUnreadable: false, open: [], unsupported: [], ...more }
  return { result: 'unknown', raised: [], closed: [], detail }
}

function verdictOf(reading: CriticReading): Verdict {
  if (reading.result === 'unknown') {
    return unknown(UNREAD[reading.reason], { unsupported: reading.unsupported })
  }
  const { result, raised, closed, open, unsupported } = reading
  return {
    result,
    raised,
    closed,
    detail: { reason: null, isUnreadable: false, open, unsupported }
  }
}

function valueOf({ result, detail }: Verdict): ObservationValue {
  switch (result) {
    case 'clear':
      return { kind: 'pass' }
    case 'objected':
      return {
        kind: 'fail',
        detail: `${detail.open.length} open ${detail.open.length === 1 ? 'finding' : 'findings'}`
      }
    case 'unknown':
      return { kind: 'unknown', reason: detail.reason ?? UNREAD['unusable-answer'] }
  }
}

/** A loop's reviews and findings. Only the host writes a review, after its own call. */
export class LoopCriticStore {
  constructor(
    private readonly database: LoopRecordsDatabase,
    private readonly loops: Pick<LoopStore, 'recordObservations'>,
    private readonly now: () => number = Date.now
  ) {}

  /** Oldest first. */
  reviews(loopId: string): StoredCriticReview[] {
    return this.database
      .connection()
      .prepare('SELECT * FROM loop_critic_reviews WHERE loop_id = ? ORDER BY seq ASC')
      .all(loopId)
      .map(toReview)
  }

  /** Every finding of the loop, closed ones and those of an earlier goal included. */
  findings(loopId: string): LoopFinding[] {
    return this.database
      .connection()
      .prepare('SELECT finding_json FROM loop_findings WHERE loop_id = ? ORDER BY rowid ASC')
      .all(loopId)
      .map((raw) => parseJson(LoopFindingSchema, FindingRowSchema.parse(raw).finding_json))
  }

  /**
   * Files a review with its observation and findings, or nothing: false when files of a checkpoint
   * were restored meanwhile. `inputAfter` is the workspace once the critic had answered.
   */
  file(
    loopId: string,
    reply: LoopCriticReply,
    { inputAfter, restoreEpoch }: { inputAfter: string | null; restoreEpoch: number }
  ): boolean {
    const { scope, objectiveRevision, iteration, input, outcome, artifacts, critic } = reply
    const isSameWork = input !== null && inputAfter === input
    return writeLoopRecords(this.database, (db) => {
      const review = (this.reviews(loopId).at(-1)?.review ?? 0) + 1
      const at = this.now()
      const verdict = !isSameWork
        ? unknown(input === null ? 'the workspace could not be read' : REVIEWED_WORK_MOVED)
        : 'failure' in outcome
          ? unknown(outcome.failure, { isUnreadable: outcome.isUnreadable })
          : verdictOf(
              readCriticAnswer({
                answer: outcome.answer,
                artifacts,
                // read now, because a person may have dismissed one while the critic was working
                findings: this.findings(loopId).filter(
                  (finding) =>
                    finding.scope === scope && finding.objectiveRevision === objectiveRevision
                ),
                subject: {
                  scope,
                  objectiveRevision,
                  raised: {
                    review,
                    subject: reply.subject,
                    ...iteration,
                    builderSession: reply.builderSession
                  }
                },
                now: at
              })
            )
      const value = valueOf(verdict)
      const observation: NewLoopObservation = {
        at,
        iteration,
        scope,
        objectiveRevision,
        signalId: CRITIC_SIGNAL_ID,
        source: { kind: 'rubric', subject: `critic:${critic.agent}:${critic.model}` },
        input: inputAfter,
        value,
        reliability: value.kind === 'unknown' ? 'unavailable' : 'judged',
        evidence: [
          `iteration:${iteration.n}.${iteration.attempt}`,
          ...(inputAfter === null ? [] : [inputAfter]),
          `review:${review}`
        ],
        outputTail: null
      }
      if (this.loops.recordObservations(loopId, [observation], restoreEpoch).length === 0) {
        return false
      }
      db.prepare(
        `INSERT INTO loop_critic_reviews (loop_id, seq, scope, objective_revision, input, subject, n,
           attempt, critic_json, result, detail_json, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        loopId,
        review,
        scope,
        objectiveRevision,
        inputAfter,
        reply.subject,
        iteration.n,
        iteration.attempt,
        JSON.stringify(critic),
        verdict.result,
        JSON.stringify(verdict.detail),
        at
      )
      for (const finding of [...verdict.raised, ...verdict.closed]) {
        this.saveFinding(loopId, finding)
      }
      return true
    })
  }

  /**
   * Closes an open finding for a person. The caller must refuse the loop's own agents first.
   *
   * @throws LoopStoreError `loop_invalid_transition` when it isn't open or the reason is empty.
   */
  dismiss(loopId: string, findingId: string, reason: string): LoopFinding {
    return writeLoopRecords(this.database, () => {
      const finding = this.findings(loopId).find(({ id }) => id === findingId)
      const dismissed = finding ? dismissFinding(finding, reason, this.now()) : null
      if (!dismissed) {
        throw new LoopStoreError(
          'loop_invalid_transition',
          'Only an open finding can be dismissed, and it needs a reason.'
        )
      }
      this.saveFinding(loopId, dismissed)
      return dismissed
    })
  }

  private saveFinding(loopId: string, finding: LoopFinding): void {
    this.database
      .connection()
      .prepare(
        `INSERT INTO loop_findings (loop_id, id, scope, objective_revision, state, finding_json)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (loop_id, id) DO UPDATE SET
           state = excluded.state, finding_json = excluded.finding_json`
      )
      .run(
        loopId,
        finding.id,
        finding.scope,
        finding.objectiveRevision,
        finding.state,
        JSON.stringify(finding)
      )
  }
}
