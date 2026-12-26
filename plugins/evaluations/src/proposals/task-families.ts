import { z } from 'zod'
import { canonicalDigest } from '../evidence/canonical-digest'
import { decisionReason, type Actor, type DecisionReason } from '../evidence/evidence-records'
import type { EvaluationsDb } from '../store/evaluations-db'

const revisionRow = z.object({ revision: z.number() })
const groupRow = z.object({
  family_id: z.string(),
  recorded_by: z.string(),
  recorded_at: z.number(),
  withdrawn_by: z.string().nullable(),
  withdrawn_at: z.number().nullable()
})
const memberRow = z.object({ issue_key: z.string(), family_id: z.string() })
const knownIssueRow = z.object({
  issue_key: z.string(),
  external_id: z.string(),
  uid: z.string().nullable()
})

export type RecordedFamily = {
  familyId: string
  issueKeys: string[]
  by: Actor
  at: number
}

export type FamilyGrouping = { revision: number; digest: string }

type Outcome =
  | { ok: true; revision: number; digest: string }
  | { ok: false; reasons: DecisionReason[] }

const actorText = (actor: Actor): string => JSON.stringify(actor)
const actorOf = (text: string): Actor => {
  const parsed = z
    .object({ kind: z.enum(['user', 'agent', 'plugin']), id: z.string() })
    .parse(JSON.parse(text))
  return parsed
}

function revisionOf(db: EvaluationsDb, projectKey: string): number {
  const row = db.db
    .prepare('SELECT revision FROM task_family_state WHERE project_key = ?')
    .get(projectKey)
  return row === undefined ? 0 : revisionRow.parse(row).revision
}

function bumpRevision(db: EvaluationsDb, projectKey: string, by: Actor, now: number): number {
  const revision = revisionOf(db, projectKey) + 1
  db.db
    .prepare(
      `INSERT INTO task_family_state(project_key, revision, updated_by, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(project_key) DO UPDATE SET revision = excluded.revision,
         updated_by = excluded.updated_by, updated_at = excluded.updated_at`
    )
    .run(projectKey, revision, actorText(by), now)
  return revision
}

/** The grouping a snapshot pins. Null before anyone recorded a family. */
export function familyGroupingOf(db: EvaluationsDb, projectKey: string): FamilyGrouping | null {
  const revision = revisionOf(db, projectKey)
  if (revision === 0) {
    return null
  }
  const groups = taskFamiliesOf(db, projectKey).map(({ familyId, issueKeys }) => [
    familyId,
    issueKeys
  ])
  return { revision, digest: canonicalDigest('task-families', [revision, groups]) }
}

/** Active groups, oldest first. A withdrawn group stays in the table but groups nothing. */
export function taskFamiliesOf(db: EvaluationsDb, projectKey: string): RecordedFamily[] {
  const groups = groupRow.array().parse(
    db.db
      .prepare(
        `SELECT family_id, recorded_by, recorded_at, withdrawn_by, withdrawn_at
           FROM task_family_groups WHERE project_key = ? AND withdrawn_at IS NULL
           ORDER BY recorded_at, family_id`
      )
      .all(projectKey)
  )
  const members = memberRow
    .array()
    .parse(
      db.db
        .prepare(
          'SELECT issue_key, family_id FROM task_family_members WHERE project_key = ? ORDER BY issue_key'
        )
        .all(projectKey)
    )
  return groups.map((group) => ({
    familyId: group.family_id,
    issueKeys: members
      .filter(({ family_id }) => family_id === group.family_id)
      .map(({ issue_key }) => issue_key),
    by: actorOf(group.recorded_by),
    at: group.recorded_at
  }))
}

/** Issue key to its recorded family. Unrecorded issues are absent, never given a family. */
export function familyMapOf(db: EvaluationsDb, projectKey: string): ReadonlyMap<string, string> {
  const members = memberRow
    .array()
    .parse(
      db.db
        .prepare('SELECT issue_key, family_id FROM task_family_members WHERE project_key = ?')
        .all(projectKey)
    )
  return new Map(members.map(({ issue_key, family_id }) => [issue_key, family_id]))
}

/**
 * Records that these issues are one family, from a maintainer's explicit decision. Repeating the
 * same grouping returns the family that is there. An issue in another family refuses the record,
 * so independence is never inferred from issue IDs, summaries or branches.
 */
export function recordTaskFamily(
  db: EvaluationsDb,
  projectKey: string,
  issueKeys: readonly string[],
  by: Actor,
  now: number
): Outcome {
  const keys = [...new Set(issueKeys.map((key) => key.trim()).filter((key) => key !== ''))].sort()
  if (keys.length === 0) {
    return { ok: false, reasons: [decisionReason('family_issues_needed')] }
  }
  return db.transaction(() => {
    const families = taskFamiliesOf(db, projectKey)
    const existing = families.find(
      ({ issueKeys: grouped }) =>
        grouped.length === keys.length && grouped.every((key, index) => key === keys[index])
    )
    if (existing) {
      const grouping = familyGroupingOf(db, projectKey)
      return {
        ok: true,
        revision: grouping?.revision ?? 0,
        digest: grouping?.digest ?? canonicalDigest('task-families', [0, []])
      }
    }
    const grouped = new Set(families.flatMap(({ issueKeys: members }) => members))
    const conflict = keys.find((key) => grouped.has(key))
    if (conflict) {
      return {
        ok: false,
        reasons: [decisionReason('family_already_grouped', conflict)]
      }
    }
    const familyId = `family-${canonicalDigest('issue-family', [projectKey, keys, now, by.id]).slice(0, 40)}`
    db.db
      .prepare(
        `INSERT INTO task_family_groups(
           project_key, family_id, recorded_by, recorded_at, withdrawn_by, withdrawn_at)
         VALUES (?, ?, ?, ?, NULL, NULL)
         ON CONFLICT(project_key, family_id) DO UPDATE SET recorded_by = excluded.recorded_by,
           recorded_at = excluded.recorded_at, withdrawn_by = NULL, withdrawn_at = NULL`
      )
      .run(projectKey, familyId, actorText(by), now)
    const insert = db.db.prepare(
      'INSERT INTO task_family_members(project_key, issue_key, family_id) VALUES (?, ?, ?)'
    )
    for (const key of keys) {
      insert.run(projectKey, key, familyId)
    }
    const revision = bumpRevision(db, projectKey, by, now)
    return { ok: true, revision, digest: familyGroupingOf(db, projectKey)?.digest ?? '' }
  })
}

/**
 * Resolves what a person typed to the qualified keys the observer looks up. An ordinary issue ID
 * matches the project's known issues by their external ID or uid; a full key matches itself. An
 * ID nobody knows, or one several issues share, is refused instead of recording a grouping that
 * would silently never apply.
 */
export function resolveIssueKeys(
  db: EvaluationsDb,
  projectKey: string,
  entered: readonly string[]
): { ok: true; keys: string[] } | { ok: false; reasons: DecisionReason[] } {
  const known = knownIssueRow
    .array()
    .parse(
      db.db
        .prepare('SELECT issue_key, external_id, uid FROM outcome_issues WHERE project_key = ?')
        .all(projectKey)
    )
  const reasons: DecisionReason[] = []
  const keys: string[] = []
  for (const raw of entered) {
    const wanted = raw.trim()
    if (wanted === '') {
      continue
    }
    const matches = new Set(
      known
        .filter(
          ({ issue_key, external_id, uid }) =>
            issue_key === wanted || external_id === wanted || uid === wanted
        )
        .map(({ issue_key }) => issue_key)
    )
    if (matches.size === 1) {
      for (const key of matches) {
        keys.push(key)
      }
    } else {
      reasons.push(
        decisionReason(
          matches.size === 0 ? 'family_issue_unknown' : 'family_issue_ambiguous',
          wanted
        )
      )
    }
  }
  return reasons.length > 0 ? { ok: false, reasons } : { ok: true, keys: [...new Set(keys)] }
}

/** Records a family from typed IDs, resolved against the project's known issues first. */
export function recordEnteredFamily(
  db: EvaluationsDb,
  projectKey: string,
  entered: readonly string[],
  by: Actor,
  now: number
): Outcome {
  const resolved = resolveIssueKeys(db, projectKey, entered)
  return resolved.ok
    ? recordTaskFamily(db, projectKey, resolved.keys, by, now)
    : { ok: false, reasons: resolved.reasons }
}

/** Withdraws a grouping. Its groups stop counting, and the bumped revision moves every digest. */
export function withdrawTaskFamily(
  db: EvaluationsDb,
  projectKey: string,
  familyId: string,
  by: Actor,
  now: number
): Outcome {
  return db.transaction(() => {
    const row = db.db
      .prepare(
        `SELECT family_id, recorded_by, recorded_at, withdrawn_by, withdrawn_at
         FROM task_family_groups WHERE project_key = ? AND family_id = ?`
      )
      .get(projectKey, familyId)
    if (row === undefined) {
      return { ok: false, reasons: [decisionReason('family_unknown', familyId)] }
    }
    const group = groupRow.parse(row)
    if (group.withdrawn_at !== null) {
      const grouping = familyGroupingOf(db, projectKey)
      return {
        ok: true,
        revision: grouping?.revision ?? 0,
        digest: grouping?.digest ?? canonicalDigest('task-families', [0, []])
      }
    }
    db.db
      .prepare(
        `UPDATE task_family_groups SET withdrawn_by = ?, withdrawn_at = ?
         WHERE project_key = ? AND family_id = ?`
      )
      .run(actorText(by), now, projectKey, familyId)
    db.db
      .prepare('DELETE FROM task_family_members WHERE project_key = ? AND family_id = ?')
      .run(projectKey, familyId)
    const revision = bumpRevision(db, projectKey, by, now)
    return { ok: true, revision, digest: familyGroupingOf(db, projectKey)?.digest ?? '' }
  })
}

export function deleteTaskFamilies({ db }: Pick<EvaluationsDb, 'db'>, projectKey: string): void {
  db.prepare('DELETE FROM task_family_members WHERE project_key = ?').run(projectKey)
  db.prepare('DELETE FROM task_family_groups WHERE project_key = ?').run(projectKey)
  db.prepare('DELETE FROM task_family_state WHERE project_key = ?').run(projectKey)
}
