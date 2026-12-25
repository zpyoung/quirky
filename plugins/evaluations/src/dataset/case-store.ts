import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { eraseExperimentsOfCase } from '../experiments/experiment-erasure'
import { eraseReviewsOfCase } from '../reviews/review-erasure'
import type { EvaluationsDb } from '../store/evaluations-db'
import {
  caseAnswersSchema,
  caseDigest,
  caseFactsSchema,
  contentDigest,
  evaluationCaseSchema,
  participantInputsSchema,
  type CaseAnswers,
  type CaseFacts,
  type EvaluationCase,
  type ParticipantInputs
} from './evaluation-case'
import type { EvaluatorVault } from './evaluator-vault'

const flag = z.number().transform((value) => value === 1)
const caseRow = z.object({
  case_key: z.string(),
  revision: z.number(),
  digest: z.string(),
  participant_digest: z.string(),
  participant: z.string().nullable(),
  facts: z.string(),
  answers: z.string().nullable(),
  answers_public: flag,
  status: z.enum(['draft', 'admitted', 'rejected', 'withdrawn']),
  created_at: z.number()
})
const eventRow = z.object({
  seq: z.number(),
  revision: z.number(),
  action: z.string(),
  by: z.string(),
  note: z.string().nullable(),
  at: z.number()
})
const checkRow = z.object({ passed: flag, checks: z.string(), at: z.number() })
const checkList = z.array(z.object({ part: z.string(), passed: z.boolean(), detail: z.string() }))
const exposureRow = z.object({
  case_key: z.string(),
  kind: z.enum(['published', 'informed-search', 'reported']),
  source: z.string(),
  at: z.number()
})

export type CaseStatus = z.infer<typeof caseRow>['status']
export type CaseExposure = Omit<z.infer<typeof exposureRow>, 'case_key'>
export type CaseCheck = z.infer<typeof checkList>[number]
export type CaseBody = { participant: ParticipantInputs; answers: CaseAnswers }
export type StoredCase = {
  caseKey: string
  revision: number
  digest: string
  participantDigest: string
  status: CaseStatus
  createdAt: number
  facts: CaseFacts
  /** Null once withdrawn or redacted: the text is gone, and only its digests are kept. */
  body: CaseBody | null
  exposures: CaseExposure[]
  verified: 'passed' | 'failed' | 'not-run'
}

export class DatasetProblem extends Error {
  constructor(
    readonly reason: string,
    readonly detail: string | null = null
  ) {
    super(detail ? `${reason}: ${detail}` : reason)
    this.name = 'DatasetProblem'
  }
}

function replaceIn(value: unknown, replace: (text: string) => string): unknown {
  if (typeof value === 'string') {
    return replace(value)
  }
  if (Array.isArray(value)) {
    return value.map((item) => replaceIn(item, replace))
  }
  return value && typeof value === 'object'
    ? Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, replaceIn(item, replace)])
      )
    : value
}

/** In any project, because they share one key. */
export function holdsSealedCases({ db }: EvaluationsDb): boolean {
  return (
    db.prepare('SELECT 1 FROM dataset_cases WHERE answers_public = 0 LIMIT 1').get() !== undefined
  )
}

/** One project's cases. Revisions never change; their text can only be erased. */
export class CaseStore {
  constructor(
    readonly store: EvaluationsDb,
    private readonly vault: EvaluatorVault,
    readonly projectKey: string
  ) {}

  add(
    raw: EvaluationCase,
    { by, note = null, caseKey }: { by: string; note?: string | null; caseKey?: string }
  ): { caseKey: string; revision: number; added: boolean } {
    const value = evaluationCaseSchema.parse(raw)
    const digest = caseDigest(value)
    return this.store.transaction(() => {
      const existing = this.rows().find(
        (row) => row.digest === digest && row.status !== 'withdrawn'
      )
      if (existing) {
        return { caseKey: existing.case_key, revision: existing.revision, added: false }
      }
      const earlier = caseKey ? this.rows(caseKey) : []
      const previous = earlier.at(-1)
      if (caseKey && !previous) {
        throw new DatasetProblem('case_not_found')
      }
      const key = caseKey ?? `case-${randomUUID()}`
      const revision = (previous?.revision ?? 0) + 1
      this.insert(key, revision, value)
      this.record(key, revision, 'imported', by, note)
      if (value.facts.answersPublishedAt) {
        this.expose(key, 'published', value.facts.answersPublishedAt)
      }
      return { caseKey: key, revision, added: true }
    })
  }

  /** The newest revision of every case, oldest case first. */
  list(): StoredCase[] {
    const newest = new Map(this.rows().map((row) => [row.case_key, row]))
    return [...newest.values()].map((row) => this.stored(row))
  }

  /** Counts that name no case and need no key, for people who may not see the answers. */
  statusCounts(): Partial<Record<CaseStatus, number>> {
    const newest = new Map(this.rows().map((row) => [row.case_key, row.status]))
    const counts: Partial<Record<CaseStatus, number>> = {}
    for (const status of newest.values()) {
      counts[status] = (counts[status] ?? 0) + 1
    }
    return counts
  }

  get(caseKey: string, revision?: number): StoredCase {
    const rows = this.rows(caseKey)
    const row = revision ? rows.find((item) => item.revision === revision) : rows.at(-1)
    if (!row) {
      throw new DatasetProblem('case_not_found')
    }
    return this.stored(row)
  }

  history(caseKey: string) {
    return this.store.db
      .prepare(
        `SELECT seq, revision, action, by, note, at FROM dataset_case_events
         WHERE project_key = ? AND case_key = ? ORDER BY seq`
      )
      .all(this.projectKey, caseKey)
      .map((row) => eventRow.parse(row))
      .map(({ note, ...event }) => ({
        ...event,
        note: note === null ? null : this.vault.unseal(note, this.notePlace(caseKey))
      }))
  }

  checks(caseKey: string, revision: number): (CaseCheck & { at: number })[] {
    const row = this.checkRow(caseKey, revision)
    if (!row) {
      return []
    }
    const stored = this.vault.unseal(row.checks, this.place(caseKey, revision, 'checks'))
    return checkList.parse(JSON.parse(stored)).map((check) => ({ ...check, at: row.at }))
  }

  saveChecks(caseKey: string, revision: number, checks: readonly CaseCheck[], by: string): void {
    this.store.transaction(() => {
      const { status } = this.get(caseKey, revision)
      if (status === 'withdrawn') {
        throw new DatasetProblem('case_withdrawn')
      }
      const passed = checks.length > 0 && checks.every((check) => check.passed)
      // One row, because the names and number of the checks give the label away.
      this.store.db
        .prepare(
          `INSERT OR REPLACE INTO dataset_case_checks(project_key, case_key, revision, passed,
             checks, at) VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(
          this.projectKey,
          caseKey,
          revision,
          passed ? 1 : 0,
          this.vault.seal(
            JSON.stringify(checks),
            this.place(caseKey, revision, 'checks'),
            this.answersArePublic(caseKey, revision)
          ),
          Date.now()
        )
      this.record(caseKey, revision, passed ? 'verified' : 'verification-failed', by, null)
      if (!passed && status === 'admitted') {
        this.setStatus(caseKey, revision, 'draft')
      }
    })
  }

  /** `note` is the reviewer's own account of what they checked. */
  review(
    caseKey: string,
    revision: number,
    decision: 'admitted' | 'rejected',
    by: string,
    note: string
  ): void {
    this.store.transaction(() => {
      const found = this.get(caseKey, revision)
      if (!found.body) {
        throw new DatasetProblem('case_withdrawn')
      }
      if (revision !== this.get(caseKey).revision) {
        throw new DatasetProblem('newer_revision')
      }
      if (decision === 'admitted' && found.verified !== 'passed') {
        throw new DatasetProblem('not_verified')
      }
      this.setStatus(caseKey, revision, decision)
      this.record(caseKey, revision, decision, by, note)
    })
  }

  /** Erases the text of every revision and keeps the digests, provenance and history. */
  withdraw(caseKey: string, by: string, note: string): void {
    this.store.erase(() => {
      const { revision, status } = this.get(caseKey)
      if (status === 'withdrawn') {
        throw new DatasetProblem('case_withdrawn')
      }
      this.eraseRevisions(caseKey, 'withdrawn')
      this.record(caseKey, revision, 'withdrawn', by, note)
    })
  }

  /** Adds a revision without `texts` and erases them from everything stored before it. */
  redact(caseKey: string, texts: readonly string[], by: string, note: string): number {
    return this.store.erase(() => {
      const { revision, digest, facts, body } = this.get(caseKey)
      if (!body) {
        throw new DatasetProblem('case_withdrawn')
      }
      const longestFirst = [...new Set(texts)].sort((a, b) => b.length - a.length)
      const clean = (text: string) =>
        longestFirst.reduce((value, secret) => value.replaceAll(secret, '[redacted]'), text)
      const cleaned = evaluationCaseSchema.safeParse(
        replaceIn({ format: 'quirky.evaluation-case', version: 1, facts, ...body }, clean)
      )
      if (!cleaned.success) {
        throw new DatasetProblem('redaction_breaks_case', z.prettifyError(cleaned.error))
      }
      const notes = this.history(caseKey)
      const earlier = this.rows(caseKey)
        .slice(0, -1)
        .map((row) => this.stored(row))
        .map((item) => [item.facts, item.body])
      const stored = [earlier, notes.map((event) => event.note)]
      if (
        caseDigest(cleaned.data) === digest &&
        JSON.stringify(replaceIn(stored, clean)) === JSON.stringify(stored)
      ) {
        throw new DatasetProblem('nothing_to_redact')
      }
      this.eraseRevisions(caseKey, 'redacted', clean)
      for (const { seq, note: old } of notes) {
        if (old !== null) {
          this.store.db
            .prepare('UPDATE dataset_case_events SET note = ? WHERE seq = ?')
            .run(this.sealNote(caseKey, revision, clean(old)), seq)
        }
      }
      this.insert(caseKey, revision + 1, cleaned.data)
      this.record(caseKey, revision + 1, 'redacted', by, clean(note))
      return revision + 1
    })
  }

  expose(caseKey: string, kind: CaseExposure['kind'], source: string): void {
    this.store.db
      .prepare(
        `INSERT INTO dataset_exposures(project_key, case_key, kind, source, at)
         VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`
      )
      .run(this.projectKey, caseKey, kind, source, Date.now())
  }

  /** Someone who may take part has seen the answers. It can't be undone. */
  reportExposure(caseKey: string, by: string, note: string): void {
    this.store.transaction(() => {
      const { revision } = this.get(caseKey)
      this.expose(caseKey, 'reported', 'evaluator')
      this.record(caseKey, revision, 'exposed', by, note)
    })
  }

  answersArePublic(caseKey: string, revision: number): boolean {
    return this.rows(caseKey).find((row) => row.revision === revision)?.answers_public ?? false
  }

  private insert(caseKey: string, revision: number, value: EvaluationCase): void {
    const isPublic = value.facts.answersPublishedAt !== null
    const seal = (text: string, column: string) =>
      this.vault.seal(text, this.place(caseKey, revision, column), isPublic)
    this.store.db
      .prepare(
        `INSERT INTO dataset_cases(project_key, case_key, revision, digest, participant_digest,
           participant, facts, answers, answers_public, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?)`
      )
      .run(
        this.projectKey,
        caseKey,
        revision,
        caseDigest(value),
        // A participant could work this digest out and look its own case up.
        seal(contentDigest(value.participant), 'participant_digest'),
        seal(JSON.stringify(value.participant), 'participant'),
        seal(JSON.stringify(value.facts), 'facts'),
        seal(JSON.stringify(value.answers), 'answers'),
        isPublic ? 1 : 0,
        Date.now()
      )
  }

  private eraseRevisions(
    caseKey: string,
    why: 'withdrawn' | 'redacted',
    clean: (text: string) => string = (text) => text
  ): void {
    for (const row of this.rows(caseKey)) {
      const place = this.place(caseKey, row.revision, 'facts')
      const facts = JSON.parse(this.vault.unseal(row.facts, place))
      const kept = caseFactsSchema.safeParse(replaceIn(facts, clean))
      if (!kept.success) {
        throw new DatasetProblem('redaction_breaks_case', z.prettifyError(kept.error))
      }
      this.store.db
        .prepare(
          `UPDATE dataset_cases SET participant = NULL, answers = NULL, facts = ?,
             status = 'withdrawn' WHERE project_key = ? AND case_key = ? AND revision = ?`
        )
        .run(
          this.vault.seal(JSON.stringify(kept.data), place, row.answers_public),
          this.projectKey,
          caseKey,
          row.revision
        )
    }
    this.store.db
      .prepare('DELETE FROM dataset_case_checks WHERE project_key = ? AND case_key = ?')
      .run(this.projectKey, caseKey)
    this.store.db
      .prepare(
        `UPDATE dataset_experiments SET unreplayable_reason = COALESCE(unreplayable_reason, ?)
         WHERE project_key = ? AND experiment_id IN
           (SELECT experiment_id FROM dataset_experiment_cases
            WHERE project_key = ? AND case_key = ?)`
      )
      .run(`case_${why}`, this.projectKey, this.projectKey, caseKey)
    // Test output can quote the case.
    this.store.db
      .prepare(
        `UPDATE dataset_results SET detail = NULL WHERE project_key = ? AND (experiment_id, task_id)
           IN (SELECT experiment_id, task_id FROM dataset_experiment_cases
               WHERE project_key = ? AND case_key = ?)`
      )
      .run(this.projectKey, this.projectKey, caseKey)
    const inputs = this.rows(caseKey).map((row) =>
      this.vault.unseal(
        row.participant_digest,
        this.place(caseKey, row.revision, 'participant_digest')
      )
    )
    eraseReviewsOfCase(this.store, this.vault, this.projectKey, caseKey, new Set(inputs))
    eraseExperimentsOfCase(this.store, this.vault, this.projectKey, caseKey)
  }

  private rows(caseKey?: string): z.infer<typeof caseRow>[] {
    return this.store.db
      .prepare(
        `SELECT * FROM dataset_cases WHERE project_key = ? AND (? IS NULL OR case_key = ?)
         ORDER BY created_at, case_key, revision`
      )
      .all(this.projectKey, caseKey ?? null, caseKey ?? null)
      .map((row) => caseRow.parse(row))
  }

  private stored(row: z.infer<typeof caseRow>): StoredCase {
    const unseal = (text: string, column: string) =>
      this.vault.unseal(text, this.place(row.case_key, row.revision, column))
    const checks = this.checkRow(row.case_key, row.revision)
    return {
      caseKey: row.case_key,
      revision: row.revision,
      digest: row.digest,
      participantDigest: unseal(row.participant_digest, 'participant_digest'),
      status: row.status,
      createdAt: row.created_at,
      facts: caseFactsSchema.parse(JSON.parse(unseal(row.facts, 'facts'))),
      body:
        row.participant === null || row.answers === null
          ? null
          : {
              participant: participantInputsSchema.parse(
                JSON.parse(unseal(row.participant, 'participant'))
              ),
              answers: caseAnswersSchema.parse(JSON.parse(unseal(row.answers, 'answers')))
            },
      exposures: this.store.db
        .prepare(
          `SELECT case_key, kind, source, at FROM dataset_exposures
           WHERE project_key = ? AND case_key = ? ORDER BY at`
        )
        .all(this.projectKey, row.case_key)
        .map((exposure) => exposureRow.parse(exposure))
        .map(({ kind, source, at }) => ({ kind, source, at })),
      verified: checks ? (checks.passed ? 'passed' : 'failed') : 'not-run'
    }
  }

  private setStatus(caseKey: string, revision: number, status: CaseStatus): void {
    this.store.db
      .prepare(
        `UPDATE dataset_cases SET status = ?
         WHERE project_key = ? AND case_key = ? AND revision = ?`
      )
      .run(status, this.projectKey, caseKey, revision)
  }

  private record(
    caseKey: string,
    revision: number,
    action: string,
    by: string,
    note: string | null
  ): void {
    this.store.db
      .prepare(
        `INSERT INTO dataset_case_events(project_key, case_key, revision, action, by, note, at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        this.projectKey,
        caseKey,
        revision,
        action,
        by,
        note === null ? null : this.sealNote(caseKey, revision, note),
        Date.now()
      )
  }

  private sealNote(caseKey: string, revision: number, note: string): string {
    return this.vault.seal(note, this.notePlace(caseKey), this.answersArePublic(caseKey, revision))
  }

  private notePlace(caseKey: string): string {
    return `${this.projectKey}/${caseKey}/note`
  }

  private place(caseKey: string, revision: number, column: string): string {
    return `${this.projectKey}/${caseKey}/${revision}/${column}`
  }

  private checkRow(caseKey: string, revision: number) {
    const row = this.store.db
      .prepare(
        `SELECT passed, checks, at FROM dataset_case_checks
         WHERE project_key = ? AND case_key = ? AND revision = ?`
      )
      .get(this.projectKey, caseKey, revision)
    return row && checkRow.parse(row)
  }
}
