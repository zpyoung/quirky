// The host's objective authority for Pi candidate checkpoints: which objective revision is
// current for one chat and workspace, which earlier ones stay browsable, and how the owner
// explicitly sets or advances it. The legacy initial revision is current only until the owner
// sets an explicit objective; an ordinary follow-up message never moves it.

import {
  piCandidateObjectiveRevision,
  type PiCandidateObjectiveSetResult,
  type PiCandidateObjectiveState,
  type PiCandidateObjectiveView,
  type PiCandidateRefusal
} from '../../../../shared/pi-candidate-checkpoint'
import type { CandidateKey, PiCandidateCheckpointRecords } from './pi-candidate-checkpoint-records'
import type { StoredObjective } from './pi-candidate-objective-records'

const refused = (reason: PiCandidateRefusal): { ok: false; reason: PiCandidateRefusal } => ({
  ok: false,
  reason
})

function objectiveViewOf(row: StoredObjective): PiCandidateObjectiveView {
  return { revision: row.objectiveRevision, label: row.label, seq: row.seq, at: row.at }
}

/** The legacy initial objective as a view: seq 0, unlabeled, no set time. */
export function legacyCandidateObjectiveView(): PiCandidateObjectiveView {
  return { revision: piCandidateObjectiveRevision(), label: null, seq: 0, at: null }
}

/** The host's current objective revision for one chat and workspace: the latest explicit
 *  objective the owner set, or the legacy initial revision until then. */
export function currentCandidateObjectiveRevision(
  records: PiCandidateCheckpointRecords,
  sessionId: string,
  workspaceId: string
): string {
  const rows = records.candidateObjectives.listObjectives({ sessionId, workspaceId })
  return rows.at(-1)?.objectiveRevision ?? piCandidateObjectiveRevision()
}

/** The current objective and every revision worth browsing for one chat. The legacy objective
 *  stays listed while it is current or still holds candidates or restores, so earlier work
 *  remains browsable after the owner moves on. */
export function candidateObjectiveState(
  records: PiCandidateCheckpointRecords,
  sessionId: string,
  workspaceId: string
): PiCandidateObjectiveState {
  const rows = records.candidateObjectives.listObjectives({ sessionId, workspaceId })
  const legacyKey: CandidateKey = {
    sessionId,
    workspaceId,
    objectiveRevision: piCandidateObjectiveRevision()
  }
  const legacyKnown =
    rows.length === 0 ||
    records.listCandidates(legacyKey).length > 0 ||
    records.restoresOf(legacyKey).length > 0
  const objectives = [
    ...(legacyKnown ? [legacyCandidateObjectiveView()] : []),
    ...rows.map((row) => objectiveViewOf(row))
  ]
  const latest = rows.at(-1)
  return {
    current: latest ? objectiveViewOf(latest) : legacyCandidateObjectiveView(),
    objectives
  }
}

/**
 * Sets or advances the chat's objective, only on the owner's explicit choice: the caller names
 * the revision it believes is current (`null` for the legacy initial one) and the host refuses
 * when that no longer matches. The previous objective's candidates, verification and restores
 * stay under their own revision; nothing is inherited into the new one.
 */
export function setCandidateObjective(
  records: PiCandidateCheckpointRecords,
  sessionId: string,
  workspaceId: string,
  args: { expectedCurrent: string | null; label?: string | null }
): PiCandidateObjectiveSetResult {
  if (!records.canWrite()) {
    return refused('unavailable')
  }
  const current = currentCandidateObjectiveRevision(records, sessionId, workspaceId)
  const expected = args.expectedCurrent ?? piCandidateObjectiveRevision()
  if (expected !== current) {
    return refused('stale-objective')
  }
  const label = args.label?.trim() ? args.label.trim().slice(0, 120) : null
  const stored = records.candidateObjectives.addObjective({ sessionId, workspaceId }, label)
  return { ok: true, objective: objectiveViewOf(stored) }
}
