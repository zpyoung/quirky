import type { ObjectivePlanTask } from '../../shared/fork-heimdall-objective/plan-schema'
import {
  carryRequirementMappings,
  evaluateRequirementCoverage
} from '../../shared/fork-heimdall-objective/requirement-coverage'
import {
  RequirementMappingsSchema,
  RequirementRevisionSchema,
  type RequirementMapping,
  type RequirementRevision
} from '../../shared/fork-heimdall-objective/requirement-contract'
import type Database from '../sqlite/sync-database'
import { parseJson, type RevisionAmendmentRefusal } from './objective-store-data'
import { oneRow } from './objective-store-queries'

export type RequirementMappingTarget = { kind: 'revision' | 'patch'; id: string }

export function readApprovedRequirements(
  db: Database.Database,
  watcherId: string,
  revision?: number
): RequirementRevision | null {
  const row = oneRow<{ payload_json: string }>(
    db.prepare(`SELECT payload_json FROM requirement_revision
      WHERE watcher_id = ? AND (? IS NULL OR revision = ?) ORDER BY revision DESC LIMIT 1`),
    watcherId,
    revision ?? null,
    revision ?? null
  )
  return row ? parseJson(RequirementRevisionSchema, row.payload_json, 'requirement revision') : null
}

export function readRequirementMappings(
  db: Database.Database,
  target: RequirementMappingTarget
): RequirementMapping[] | null {
  const row = oneRow<{ mappings_json: string }>(
    db.prepare(
      'SELECT mappings_json FROM requirement_mapping WHERE target_kind = ? AND target_id = ?'
    ),
    target.kind,
    target.id
  )
  return row
    ? parseJson(RequirementMappingsSchema, row.mappings_json, 'requirement mappings')
    : null
}

export function saveRequirementMappings(
  db: Database.Database,
  watcherId: string,
  target: RequirementMappingTarget,
  mappings: readonly RequirementMapping[]
): void {
  db.prepare(
    `INSERT INTO requirement_mapping (target_kind, target_id, watcher_id, mappings_json)
     VALUES (?, ?, ?, ?)
     ON CONFLICT (target_kind, target_id) DO UPDATE SET mappings_json = excluded.mappings_json`
  ).run(target.kind, target.id, watcherId, JSON.stringify(mappings))
}

/** True when the revision already has every one of these mappings. */
export function revisionHasMappings(
  db: Database.Database,
  revisionId: string,
  declared: readonly RequirementMapping[]
): boolean {
  const text = (mappings: readonly RequirementMapping[]) =>
    RequirementMappingsSchema.parse(mappings).map((mapping) => JSON.stringify(mapping))
  const stored = new Set(
    text(readRequirementMappings(db, { kind: 'revision', id: revisionId }) ?? [])
  )
  return text(declared).every((mapping) => stored.has(mapping))
}

/**
 * Moves a revision's mappings along with an amendment, in the amendment's own transaction. Returns a
 * refusal before writing anything when `keepCoverage` is set and a planned requirement would lose its
 * last task. A plan that was never mapped, and is not being mapped now, is left alone.
 */
export function amendRequirementMappings(
  db: Database.Database,
  args: {
    watcherId: string
    revisionId: string
    previousPlan: readonly ObjectivePlanTask[]
    nextPlan: readonly ObjectivePlanTask[]
    declared: readonly RequirementMapping[] | undefined
    keepCoverage: boolean
  }
): RevisionAmendmentRefusal | null {
  const target = { kind: 'revision', id: args.revisionId } as const
  const previous = readRequirementMappings(db, target)
  if (previous === null && args.declared === undefined) {
    return null
  }
  const mappings = carryRequirementMappings({
    previousPlan: args.previousPlan,
    nextPlan: args.nextPlan,
    previous: previous ?? [],
    declared: args.declared ?? []
  })
  const approved = args.keepCoverage ? readApprovedRequirements(db, args.watcherId) : null
  if (approved) {
    const owedBefore = new Set(
      evaluateRequirementCoverage(approved.requirements, previous ?? []).uncoveredIds
    )
    const dropped = evaluateRequirementCoverage(
      approved.requirements,
      mappings
    ).uncoveredIds.filter((id) => !owedBefore.has(id))
    if (dropped.length > 0) {
      return { ok: false, reason: 'drops-requirement-coverage', detail: dropped.join(', ') }
    }
  }
  saveRequirementMappings(db, args.watcherId, target, mappings)
  return null
}
