import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { canonicalAgentSessionDigest } from '../../shared/agent-session-mutation-envelope'
import type { LoopRubric } from '../../shared/fork-loops/loop-rubric'
import type { LoopRubricJudgmentView } from '../../shared/fork-loops/loop-rubric-judgment'
import { RubricEvidenceKindSchema } from '../../shared/fork-loops/rubric-assessment'
import {
  PairwiseOutcomeSchema,
  PairwisePreferenceSchema,
  PairwiseReasonSchema
} from '../../shared/fork-loops/rubric-pairwise'
import { structuralValuesEqualIgnoringUndefined } from '../../shared/structural-value-equality'
import { writeLoopRecords, type LoopRecordsDatabase } from './loop-database-write'
import type { CollectedRubricArtifact } from './loop-rubric-artifacts'
import { RUBRIC_PROMPT_VERSION } from './loop-rubric-prompt'
import {
  assessorPermissionMode,
  RUBRIC_ASSESSOR_MODEL,
  RUBRIC_PICTURES_MISSED,
  type RubricCallResult
} from './loop-rubric-runner'

export type RubricCallPurpose = 'absolute' | 'pairwise-forward' | 'pairwise-reversed'

/** Everything a judgment depends on; a change to any of it stops reuse. */
export function rubricBinding(subject: {
  rubric: LoopRubric
  requirements: string
  objectiveRevision: number
  scope: string
  input: string
  assessor: string
  artifacts: readonly CollectedRubricArtifact[]
}): string {
  const { artifacts, ...rest } = subject
  return canonicalAgentSessionDigest({
    ...rest,
    model: RUBRIC_ASSESSOR_MODEL,
    // it decides which model that name runs on
    permissionMode: assessorPermissionMode(RUBRIC_ASSESSOR_MODEL),
    promptVersion: RUBRIC_PROMPT_VERSION,
    artifacts: artifacts.map(({ id, kind, digest, unavailable }) => ({
      id,
      kind,
      digest,
      unavailable
    }))
  })
}

/** Which measurement a call or judgment belongs to. */
export type RubricMeasurementKey = {
  loopId: string
  signalId: string
  n: number
  attempt: number
  binding: string
}

export type StoredRubricCall = {
  id: string
  n: number | null
  attempt: number | null
  state: 'started' | 'settled'
  /** Null when the call failed, or never came back before the app closed. */
  answers: Record<string, unknown> | null
  failure: string | null
  model: string | null
  /** Null when the row doesn't say. */
  promptVersion: number | null
  costUsd: number | null
  /** The cost is known in full. */
  isMeasured: boolean
}

export type RubricJudgmentDraft = Omit<
  LoopRubricJudgmentView,
  'id' | 'at' | 'calls' | 'missedPictures' | 'promptVersion'
> & {
  callIds: string[]
}

const CallRowSchema = z.object({
  id: z.string(),
  n: z.number().nullable(),
  attempt: z.number().nullable(),
  state: z.enum(['started', 'settled']),
  request_json: z.string(),
  answers_json: z.string().nullable(),
  usage_json: z.string().nullable()
})
const RequestSchema = z.object({ promptVersion: z.number() })
const AnswersSchema = z.object({
  answers: z.record(z.string(), z.unknown()).nullable(),
  failure: z.string().nullable(),
  model: z.string().nullable()
})
const UsageSchema = z.object({
  costUsd: z.number().nullable(),
  quality: z.enum(['reported', 'estimated', 'partial', 'unavailable'])
})

const JudgmentRowSchema = z.object({
  id: z.string(),
  n: z.number().nullable(),
  attempt: z.number().nullable(),
  judgment_json: z.string(),
  created_at: z.number()
})
const StatusSchema = z.enum(['pass', 'fail', 'unknown'])
const ComparisonSchema = z.object({
  incumbent: z.object({ n: z.number(), attempt: z.number() }).nullable(),
  incumbentOutcome: StatusSchema,
  result: PairwiseOutcomeSchema,
  reason: PairwiseReasonSchema,
  criteria: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      role: z.enum(['mandatory', 'scored', 'preference']),
      preferred: PairwisePreferenceSchema,
      rationales: z.object({
        newerFirst: z.string().nullable(),
        olderFirst: z.string().nullable()
      }),
      evidence: z.array(z.string())
    })
  )
})
const JudgmentSchema: z.ZodType<RubricJudgmentDraft> = z.object({
  signalId: z.string(),
  rubricId: z.string(),
  rubricRevision: z.number(),
  objectiveRevision: z.number(),
  outcome: StatusSchema,
  reasons: z.array(z.string()),
  criteria: z.array(
    z.object({
      id: z.string(),
      role: z.enum(['mandatory', 'scored', 'preference']),
      status: StatusSchema,
      reason: z.string().nullable(),
      disagreement: z.boolean(),
      missingEvidence: z.array(
        z.object({
          kind: RubricEvidenceKindSchema,
          code: z.string(),
          artifactId: z.string().optional()
        })
      ),
      name: z.string(),
      score: z.number().nullable(),
      rationale: z.string().nullable(),
      evidence: z.array(z.string())
    })
  ),
  artifacts: z.array(
    z.object({
      id: z.string(),
      kind: RubricEvidenceKindSchema,
      digest: z.string().nullable(),
      unavailable: z.string().nullable(),
      path: z.string().optional()
    })
  ),
  assessor: z.object({ binary: z.string(), model: z.string().nullable() }),
  comparison: ComparisonSchema.optional(),
  callIds: z.array(z.string())
})

/** One damaged row must not hide the others, so it reads as null. */
function parsed<T>(schema: z.ZodType<T>, text: string | null): T | null {
  try {
    return text === null ? null : (schema.safeParse(JSON.parse(text)).data ?? null)
  } catch {
    return null
  }
}

function toCall(raw: unknown): StoredRubricCall {
  const row = CallRowSchema.parse(raw)
  const result = parsed(AnswersSchema, row.answers_json)
  const usage = parsed(UsageSchema, row.usage_json)
  return {
    id: row.id,
    n: row.n,
    attempt: row.attempt,
    state: row.state,
    answers: result?.answers ?? null,
    failure: result?.failure ?? null,
    model: result?.model ?? null,
    promptVersion: parsed(RequestSchema, row.request_json)?.promptVersion ?? null,
    costUsd: usage?.costUsd ?? null,
    isMeasured: usage !== null && usage.costUsd !== null && usage.quality !== 'partial'
  }
}

function costOf(
  callIds: readonly string[],
  calls: ReadonlyMap<string, StoredRubricCall>
): LoopRubricJudgmentView['calls'] {
  const made = callIds.map((id) => calls.get(id))
  const known = made.flatMap((call) => (call && call.costUsd !== null ? [call.costUsd] : []))
  return {
    count: made.length,
    costUsd: made.length > 0 && known.length === 0 ? null : known.reduce((a, b) => a + b, 0),
    unmeasured: made.filter((call) => !call?.isMeasured).length
  }
}

/** The version every call was asked with; nothing when one doesn't say, or they differ. */
function promptVersionOf(
  callIds: readonly string[],
  calls: ReadonlyMap<string, StoredRubricCall>
): Pick<LoopRubricJudgmentView, 'promptVersion'> {
  const [promptVersion, ...others] = new Set(callIds.map((id) => calls.get(id)?.promptVersion))
  return promptVersion == null || others.length > 0 ? {} : { promptVersion }
}

const CALL_COLUMNS = 'id, n, attempt, state, request_json, answers_json, usage_json'

export class LoopRubricStore {
  constructor(
    private readonly database: LoopRecordsDatabase,
    private readonly now: () => number = Date.now,
    private readonly newId: () => string = randomUUID
  ) {}

  /** Records a call before it is launched, so a crash can't hide it. */
  startCall(
    key: RubricMeasurementKey,
    judgmentId: string,
    assessor: string,
    purpose: RubricCallPurpose = 'absolute'
  ): string {
    const id = this.newId()
    const request = { assessor, model: RUBRIC_ASSESSOR_MODEL, promptVersion: RUBRIC_PROMPT_VERSION }
    writeLoopRecords(this.database, (db) =>
      db
        .prepare(
          `INSERT INTO loop_rubric_calls (loop_id, id, judgment_id, signal_id, n, attempt, binding,
             purpose, state, request_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'started', ?, ?)`
        )
        .run(
          key.loopId,
          id,
          judgmentId,
          key.signalId,
          key.n,
          key.attempt,
          key.binding,
          purpose,
          JSON.stringify(request),
          this.now()
        )
    )
    return id
  }

  /** Records how a started call ended; false when it was settled before. */
  settleCall(loopId: string, id: string, result: RubricCallResult): boolean {
    const { usage, ...answers } = result
    return writeLoopRecords(
      this.database,
      (db) =>
        db
          .prepare(
            `UPDATE loop_rubric_calls
             SET state = 'settled', answers_json = ?, usage_json = ?, settled_at = ?
             WHERE loop_id = ? AND id = ? AND state = 'started'`
          )
          .run(JSON.stringify(answers), JSON.stringify(usage), this.now(), loopId, id).changes === 1
    )
  }

  /** Every call made for the same subject, oldest first, whichever iteration made it. */
  calls(
    { loopId, signalId, binding }: RubricMeasurementKey,
    purpose: RubricCallPurpose = 'absolute'
  ): StoredRubricCall[] {
    return this.database
      .connection()
      .prepare(
        `SELECT ${CALL_COLUMNS} FROM loop_rubric_calls
         WHERE loop_id = ? AND signal_id = ? AND binding = ? AND purpose = ?
         ORDER BY created_at ASC, rowid ASC`
      )
      .all(loopId, signalId, binding, purpose)
      .map(toCall)
  }

  /** Files a judgment and returns its id, or the last one's when a repeat found the same. */
  saveJudgment(key: RubricMeasurementKey, id: string, draft: RubricJudgmentDraft): string {
    return writeLoopRecords(this.database, (db) => {
      const last = db
        .prepare(
          `SELECT id, n, attempt, judgment_json, created_at FROM loop_rubric_judgments
           WHERE loop_id = ? AND signal_id = ? AND binding = ? AND n = ? AND attempt = ?
           ORDER BY created_at DESC, rowid DESC LIMIT 1`
        )
        .get(key.loopId, key.signalId, key.binding, key.n, key.attempt)
      if (last !== undefined) {
        const row = JudgmentRowSchema.parse(last)
        if (
          structuralValuesEqualIgnoringUndefined(parsed(JudgmentSchema, row.judgment_json), draft)
        ) {
          return row.id
        }
      }
      db.prepare(
        `INSERT INTO loop_rubric_judgments (loop_id, id, signal_id, n, attempt, binding,
           judgment_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        key.loopId,
        id,
        key.signalId,
        key.n,
        key.attempt,
        key.binding,
        JSON.stringify(draft),
        this.now()
      )
      return id
    })
  }

  /** A loop's judgments by `n.attempt`, oldest first. */
  judgments(loopId: string): Map<string, LoopRubricJudgmentView[]> {
    const db = this.database.connection()
    const calls = new Map(
      db
        .prepare(`SELECT ${CALL_COLUMNS} FROM loop_rubric_calls WHERE loop_id = ?`)
        .all(loopId)
        .map(toCall)
        .map((call) => [call.id, call])
    )
    const views = new Map<string, LoopRubricJudgmentView[]>()
    const rows = db
      .prepare(
        `SELECT id, n, attempt, judgment_json, created_at FROM loop_rubric_judgments
         WHERE loop_id = ? ORDER BY created_at ASC, rowid ASC`
      )
      .all(loopId)
    for (const raw of rows) {
      const row = JudgmentRowSchema.parse(raw)
      const judgment = parsed(JudgmentSchema, row.judgment_json)
      if (!judgment || row.n === null || row.attempt === null) {
        continue
      }
      const { callIds, ...view } = judgment
      const at = `${row.n}.${row.attempt}`
      const list = views.get(at) ?? []
      list.push({
        id: row.id,
        at: row.created_at,
        ...view,
        ...promptVersionOf(callIds, calls),
        ...(callIds.some((id) => calls.get(id)?.failure === RUBRIC_PICTURES_MISSED)
          ? { missedPictures: true }
          : {}),
        calls: costOf(callIds, calls)
      })
      views.set(at, list)
    }
    return views
  }
}
