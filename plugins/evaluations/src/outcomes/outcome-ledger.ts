import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { EvaluationsDb } from '../store/evaluations-db'
import { VERIFICATION_TABLES } from '../verification/verification-ledger'
import {
  chargeIdsRow,
  chargeRow,
  checkpointRow,
  issueRow,
  linkRow,
  observationRow,
  pullRequestRow,
  ruleRow,
  runIdRow,
  trackingRow,
  type CheckpointResult,
  type OutcomeCharge,
  type OutcomeCheckpoint,
  type OutcomeLink,
  type OutcomeObservation,
  type RecordSourceState,
  type Subject,
  type TrackedIssue,
  type TrackedPullRequest
} from './outcome-rows'
import type { ChargeKind, OutcomeRule } from './outcome-rule'
import type { IssueMentions } from './pull-request-identity'

/** Everything here goes when a project's stored data is deleted. */
export const OUTCOME_TABLES = [
  'outcome_tracking',
  'outcome_rules',
  'outcome_issues',
  'outcome_pull_requests',
  'outcome_links',
  'outcome_observations',
  'outcome_retractions',
  'outcome_charges',
  'outcome_checkpoints',
  'outcome_run_reads',
  ...VERIFICATION_TABLES
] as const

/** Who says so. `by` is null for a source that no person speaks for. */
type Attribution = {
  source: string
  evidence: string | null
  by: string | null
  note: string | null
}
export type NewLink = Attribution & Pick<OutcomeLink, 'kind' | 'from' | 'to' | 'state' | 'at'>
export type NewObservation = Attribution & {
  /** The same event always has the same ID, so a repeated delivery adds nothing. */
  id: string
  subject: Subject
  fact: string
  value: string
  detail?: unknown
  occurredAt: number
  recordedAt: number
}
export type NewCharge = Attribution & {
  operationId: string
  issueKey: string
  kind: ChargeKind
  currency: string | null
  micros: string | null
  occurredAt: number
  recordedAt: number
}

export type OutcomeRecords = {
  issues: TrackedIssue[]
  pullRequests: TrackedPullRequest[]
  /** The decision in force for each pair. */
  links: OutcomeLink[]
  /** Without the retracted ones, oldest first. */
  observations: OutcomeObservation[]
  /** The latest entry for each operation. */
  charges: OutcomeCharge[]
  /** Operations that are already part of a run's own cost. */
  runChargeIds: ReadonlySet<string>
}

const RUN_READ_BATCH = 25
const RETRY_BASE_MS = 60_000
const RETRY_MAX_MS = 3_600_000

export function observationId(...parts: (string | number)[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 40)
}

/** What was seen and decided about deliveries. Nothing is overwritten: a correction is a new entry. */
export class OutcomeLedger {
  constructor(
    private readonly store: EvaluationsDb,
    readonly projectKey: string
  ) {}

  write<T>(work: () => T): T {
    return this.store.transaction(work)
  }

  tracking() {
    const row = this.store.db
      .prepare('SELECT * FROM outcome_tracking WHERE project_key = ?')
      .get(this.projectKey)
    const { tracking, run_records, issue_records } = row
      ? trackingRow.parse(row)
      : ({ tracking: false, run_records: 'unchecked', issue_records: 'unchecked' } as const)
    return { on: tracking, runRecords: run_records, issueRecords: issue_records }
  }

  setTracking(on: boolean): void {
    this.store.db
      .prepare(
        `INSERT INTO outcome_tracking(project_key, tracking) VALUES (?, ?)
         ON CONFLICT(project_key) DO UPDATE SET tracking = excluded.tracking`
      )
      .run(this.projectKey, on ? 1 : 0)
  }

  recordSource(source: 'run_records' | 'issue_records', state: RecordSourceState): void {
    this.store.db
      .prepare(`UPDATE outcome_tracking SET ${source} = ? WHERE project_key = ?`)
      .run(state, this.projectKey)
  }

  rules() {
    return this.store.db
      .prepare('SELECT * FROM outcome_rules WHERE project_key = ? ORDER BY version DESC')
      .all(this.projectKey)
      .map((row) => ruleRow.parse(row))
  }

  addRule(rule: OutcomeRule, by: string, at: number): void {
    this.store.db
      .prepare(
        `INSERT INTO outcome_rules(project_key, version, rule_json, by, at)
         SELECT ?, COALESCE(MAX(version), 0) + 1, ?, ?, ? FROM outcome_rules WHERE project_key = ?`
      )
      .run(this.projectKey, JSON.stringify(rule), by, at, this.projectKey)
  }

  issues(): TrackedIssue[] {
    return this.store.db
      .prepare('SELECT * FROM outcome_issues WHERE project_key = ? ORDER BY at, issue_key')
      .all(this.projectKey)
      .map((row) => issueRow.parse(row))
  }

  addIssue(issue: { namespace: string; id: string; uid: string | null }, at: number): string {
    // One run may know the issue's lasting ID while another only has its name.
    const known = this.issues().find(
      ({ namespace, id, uid }) =>
        namespace === issue.namespace &&
        id === issue.id &&
        (uid === null || issue.uid === null || uid === issue.uid)
    )
    const key = known?.key ?? `${issue.namespace}:${issue.uid ?? issue.id}`
    this.store.db
      .prepare(
        `INSERT INTO outcome_issues(project_key, issue_key, namespace, external_id, uid, at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_key, issue_key) DO UPDATE SET
           external_id = excluded.external_id, uid = COALESCE(uid, excluded.uid)`
      )
      .run(this.projectKey, key, issue.namespace, issue.id, issue.uid, at)
    return key
  }

  pullRequests(): TrackedPullRequest[] {
    return this.store.db
      .prepare(
        'SELECT * FROM outcome_pull_requests WHERE project_key = ? ORDER BY first_seen_at, pr_key'
      )
      .all(this.projectKey)
      .map((row) => pullRequestRow.parse(row))
  }

  /** Null leaves what is already known. */
  addPullRequest(
    pr: Pick<TrackedPullRequest, 'key' | 'url' | 'title' | 'branch' | 'repoId'> & {
      mentions?: IssueMentions
    },
    at: number
  ): void {
    const none: IssueMentions = { named: [], mentioned: [] }
    this.store.db
      .prepare(
        `INSERT INTO outcome_pull_requests(
           project_key, pr_key, url, title, branch, repo_id, mentions_json, first_seen_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_key, pr_key) DO UPDATE SET
           url = COALESCE(excluded.url, url), title = COALESCE(excluded.title, title),
           branch = COALESCE(excluded.branch, branch), repo_id = COALESCE(excluded.repo_id, repo_id),
           mentions_json = CASE WHEN ? THEN excluded.mentions_json ELSE mentions_json END`
      )
      .run(
        this.projectKey,
        pr.key,
        pr.url,
        pr.title,
        pr.branch,
        pr.repoId,
        JSON.stringify(pr.mentions ?? none),
        at,
        pr.mentions ? 1 : 0
      )
  }

  links(): OutcomeLink[] {
    return this.store.db
      .prepare(
        `SELECT * FROM outcome_links WHERE project_key = ? AND seq IN (
           SELECT MAX(seq) FROM outcome_links WHERE project_key = ? GROUP BY kind, from_key, to_key
         ) ORDER BY seq`
      )
      .all(this.projectKey, this.projectKey)
      .map((row) => linkRow.parse(row))
  }

  linkHistory(key: string): OutcomeLink[] {
    return this.store.db
      .prepare(
        `SELECT * FROM outcome_links WHERE project_key = ? AND (from_key = ? OR to_key = ?)
         ORDER BY seq`
      )
      .all(this.projectKey, key, key)
      .map((row) => linkRow.parse(row))
  }

  /** A source without a person never overrides one, and never repeats or weakens itself. */
  link(link: NewLink): boolean {
    const row = this.store.db
      .prepare(
        `SELECT * FROM outcome_links
         WHERE project_key = ? AND kind = ? AND from_key = ? AND to_key = ?
         ORDER BY seq DESC LIMIT 1`
      )
      .get(this.projectKey, link.kind, link.from, link.to)
    const current = row ? linkRow.parse(row) : null
    if (
      current &&
      (current.state === link.state ||
        (link.by === null && (current.by !== null || current.state === 'confirmed')))
    ) {
      return false
    }
    // A person may have linked the run before its own record was read.
    if (link.by === null && link.kind === 'run-issue' && this.isRunLinkedByHand(link.from)) {
      return false
    }
    this.store.db
      .prepare(
        `INSERT INTO outcome_links(
           project_key, kind, from_key, to_key, state, source, evidence, by, note, at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        this.projectKey,
        link.kind,
        link.from,
        link.to,
        link.state,
        link.source,
        link.evidence,
        link.by,
        link.note,
        link.at
      )
    return true
  }

  private isRunLinkedByHand(runId: string): boolean {
    return this.links().some(
      ({ kind, from, state, by }) =>
        kind === 'run-issue' && from === runId && state === 'confirmed' && by !== null
    )
  }

  observations({ retracted }: { retracted: boolean }): OutcomeObservation[] {
    return this.store.db
      .prepare(
        `SELECT observed.*, undone.by AS retracted_by, undone.note AS retracted_note,
                undone.at AS retracted_at
         FROM outcome_observations AS observed
         LEFT JOIN outcome_retractions AS undone
           ON undone.project_key = observed.project_key
          AND undone.observation_id = observed.observation_id
         WHERE observed.project_key = ? AND (? OR undone.at IS NULL)
         ORDER BY observed.occurred_at, observed.seq`
      )
      .all(this.projectKey, retracted ? 1 : 0)
      .map((row) => observationRow.parse(row))
  }

  observe(observation: NewObservation): boolean {
    const added = this.store.db
      .prepare(
        `INSERT OR IGNORE INTO outcome_observations(
           project_key, observation_id, subject_kind, subject_key, fact, value, detail_json, source,
           evidence, by, note, occurred_at, recorded_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        this.projectKey,
        observation.id,
        observation.subject.kind,
        observation.subject.key,
        observation.fact,
        observation.value,
        observation.detail === undefined ? null : JSON.stringify(observation.detail),
        observation.source,
        observation.evidence,
        observation.by,
        observation.note,
        observation.occurredAt,
        observation.recordedAt
      )
    return added.changes > 0
  }

  /** For a source that repeats the current state. Only a change is an observation. */
  observeState(observation: Omit<NewObservation, 'id' | 'by' | 'note'>): boolean {
    const { subject, fact, source, value } = observation
    const row = this.store.db
      .prepare(
        `SELECT seq, value FROM outcome_observations
         WHERE project_key = ? AND subject_kind = ? AND subject_key = ? AND fact = ? AND source = ?
         ORDER BY seq DESC LIMIT 1`
      )
      .get(this.projectKey, subject.kind, subject.key, fact, source)
    const last = row ? z.object({ seq: z.number(), value: z.string() }).parse(row) : null
    if (last?.value === value) {
      return false
    }
    const id = observationId(source, subject.kind, subject.key, fact, value, last?.seq ?? 0)
    return this.observe({ ...observation, id, by: null, note: null })
  }

  retract(id: string, by: string, note: string, at: number): boolean {
    const added = this.store.db
      .prepare(
        `INSERT OR IGNORE INTO outcome_retractions(project_key, observation_id, by, note, at)
         SELECT project_key, observation_id, ?, ?, ? FROM outcome_observations
         WHERE project_key = ? AND observation_id = ?`
      )
      .run(by, note, at, this.projectKey, id)
    return added.changes > 0
  }

  charges(): OutcomeCharge[] {
    return this.store.db
      .prepare(
        `SELECT * FROM outcome_charges WHERE project_key = ? AND seq IN (
           SELECT MAX(seq) FROM outcome_charges WHERE project_key = ? GROUP BY operation_id
         ) ORDER BY occurred_at, seq`
      )
      .all(this.projectKey, this.projectKey)
      .map((row) => chargeRow.parse(row))
  }

  chargeHistory(issueKey: string): OutcomeCharge[] {
    return this.store.db
      .prepare('SELECT * FROM outcome_charges WHERE project_key = ? AND issue_key = ? ORDER BY seq')
      .all(this.projectKey, issueKey)
      .map((row) => chargeRow.parse(row))
  }

  /** A later amount for the same operation replaces the earlier one in every total. */
  charge(charge: NewCharge): boolean {
    const row = this.store.db
      .prepare(
        `SELECT * FROM outcome_charges WHERE project_key = ? AND operation_id = ?
         ORDER BY seq DESC LIMIT 1`
      )
      .get(this.projectKey, charge.operationId)
    const last = row ? chargeRow.parse(row) : null
    if (
      last &&
      last.issueKey === charge.issueKey &&
      last.kind === charge.kind &&
      last.currency === charge.currency &&
      last.micros === charge.micros
    ) {
      return false
    }
    this.store.db
      .prepare(
        `INSERT INTO outcome_charges(
           project_key, operation_id, issue_key, kind, currency, micros, source, evidence, by, note,
           occurred_at, recorded_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        this.projectKey,
        charge.operationId,
        charge.issueKey,
        charge.kind,
        charge.currency,
        charge.micros,
        charge.source,
        charge.evidence,
        charge.by,
        charge.note,
        charge.occurredAt,
        charge.recordedAt
      )
    return true
  }

  checkpoints(): OutcomeCheckpoint[] {
    return this.store.db
      .prepare('SELECT * FROM outcome_checkpoints WHERE project_key = ? ORDER BY pr_key, day')
      .all(this.projectKey)
      .map((row) => checkpointRow.parse(row))
  }

  /** Moves a check that has not been made when the delivery turns out to be earlier or later. */
  planCheckpoint(pullRequestKey: string, day: number, dueAt: number): void {
    this.store.db
      .prepare(
        `INSERT INTO outcome_checkpoints(project_key, pr_key, day, due_at, next_at, state)
         VALUES (?, ?, ?, ?, ?, 'waiting')
         ON CONFLICT(project_key, pr_key, day) DO UPDATE SET
           due_at = excluded.due_at, next_at = excluded.next_at, state = 'waiting', attempts = 0
         WHERE due_at IS NOT excluded.due_at`
      )
      .run(this.projectKey, pullRequestKey, day, dueAt, dueAt)
  }

  dueCheckpoints(now: number, limit: number): OutcomeCheckpoint[] {
    return this.store.db
      .prepare(
        `SELECT * FROM outcome_checkpoints
         WHERE project_key = ? AND state IN ('waiting', 'checking') AND next_at <= ?
         ORDER BY next_at, pr_key, day LIMIT ?`
      )
      .all(this.projectKey, now, limit)
      .map((row) => checkpointRow.parse(row))
  }

  /** Saved before anything is asked, so a check that a restart cut short is made again. */
  startCheckpoint({ pullRequestKey, day }: OutcomeCheckpoint): void {
    this.store.db
      .prepare(
        `UPDATE outcome_checkpoints SET state = 'checking', attempts = attempts + 1
         WHERE project_key = ? AND pr_key = ? AND day = ?`
      )
      .run(this.projectKey, pullRequestKey, day)
  }

  finishCheckpoint(
    { pullRequestKey, day }: OutcomeCheckpoint,
    outcome: { result: CheckpointResult; at: number; retryAt: number | null }
  ): void {
    const { result, at, retryAt } = outcome
    const complete = Object.values(result).every((part) => part !== 'unknown')
    this.store.db
      .prepare(
        `UPDATE outcome_checkpoints
         SET state = ?, next_at = COALESCE(?, next_at), checked_at = ?, result_json = ?
         WHERE project_key = ? AND pr_key = ? AND day = ?`
      )
      .run(
        complete ? 'done' : retryAt === null ? 'incomplete' : 'waiting',
        retryAt,
        at,
        JSON.stringify(result),
        this.projectKey,
        pullRequestKey,
        day
      )
  }

  /** Runs whose launch and review records have not been read at their current revision. */
  dueRunReads(now: number): string[] {
    return this.store.db
      .prepare(
        `SELECT runs.run_id FROM observed_runs AS runs
         LEFT JOIN outcome_run_reads AS reads
           ON reads.project_key = runs.project_key AND reads.run_id = runs.run_id
         WHERE runs.project_key = ? AND runs.detail_state IN ('loaded', 'too_large')
           AND COALESCE(reads.revision, 0) < runs.revision AND COALESCE(reads.due_at, 0) <= ?
         ORDER BY runs.started_ms IS NULL, runs.started_ms DESC, runs.run_id LIMIT ?`
      )
      .all(this.projectKey, now, RUN_READ_BATCH)
      .map((row) => runIdRow.parse(row).run_id)
  }

  finishRunRead(runId: string, revision: number, chargeIds: readonly string[]): void {
    this.store.db
      .prepare(
        `INSERT INTO outcome_run_reads(project_key, run_id, revision, charge_ids_json)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(project_key, run_id) DO UPDATE SET
           revision = excluded.revision, charge_ids_json = excluded.charge_ids_json,
           failures = 0, due_at = 0`
      )
      .run(this.projectKey, runId, revision, JSON.stringify(chargeIds))
  }

  delayRunRead(runId: string, now: number): void {
    this.store.db
      .prepare(
        `INSERT INTO outcome_run_reads(project_key, run_id, revision, charge_ids_json, failures, due_at)
         VALUES (?, ?, 0, '[]', 1, ?)
         ON CONFLICT(project_key, run_id) DO UPDATE SET
           failures = MIN(failures + 1, 10), due_at = ? + MIN(?, ? * (1 << failures))`
      )
      .run(this.projectKey, runId, now + RETRY_BASE_MS, now, RETRY_MAX_MS, RETRY_BASE_MS)
  }

  records(): OutcomeRecords {
    const chargeIds = this.store.db
      .prepare('SELECT charge_ids_json FROM outcome_run_reads WHERE project_key = ?')
      .all(this.projectKey)
      .flatMap((row) =>
        z.array(z.string()).parse(JSON.parse(chargeIdsRow.parse(row).charge_ids_json))
      )
    return {
      issues: this.issues(),
      pullRequests: this.pullRequests(),
      links: this.links(),
      observations: this.observations({ retracted: false }),
      charges: this.charges(),
      runChargeIds: new Set(chargeIds)
    }
  }
}
