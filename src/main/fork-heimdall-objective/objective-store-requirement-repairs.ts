import { z } from 'zod'
import {
  REQUIREMENT_REPAIRS_SHOWN_MAX,
  type RequirementRepairAuthority,
  type RequirementRepairHistory
} from '../../shared/fork-heimdall-objective/requirement-repair-history'
import type { RequirementMapping } from '../../shared/fork-heimdall-objective/requirement-contract'
import type { RequirementVerificationEntry } from '../../shared/fork-heimdall-objective/requirement-verification'
import type Database from '../sqlite/sync-database'
import type { ObjectiveDatabase } from './objective-database'
import { runObjectiveMutation } from './objective-database-transaction'
import { parseJson } from './objective-store-data'
import { allRows } from './objective-store-queries'

const RepairFindingSchema = z
  .object({
    version: z.literal(1),
    approvedRevision: z.number().int().min(1),
    findingId: z.string(),
    evidenceId: z.string().nullable(),
    verdict: z.enum(['partial', 'missing']),
    cause: z.string().nullable(),
    inputDigest: z.string().nullable()
  })
  .strict()

const AppliedRepairSchema = z
  .object({ patchId: z.string(), taskKeys: z.array(z.string()), atMs: z.number() })
  .strict()

export type RequirementRepairGap = Pick<
  RequirementVerificationEntry,
  'id' | 'digest' | 'findingId' | 'evidenceId' | 'verdict' | 'cause' | 'inputDigest'
>

export type RequirementRepairTarget = { planRevisionId: string; repairOrdinal: number }

export function requirementRepairKey({ id, digest }: { id: string; digest: string }): string {
  return `${id}:${digest}`
}

function repairHistory(rows: readonly RepairRow[]): RequirementRepairHistory {
  const lastApplied = rows.findLastIndex(({ applied_json }) => applied_json !== null)
  const applied = rows.flatMap(({ applied_json, authority, finding_json }) =>
    applied_json === null
      ? []
      : [
          {
            ...parseJson(AppliedRepairSchema, applied_json, 'applied requirement repair'),
            authority,
            findingId: parseJson(RepairFindingSchema, finding_json, 'requirement repair finding')
              .findingId
          }
        ]
  )
  const open = rows.slice(lastApplied + 1)
  const openAuthority = open.findLast(({ authority }) => authority !== 'allowance')?.authority
  return {
    appliedCount: applied.length,
    applied: applied.slice(-REQUIREMENT_REPAIRS_SHOWN_MAX),
    openCount: open.length,
    openAuthority: openAuthority && openAuthority !== 'allowance' ? openAuthority : null
  }
}

type RepairRow = {
  requirement_id: string
  requirement_digest: string
  authority: RequirementRepairAuthority
  finding_json: string
  applied_json: string | null
}

/**
 * How often each approved requirement was corrected. Keyed by its wording, so a new tree, session or
 * plan never earns another correction.
 */
export class ObjectiveStoreRequirementRepairs {
  constructor(private readonly database: ObjectiveDatabase) {}

  /** Recorded before the planner starts. A replayed start claims nothing twice. */
  claim(
    args: RequirementRepairTarget & {
      watcherId: string
      approvedRevision: number
      claims: readonly { gap: RequirementRepairGap; authority: RequirementRepairAuthority }[]
      claimedAtMs: number
    }
  ): void {
    runObjectiveMutation(this.database, (db) => {
      const insert = db.prepare(`INSERT INTO requirement_repair
        (plan_revision_id, repair_ordinal, requirement_id, requirement_digest, watcher_id,
         authority, finding_json, claimed_at_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (plan_revision_id, repair_ordinal, requirement_id) DO NOTHING`)
      for (const { gap, authority } of args.claims) {
        const { findingId, evidenceId, verdict, cause, inputDigest } = gap
        insert.run(
          args.planRevisionId,
          args.repairOrdinal,
          gap.id,
          gap.digest,
          args.watcherId,
          authority,
          JSON.stringify(
            RepairFindingSchema.parse({
              version: 1,
              approvedRevision: args.approvedRevision,
              findingId,
              evidenceId,
              verdict,
              cause,
              inputDigest
            })
          ),
          args.claimedAtMs
        )
      }
    })
  }

  /** The requirement IDs one repair was asked to correct. */
  claimed({ planRevisionId, repairOrdinal }: RequirementRepairTarget): string[] {
    return allRows<{ requirement_id: string }>(
      this.database.connection().prepare(`SELECT requirement_id FROM requirement_repair
        WHERE plan_revision_id = ? AND repair_ordinal = ? ORDER BY rowid`),
      planRevisionId,
      repairOrdinal
    ).map((row) => row.requirement_id)
  }

  /** By `requirementRepairKey`; a requirement nobody asked to correct is absent. */
  histories(watcherId: string): Map<string, RequirementRepairHistory> {
    const rows = allRows<RepairRow>(
      this.database.connection().prepare(`SELECT requirement_id, requirement_digest, authority,
          finding_json, applied_json
        FROM requirement_repair WHERE watcher_id = ? ORDER BY rowid`),
      watcherId
    )
    const byRequirement = Map.groupBy(rows, (row) =>
      requirementRepairKey({ id: row.requirement_id, digest: row.requirement_digest })
    )
    return new Map([...byRequirement].map(([key, group]) => [key, repairHistory(group)]))
  }
}

/** Runs inside the transaction that applies the patch, so a restart cannot separate the two. */
export function spendRequirementRepairInTransaction(
  db: Database.Database,
  args: RequirementRepairTarget & {
    patchId: string
    taskKeys: readonly string[]
    mappings: readonly RequirementMapping[]
    atMs: number
  }
): void {
  const claims = allRows<{ requirement_id: string }>(
    db.prepare(`SELECT requirement_id FROM requirement_repair
      WHERE plan_revision_id = ? AND repair_ordinal = ? AND applied_json IS NULL`),
    args.planRevisionId,
    args.repairOrdinal
  )
  const update = db.prepare(`UPDATE requirement_repair SET applied_json = ?
    WHERE plan_revision_id = ? AND repair_ordinal = ? AND requirement_id = ?`)
  for (const { requirement_id: id } of claims) {
    const taskKeys = args.taskKeys.filter((taskKey) =>
      args.mappings.some(
        (mapping) =>
          mapping.taskKey === taskKey &&
          mapping.requirements.some((requirement) => requirement.id === id)
      )
    )
    update.run(
      JSON.stringify(
        AppliedRepairSchema.parse({ patchId: args.patchId, taskKeys, atMs: args.atMs })
      ),
      args.planRevisionId,
      args.repairOrdinal,
      id
    )
  }
}
