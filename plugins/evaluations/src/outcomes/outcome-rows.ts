import { z } from 'zod'
import { chargeKindSchema, outcomeRuleSchema } from './outcome-rule'

const providerState = z.enum([
  'unchecked',
  'ok',
  'not_enabled',
  'incompatible',
  'access_denied',
  'unexpected_response',
  'unreachable'
])
export type RecordSourceState = z.infer<typeof providerState>

export const trackingRow = z.object({
  tracking: z.number().transform((value) => value === 1),
  run_records: providerState,
  issue_records: providerState
})
export const ruleRow = z
  .object({ version: z.number(), rule_json: z.string(), by: z.string(), at: z.number() })
  .transform(({ rule_json, ...row }) => ({
    ...row,
    rule: outcomeRuleSchema.parse(JSON.parse(rule_json))
  }))
export const issueRow = z
  .object({
    issue_key: z.string(),
    namespace: z.string(),
    external_id: z.string(),
    uid: z.string().nullable()
  })
  .transform((row) => ({
    key: row.issue_key,
    namespace: row.namespace,
    id: row.external_id,
    uid: row.uid
  }))
const mentionsSchema = z.object({ named: z.array(z.string()), mentioned: z.array(z.string()) })
export const pullRequestRow = z
  .object({
    pr_key: z.string(),
    url: z.string().nullable(),
    title: z.string().nullable(),
    branch: z.string().nullable(),
    repo_id: z.string().nullable(),
    mentions_json: z.string(),
    first_seen_at: z.number()
  })
  .transform((row) => ({
    key: row.pr_key,
    url: row.url,
    title: row.title,
    branch: row.branch,
    repoId: row.repo_id,
    mentions: mentionsSchema.parse(JSON.parse(row.mentions_json)),
    firstSeenAt: row.first_seen_at
  }))
export const linkRow = z
  .object({
    seq: z.number(),
    kind: z.enum(['run-issue', 'run-pull-request', 'pull-request-issue']),
    from_key: z.string(),
    to_key: z.string(),
    state: z.enum(['proposed', 'confirmed', 'rejected']),
    source: z.string(),
    evidence: z.string().nullable(),
    by: z.string().nullable(),
    note: z.string().nullable(),
    at: z.number()
  })
  .transform(({ from_key, to_key, ...row }) => ({ ...row, from: from_key, to: to_key }))
export const observationRow = z
  .object({
    seq: z.number(),
    observation_id: z.string(),
    subject_kind: z.enum(['issue', 'run', 'pull-request']),
    subject_key: z.string(),
    fact: z.string(),
    value: z.string(),
    detail_json: z.string().nullable(),
    source: z.string(),
    evidence: z.string().nullable(),
    by: z.string().nullable(),
    note: z.string().nullable(),
    occurred_at: z.number(),
    recorded_at: z.number(),
    retracted_by: z.string().nullable(),
    retracted_note: z.string().nullable(),
    retracted_at: z.number().nullable()
  })
  .transform((row) => ({
    seq: row.seq,
    id: row.observation_id,
    subject: { kind: row.subject_kind, key: row.subject_key },
    fact: row.fact,
    value: row.value,
    detail: row.detail_json,
    source: row.source,
    evidence: row.evidence,
    by: row.by,
    note: row.note,
    occurredAt: row.occurred_at,
    recordedAt: row.recorded_at,
    retracted:
      row.retracted_at === null
        ? null
        : { by: row.retracted_by, note: row.retracted_note, at: row.retracted_at }
  }))
export const chargeRow = z
  .object({
    seq: z.number(),
    operation_id: z.string(),
    issue_key: z.string(),
    kind: chargeKindSchema,
    currency: z.string().nullable(),
    micros: z.string().nullable(),
    source: z.string(),
    evidence: z.string().nullable(),
    by: z.string().nullable(),
    note: z.string().nullable(),
    occurred_at: z.number(),
    recorded_at: z.number()
  })
  .transform((row) => ({
    seq: row.seq,
    operationId: row.operation_id,
    issueKey: row.issue_key,
    kind: row.kind,
    currency: row.currency,
    micros: row.micros,
    source: row.source,
    evidence: row.evidence,
    by: row.by,
    note: row.note,
    occurredAt: row.occurred_at,
    recordedAt: row.recorded_at
  }))
export const checkpointRow = z
  .object({
    pr_key: z.string(),
    day: z.number(),
    due_at: z.number(),
    state: z.enum(['waiting', 'checking', 'done', 'incomplete']),
    attempts: z.number(),
    checked_at: z.number().nullable(),
    result_json: z.string().nullable()
  })
  .transform((row) => ({
    pullRequestKey: row.pr_key,
    day: row.day,
    dueAt: row.due_at,
    state: row.state,
    attempts: row.attempts,
    checkedAt: row.checked_at,
    result: row.result_json === null ? null : checkpointResult.parse(JSON.parse(row.result_json))
  }))
export const chargeIdsRow = z.object({ charge_ids_json: z.string() })
export const runIdRow = z.object({ run_id: z.string() })

const checked = z.enum(['checked', 'unknown', 'not-collected'])
const checkpointResult = z.object({ pullRequest: checked, issue: checked })
export type CheckpointResult = z.infer<typeof checkpointResult>

export type TrackedIssue = z.infer<typeof issueRow>
export type TrackedPullRequest = z.infer<typeof pullRequestRow>
export type OutcomeLink = z.infer<typeof linkRow>
export type OutcomeObservation = z.infer<typeof observationRow>
export type OutcomeCharge = z.infer<typeof chargeRow>
export type OutcomeCheckpoint = z.infer<typeof checkpointRow>
export type Subject = OutcomeObservation['subject']
