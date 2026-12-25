import type { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { inTransaction } from '../store/index-db'
import {
  EVIDENCE_VERSION,
  MAPPING_LIMITS,
  mappingKind,
  runRule,
  storedTargets,
  type Alternative,
  type MappingKind,
  type Proposer
} from './mapping-contract'
import { openMappingDb } from './mapping-db'
import { evidenceKey } from './mapping-targets'

const text = z.string()
const number = z.number()
const proposer = z.enum(['agent', 'desktop', 'paired-device'])

const mappingRow = z
  .object({
    id: text,
    link_id: text,
    project_key: text,
    objective_id: text,
    requirement_id: text,
    scenario_id: text.nullable(),
    requirement_revision: number,
    requirement_digest: text,
    obligation_digest: text,
    source_digest: text,
    generation_id: text,
    workspace_id: text,
    evidence_version: number,
    targets: text,
    choice: number.nullable(),
    replaces: text.nullable(),
    decision: z.enum(['proposed', 'confirmed', 'rejected']),
    revision: number,
    proposer,
    decided_on: z.enum(['desktop', 'paired-device']).nullable(),
    confidence: z.enum(['low', 'medium', 'high']),
    rationale: text,
    created_at: number,
    decided_at: number.nullable(),
    expects: text.nullable(),
    rejection: text.nullable()
  })
  .transform((row) => {
    const targets: unknown = JSON.parse(row.targets)
    const current = row.evidence_version === EVIDENCE_VERSION
    return {
      id: row.id,
      linkId: row.link_id,
      projectKey: row.project_key,
      objectiveId: row.objective_id,
      requirementId: row.requirement_id,
      scenarioId: row.scenario_id,
      requirementRevision: row.requirement_revision,
      requirementDigest: row.requirement_digest,
      obligationDigest: row.obligation_digest,
      sourceDigest: row.source_digest,
      generationId: row.generation_id,
      workspaceId: row.workspace_id,
      evidenceVersion: row.evidence_version,
      kind: z.object({ kind: mappingKind }).parse(targets).kind,
      /** Empty when the evidence was stored in another format. */
      alternatives: current ? storedTargets.parse(targets).alternatives : [],
      choice: row.choice,
      replaces: row.replaces,
      decision: row.decision,
      revision: row.revision,
      proposer: row.proposer,
      decidedOn: row.decided_on,
      confidence: row.confidence,
      rationale: row.rationale,
      createdAt: row.created_at,
      decidedAt: row.decided_at,
      expects: row.expects === null ? null : runRule.parse(JSON.parse(row.expects)),
      rejectionReason: row.rejection
    }
  })
export type StoredMapping = z.output<typeof mappingRow>

const eventRow = z.object({
  at: number,
  kind: z.enum(['proposed', 'confirmed', 'rejected']),
  actor: proposer,
  reason: text.nullable()
})
export type MappingEvent = z.infer<typeof eventRow>

export type NewMapping = Pick<
  StoredMapping,
  | 'id'
  | 'linkId'
  | 'projectKey'
  | 'objectiveId'
  | 'requirementId'
  | 'scenarioId'
  | 'requirementRevision'
  | 'requirementDigest'
  | 'obligationDigest'
  | 'sourceDigest'
  | 'generationId'
  | 'workspaceId'
  | 'replaces'
  | 'proposer'
  | 'confidence'
  | 'rationale'
  | 'expects'
> & { kind: MappingKind; alternatives: Alternative[] }

export type Decision = {
  projectKey: string
  id: string
  /** What the person saw. Anything newer refuses the decision. */
  revision: number
  decision: 'confirmed' | 'rejected'
  choice: number | null
  reason: string | null
  actor: Exclude<Proposer, 'agent'>
}

/** The file of the links can't be read or written. What SQLite said stays here. */
export class MappingsUnavailable extends Error {
  constructor() {
    super('mappings_unavailable')
    this.name = 'MappingsUnavailable'
  }
}

const countRow = z.object({ total: z.number() })
const keyRow = z.object({ project_key: z.string() })

const SELECT = `SELECT mappings.*, (
  SELECT reason FROM events WHERE mapping_id = mappings.id AND kind = 'rejected'
  ORDER BY rowid DESC LIMIT 1
) AS rejection FROM mappings`

/** The code an alternative stands for: its function, and what a chosen call of it leads to. */
function placesOf(one: Alternative): { path: string; symbol: string; code: string | null }[] {
  if (one.is === 'nowhere') {
    return []
  }
  const led = one.is === 'call' && 'path' in one.to ? [one.to] : []
  return [one.at, ...led].map(({ path, symbol, code }) => ({ path, symbol, code }))
}

/**
 * Whether a proposal says again what a person rejected: the same words and code, whatever gap it would
 * close. A rule doesn't bring a rejected link back, and a rejected rule doesn't block the link itself.
 */
function repeats(one: StoredMapping, other: NewMapping): boolean {
  return (
    (one.expects === null || one.expects.rule === other.expects?.rule) &&
    one.obligationDigest === other.obligationDigest &&
    one.workspaceId === other.workspaceId &&
    isDeepStrictEqual(one.alternatives.map(evidenceKey), other.alternatives.map(evidenceKey))
  )
}

/** Keeps who linked what to an approved scenario, and what a person decided. No text of a brief. */
export class MappingStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly now: () => number = Date.now
  ) {}

  ofObjective(projectKey: string, objectiveId: string): StoredMapping[] {
    return this.rows('project_key = ? AND objective_id = ?', projectKey, objectiveId)
  }

  ofLink(projectKey: string, linkId: string): StoredMapping[] {
    return this.rows('project_key = ? AND link_id = ?', projectKey, linkId)
  }

  get(projectKey: string, id: string): StoredMapping | null {
    return this.rows('project_key = ? AND id = ?', projectKey, id)[0] ?? null
  }

  /** Links whose evidence names this file, this symbol or code that is the same as one of these. */
  atPlace(
    projectKey: string,
    { path, symbol, codes }: { path: string; symbol?: string | undefined; codes: readonly string[] }
  ): StoredMapping[] {
    return this.rows(
      `project_key = ? AND id IN (
         SELECT mapping_id FROM places WHERE path = ? AND (? IS NULL OR symbol = ?)
         UNION SELECT mapping_id FROM places WHERE code IN (SELECT value FROM json_each(?)))`,
      projectKey,
      path,
      symbol ?? null,
      symbol ?? null,
      JSON.stringify(codes)
    )
  }

  events(id: string): MappingEvent[] {
    return this.guarded(() =>
      this.db
        .prepare('SELECT * FROM events WHERE mapping_id = ? ORDER BY at, rowid')
        .all(id)
        .map((row) => eventRow.parse(row))
    )
  }

  /**
   * Keeps a proposal, or gives back the one that says the same. `outdated` are open versions of this
   * link that no longer hold, which make way unless somebody ever decided about them. Only a person
   * may bring back what was rejected.
   */
  propose(
    mapping: NewMapping,
    outdated: readonly string[]
  ): { mapping: StoredMapping; created: boolean } | 'rejected_before' | 'too_many_mappings' {
    return this.guarded(() => {
      let removed = 0
      const outcome = inTransaction(this.db, () => {
        const { id, projectKey, linkId } = mapping
        const versions = this.ofLink(projectKey, linkId)
        const known = versions.find((one) => one.id === id)
        if (known && known.decision !== 'rejected') {
          return { mapping: known, created: false }
        }
        const isRefused = (one: StoredMapping) =>
          one.decision === 'rejected' && repeats(one, mapping)
        if (mapping.proposer === 'agent' && versions.some(isRefused)) {
          return 'rejected_before'
        }
        if (known) {
          return this.reopen(known, mapping)
        }
        for (const old of outdated) {
          // Every decision raises the revision, so the first one holds no history.
          removed += this.remove('id = ? AND link_id = ? AND revision = 1', old, linkId)
        }
        const kept = this.count('project_key = ?', projectKey)
        const decided = this.count(
          `project_key = ? AND link_id = ? AND decision <> 'proposed'`,
          projectKey,
          linkId
        )
        if (kept >= MAPPING_LIMITS.projectMappings || decided >= MAPPING_LIMITS.decidedVersions) {
          return 'too_many_mappings'
        }
        this.insert(mapping)
        return { mapping: this.get(projectKey, id)!, created: true }
      })
      if (removed > 0) {
        this.scrub()
      }
      return outcome
    })
  }

  /** Writes a decision and its event together, or nothing. */
  decide({
    projectKey,
    id,
    revision,
    decision,
    choice,
    reason,
    actor
  }: Decision): StoredMapping | 'mapping_changed' | 'too_many_mappings' {
    return this.guarded(() =>
      inTransaction(this.db, () => {
        if (this.isFull(id)) {
          return 'too_many_mappings'
        }
        const now = this.now()
        const { changes } = this.db
          .prepare(
            `UPDATE mappings SET decision = ?, choice = ?, decided_on = ?, decided_at = ?,
               revision = revision + 1
             WHERE project_key = ? AND id = ? AND revision = ?`
          )
          .run(decision, choice, actor, now, projectKey, id, revision)
        if (changes !== 1) {
          return 'mapping_changed'
        }
        this.record(id, now, decision, actor, reason)
        return this.get(projectKey, id)!
      })
    )
  }

  /** Deletes the links of projects whose grant ended. A failure is made up for by the next call. */
  purge(approvedKeys: readonly string[]): void {
    try {
      const revoked = this.db
        .prepare('SELECT DISTINCT project_key FROM mappings')
        .all()
        .map((row) => keyRow.parse(row).project_key)
        .filter((key) => !approvedKeys.includes(key))
      if (revoked.length > 0) {
        inTransaction(this.db, () => {
          revoked.forEach((key) => this.remove('project_key = ?', key))
        })
        this.scrub()
      }
    } catch {
      // Nothing can be read for a project without a grant, and the index has to go on working.
    }
  }

  close(): void {
    this.db.close()
  }

  private rows(where: string, ...values: (string | null)[]): StoredMapping[] {
    return this.guarded(() =>
      this.db
        .prepare(`${SELECT} WHERE ${where} ORDER BY mappings.created_at, mappings.rowid`)
        .all(...values)
        .map((row) => mappingRow.parse(row))
    )
  }

  private reopen(known: StoredMapping, { proposer: actor, confidence, rationale }: NewMapping) {
    if (this.isFull(known.id)) {
      return 'too_many_mappings' as const
    }
    this.db
      .prepare(
        `UPDATE mappings SET decision = 'proposed', choice = NULL, decided_on = NULL,
           decided_at = NULL, proposer = ?, confidence = ?, rationale = ?, revision = revision + 1
         WHERE id = ?`
      )
      .run(actor, confidence, rationale, known.id)
    this.record(known.id, this.now(), 'proposed', actor, null)
    return { mapping: this.get(known.projectKey, known.id)!, created: true }
  }

  private insert(mapping: NewMapping): void {
    const { id, kind, alternatives } = mapping
    const now = this.now()
    this.db
      .prepare(
        `INSERT INTO mappings (id, link_id, project_key, objective_id, requirement_id, scenario_id,
           requirement_revision, requirement_digest, obligation_digest, source_digest, generation_id,
           workspace_id, evidence_version, targets, replaces, decision, revision, proposer,
           confidence, rationale, created_at, expects)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'proposed', 1, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        mapping.linkId,
        mapping.projectKey,
        mapping.objectiveId,
        mapping.requirementId,
        mapping.scenarioId,
        mapping.requirementRevision,
        mapping.requirementDigest,
        mapping.obligationDigest,
        mapping.sourceDigest,
        mapping.generationId,
        mapping.workspaceId,
        EVIDENCE_VERSION,
        JSON.stringify({ kind, alternatives }),
        mapping.replaces,
        mapping.proposer,
        mapping.confidence,
        mapping.rationale,
        now,
        mapping.expects && JSON.stringify(mapping.expects)
      )
    const place = this.db.prepare('INSERT INTO places VALUES (?, ?, ?, ?)')
    for (const { path, symbol, code } of alternatives.flatMap(placesOf)) {
      place.run(id, path, symbol, code)
    }
    this.record(id, now, 'proposed', mapping.proposer, null)
  }

  private record(
    id: string,
    at: number,
    kind: MappingEvent['kind'],
    actor: Proposer,
    reason: string | null
  ): void {
    this.db.prepare('INSERT INTO events VALUES (?, ?, ?, ?, ?)').run(id, at, kind, actor, reason)
  }

  private isFull(id: string): boolean {
    const { total } = countRow.parse(
      this.db.prepare('SELECT COUNT(*) AS total FROM events WHERE mapping_id = ?').get(id)
    )
    return total >= MAPPING_LIMITS.events
  }

  private count(where: string, ...values: string[]): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS total FROM mappings WHERE ${where}`)
    return countRow.parse(row.get(...values)).total
  }

  private remove(where: string, ...values: string[]): number {
    const chosen = `SELECT id FROM mappings WHERE ${where}`
    for (const table of ['places', 'events']) {
      this.db.prepare(`DELETE FROM ${table} WHERE mapping_id IN (${chosen})`).run(...values)
    }
    return Number(this.db.prepare(`DELETE FROM mappings WHERE ${where}`).run(...values).changes)
  }

  /** The log can still hold what was just removed. */
  private scrub(): void {
    this.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').all()
  }

  private guarded<T>(work: () => T): T {
    try {
      return work()
    } catch {
      throw new MappingsUnavailable()
    }
  }
}

/** Null when the file can't be used, which leaves the index and everything else as it is. */
export function openMappings(profileDirectory: string): MappingStore | null {
  const db = openMappingDb(profileDirectory)
  return db && new MappingStore(db)
}
