// The host's objective authority for Pi candidate checkpoints: which objective revision is
// current for one chat and workspace, which earlier ones stay browsable, and how the owner
// explicitly sets or advances it. The legacy initial revision is current only until the owner
// sets an explicit objective; an ordinary follow-up message never moves it.

import { realpath } from 'node:fs/promises'
import { isDefinitiveAbsence } from '../../../../shared/definitive-filesystem-absence'
import {
  normalizeObjectiveAllowedPaths,
  piCandidateObjectiveRevision,
  type PiCandidateObjectiveSetResult,
  type PiCandidateObjectiveState,
  type PiCandidateObjectiveView,
  type PiCandidateRefusal
} from '../../../../shared/pi-candidate-checkpoint'
import {
  RECENT_CANDIDATES_KEPT,
  type CandidateKey,
  type PiCandidateCheckpointRecords
} from './pi-candidate-checkpoint-records'
import { OBJECTIVES_LIST_LIMIT, type StoredObjective } from './pi-candidate-objective-records'
import { releaseCandidateTrees, snapshotWorkspaceTree } from './pi-candidate-checkpoint-tree'
import { candidateRolesOf } from './pi-candidate-views'

const refused = (reason: PiCandidateRefusal): { ok: false; reason: PiCandidateRefusal } => ({
  ok: false,
  reason
})

function objectiveViewOf(row: StoredObjective): PiCandidateObjectiveView {
  return {
    revision: row.objectiveRevision,
    label: row.label,
    seq: row.seq,
    at: row.at,
    ...(row.allowedPaths.length > 0 ? { allowedPaths: [...row.allowedPaths] } : {})
  }
}

/** The legacy initial objective as a view: seq 0, unlabeled, no set time. */
export function legacyCandidateObjectiveView(): PiCandidateObjectiveView {
  return { revision: piCandidateObjectiveRevision(), label: null, seq: 0, at: null }
}

/** The host's current objective revision for one chat and workspace: the latest explicit
 *  objective the owner set, or the legacy initial revision until then. Callers gate writes on
 *  a readable store first; an unreadable store never manufactures a revision here. */
export function currentCandidateObjectiveRevision(
  records: PiCandidateCheckpointRecords,
  sessionId: string,
  workspaceId: string
): string | null {
  if (!records.candidateObjectives.canRead()) {
    return null
  }
  const current = records.candidateObjectives.currentObjective({ sessionId, workspaceId })
  return current?.objectiveRevision ?? piCandidateObjectiveRevision()
}

/** The current objective and every revision worth browsing for one chat, bounded to the newest
 *  objectives. The legacy objective stays listed while it is current or still holds candidates
 *  or restores, so earlier work remains browsable after the owner moves on. Null when the
 *  objective store cannot be read: unavailable is not the legacy revision. */
export function candidateObjectiveState(
  records: PiCandidateCheckpointRecords,
  sessionId: string,
  workspaceId: string
): PiCandidateObjectiveState | null {
  if (!records.candidateObjectives.canRead()) {
    return null
  }
  const key = { sessionId, workspaceId }
  const rows = records.candidateObjectives.listObjectives(key, OBJECTIVES_LIST_LIMIT)
  const legacyKey: CandidateKey = {
    sessionId,
    workspaceId,
    objectiveRevision: piCandidateObjectiveRevision()
  }
  const legacyKnown =
    records.candidateObjectives.currentObjective(key) === null ||
    records.listCandidates(legacyKey).length > 0 ||
    records.restoresOf(legacyKey).length > 0
  const objectives = [
    ...(legacyKnown ? [legacyCandidateObjectiveView()] : []),
    ...rows.map((row) => objectiveViewOf(row))
  ]
  const latest = records.candidateObjectives.currentObjective(key)
  return {
    current: latest ? objectiveViewOf(latest) : legacyCandidateObjectiveView(),
    objectives
  }
}

/**
 * Sets or advances the chat's objective, only on the owner's explicit choice: the caller names
 * the revision it believes is current (`null` for the legacy initial one). The compare and the
 * insert run in one transaction in the records store, and the service serializes the call
 * under the workspace restore fence, so no restore can write under the old authority while the
 * objective moves. The previous objective's candidates, verification and restores stay under
 * their own revision; nothing is inherited into the new one.
 */
export function setCandidateObjective(
  records: PiCandidateCheckpointRecords,
  sessionId: string,
  workspaceId: string,
  args: {
    expectedCurrent: string | null
    label?: string | null
    allowedPaths?: readonly string[] | null
  }
): PiCandidateObjectiveSetResult {
  if (!records.canWrite()) {
    return refused('unavailable')
  }
  const allowedPaths =
    args.allowedPaths === undefined || args.allowedPaths === null
      ? []
      : normalizeObjectiveAllowedPaths(args.allowedPaths)
  if (allowedPaths === null) {
    return refused('unavailable')
  }
  const expected = args.expectedCurrent ?? piCandidateObjectiveRevision()
  const label = args.label?.trim() ? args.label.trim().slice(0, 120) : null
  const stored = records.candidateObjectives.addObjectiveIfCurrent(
    { sessionId, workspaceId },
    expected,
    label,
    allowedPaths
  )
  if (!stored) {
    return refused('stale-objective')
  }
  return { ok: true, objective: objectiveViewOf(stored) }
}

/**
 * Keeps this objective's baseline, best verified and newest few pinned; lets the rest go.
 * Trees pinned for other objectives of the same chat are never let go here.
 */
export async function retainCandidateTrees(args: {
  records: PiCandidateCheckpointRecords
  key: CandidateKey
  gitCommonDir: string | null
  logger: { warn(message: string, fields: Record<string, unknown>): void }
}): Promise<void> {
  const { records, key, gitCommonDir, logger } = args
  const rows = records.listCandidates(key)
  const roles = candidateRolesOf(rows)
  const keep = new Set<number>([
    ...roles.keys(),
    ...rows.slice(-RECENT_CANDIDATES_KEPT).map((r) => r.seq)
  ])
  const released = records.prune(key, keep)
  if (gitCommonDir && released.length > 0) {
    const keptRefs = new Set(records.heldTrees(key.sessionId).map(({ ref }) => ref))
    await releaseCandidateTrees(gitCommonDir, key.sessionId, keptRefs).catch((error: unknown) => {
      logger.warn('letting go of candidate trees failed', {
        scope: 'pi-candidates',
        error
      })
    })
  }
}

/** Lets go of every tree of a purged chat. A repository that is gone took its own with it. Throws
 *  when one could not be let go of, so the purge is tried again. */
export async function releasePurgedCandidateTrees(
  records: PiCandidateCheckpointRecords,
  sessionId: string
): Promise<void> {
  const repositories = new Set(records.heldTrees(sessionId).map(({ gitCommonDir }) => gitCommonDir))
  for (const gitCommonDir of repositories) {
    const isGone = await realpath(gitCommonDir).then(
      () => false,
      (error: unknown) => {
        if (isDefinitiveAbsence(error)) {
          return true
        }
        throw error
      }
    )
    if (!isGone) {
      await releaseCandidateTrees(gitCommonDir, sessionId, new Set())
    }
  }
}

/** The git tree the workspace holds right now, or null where there is none to snapshot. */
export async function currentCandidateInput(
  workspace: { id: string; folder: string } | null
): Promise<string | null> {
  if (!workspace) {
    return null
  }
  const folder = await realpath(workspace.folder).catch(() => null)
  return folder ? snapshotWorkspaceTree(folder) : null
}
