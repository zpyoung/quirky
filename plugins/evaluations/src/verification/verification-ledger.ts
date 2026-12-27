import { z } from 'zod'
import type { RunCorrelation, RunSnapshot, VerificationRecord } from '../pipeline-run-client'
import { correlationSchema, verificationRecordSchema } from '../run-evidence-records'
import type { EvaluationsDb } from '../store/evaluations-db'

export const VERIFICATION_TABLES = [
  'verification_records',
  'verification_reads',
  'verification_statements'
] as const

const recordKey = z.string().min(1).max(128)
export const detectorKeySchema = z.string().min(1).max(1024)
export const verdictSchema = z.discriminatedUnion('verdict', [
  /** The same defect as another objection, which someone confirmed. */
  z.strictObject({ verdict: z.literal('same-defect'), as: recordKey }),
  z.strictObject({
    verdict: z.enum(['new-defect', 'false-alarm', 'disputed', 'flaky', 'unresolved'])
  })
])
const statementSchema = z.discriminatedUnion('about', [
  z.strictObject({ about: z.literal('objection'), ruling: verdictSchema }),
  z.strictObject({
    about: z.literal('presence'),
    /** The check or review whose input it is about, with what that input was. */
    visit: recordKey,
    input: z.string().nullable(),
    present: z.boolean()
  }),
  z.strictObject({
    about: z.literal('eligibility'),
    detector: detectorKeySchema,
    eligible: z.boolean()
  })
])
const statementRow = z
  .object({
    seq: z.number(),
    record_key: z.string(),
    statement_json: z.string(),
    by: z.string(),
    note: z.string(),
    evidence: z.string().nullable(),
    at: z.number()
  })
  .transform(({ record_key, statement_json, ...row }) => ({
    ...row,
    recordKey: record_key,
    statement: statementSchema.parse(JSON.parse(statement_json))
  }))
const recordRow = z
  .object({ run_id: z.string(), record_json: z.string() })
  .transform(({ run_id, record_json }) => ({
    runId: run_id,
    record: verificationRecordSchema.parse(JSON.parse(record_json))
  }))
const membersSchema = z.array(
  z.object({ key: z.string(), host: z.string(), kind: z.enum(['git', 'folder']) })
)
const readRow = z
  .object({
    run_id: z.string(),
    coverage: z.enum(['complete', 'partial']),
    members_json: z.string(),
    correlation_json: z.string().nullable()
  })
  .transform(({ run_id, coverage, members_json, correlation_json }) => ({
    runId: run_id,
    coverage,
    members: membersSchema.parse(JSON.parse(members_json)),
    correlation: correlation_json ? correlationSchema.parse(JSON.parse(correlation_json)) : null
  }))

export type StoredRecord = z.infer<typeof recordRow>
export type RunRead = z.infer<typeof readRow>
export type Statement = z.infer<typeof statementSchema>
export type RecordedStatement = z.infer<typeof statementRow>
export type Ruling = z.infer<typeof verdictSchema>
export type VerificationRecords = {
  records: StoredRecord[]
  reads: RunRead[]
  /** Oldest first. The last one about the same thing is in force. */
  statements: RecordedStatement[]
}

/** What Pipelines recorded about checks and reviews, and what people said about it. */
export class VerificationLedger {
  constructor(
    private readonly store: EvaluationsDb,
    private readonly projectKey: string
  ) {}

  /**
   * Records never change, so reading a run again only adds the new ones. The correlation
   * summary is the latest read's, replaced even by absence, so a withdrawn or corrected
   * summary can never keep presenting an older pass as current.
   */
  saveRun(
    runId: string,
    run: {
      records: readonly VerificationRecord[]
      coverage: RunRead['coverage']
      correlation?: RunCorrelation | null
      members: NonNullable<RunSnapshot['snapshot']>['members']
    },
    at: number
  ): void {
    const add = this.store.db.prepare(
      `INSERT OR IGNORE INTO verification_records(
         project_key, run_id, record_key, record_json, recorded_at
       ) VALUES (?, ?, ?, ?, ?)`
    )
    for (const record of run.records) {
      add.run(this.projectKey, runId, record.key, JSON.stringify(record), at)
    }
    this.store.db
      .prepare(
        `INSERT INTO verification_reads(project_key, run_id, coverage, members_json, correlation_json)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(project_key, run_id) DO UPDATE SET
           coverage = excluded.coverage, members_json = excluded.members_json,
           correlation_json = excluded.correlation_json`
      )
      .run(
        this.projectKey,
        runId,
        run.coverage,
        JSON.stringify(run.members.map(({ key, host, kind }) => ({ key, host, kind }))),
        run.correlation ? JSON.stringify(run.correlation) : null
      )
  }

  /** A repeated operation adds nothing. */
  state(
    said: Pick<RecordedStatement, 'recordKey' | 'statement' | 'by' | 'note' | 'evidence' | 'at'> & {
      operationId: string
    }
  ): void {
    this.store.db
      .prepare(
        `INSERT OR IGNORE INTO verification_statements(
           project_key, operation_id, record_key, statement_json, by, note, evidence, at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        this.projectKey,
        said.operationId,
        said.recordKey,
        JSON.stringify(said.statement),
        said.by,
        said.note,
        said.evidence,
        said.at
      )
  }

  records(): VerificationRecords {
    const all = (table: string, order: string) =>
      this.store.db
        .prepare(`SELECT * FROM ${table} WHERE project_key = ? ORDER BY ${order}`)
        .all(this.projectKey)
    return {
      records: all('verification_records', 'seq').map((row) => recordRow.parse(row)),
      reads: all('verification_reads', 'run_id').map((row) => readRow.parse(row)),
      statements: all('verification_statements', 'seq').map((row) => statementRow.parse(row))
    }
  }
}
