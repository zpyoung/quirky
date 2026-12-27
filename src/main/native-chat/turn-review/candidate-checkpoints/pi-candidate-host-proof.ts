// Host proof for promoting a Pi candidate, resolved by the host that owns the files and never
// supplied by a client: the chat's own checks must all pass on the files as they stand, with no
// failure and nothing merely claimed by the agent, and every still-required pass must carry the
// time its run was first observed by the host. Reading evidence is not running checks, so the
// proof's time is the oldest of those original run times, never the time of this read. A pass
// gathered before the candidate's objective began cannot promote under it, however identical
// the tree still is.

import {
  piCandidateObjectiveRevision,
  type PiCandidateVerification
} from '../../../../shared/pi-candidate-checkpoint'
import { digestOf } from '../../check-plan/check-policy'
import type { CheckEvidenceNow } from '../../check-plan/host-check-plan'
import { currentCandidateObjectiveRevision } from './pi-candidate-objective-authority'
import type { PiCandidateCheckpointRecords } from './pi-candidate-checkpoint-records'

export type CandidateProofSource = {
  evidenceNow(sessionId: string): Promise<CheckEvidenceNow>
}

/**
 * Resolves proof that `input` passed under `objectiveRevision`. The caller
 * (`PiCandidateCheckpoints.promote`) has already established that the workspace still holds
 * exactly `input`; the evidence must be judged on that tree, the objective must still be
 * current before and after the evidence read, and the oldest still-required pass must have
 * been observed no earlier than the objective began. Missing or ambiguous run times refuse.
 */
export async function hostCandidateProof(args: {
  checkPlan: CandidateProofSource
  records: PiCandidateCheckpointRecords
  workspace(sessionId: string): Promise<{ id: string; folder: string } | null>
  sessionId: string
  input: string
  objectiveRevision: string
}): Promise<PiCandidateVerification | null> {
  const { checkPlan, records, sessionId, input, objectiveRevision } = args
  const stillCurrent = async (): Promise<boolean> => {
    const found = await args.workspace(sessionId).catch(() => null)
    return (
      found !== null &&
      currentCandidateObjectiveRevision(records, sessionId, found.id) === objectiveRevision
    )
  }
  if (!(await stillCurrent())) {
    return null
  }
  const evidence = await checkPlan.evidenceNow(sessionId).catch(() => null)
  if (!evidence || evidence.input === null) {
    return null
  }
  // the evidence must be judged on exactly this tree: its input digest is the digest of the
  // git-worktree input naming `input`, the same identity the check plan binds results to
  const judged = digestOf({ kind: 'git-worktree', base: null, head: input, changes: 'clean' })
  if (evidence.input !== judged) {
    return null
  }
  if (
    evidence.items.length === 0 ||
    evidence.items.some((item) => item.status !== 'passed') ||
    Object.keys(evidence.failures).length > 0 ||
    evidence.claimed.length > 0
  ) {
    return null
  }
  const times = evidence.items.map((item) => evidence.passedAt[item.id])
  if (times.some((at) => typeof at !== 'number' || !Number.isFinite(at))) {
    return null
  }
  const oldest = Math.min(...times)
  const found = await args.workspace(sessionId).catch(() => null)
  if (!found) {
    return null
  }
  const boundary =
    objectiveRevision === piCandidateObjectiveRevision()
      ? 0
      : (records.candidateObjectives.currentObjective({ sessionId, workspaceId: found.id })?.at ??
        Number.MAX_SAFE_INTEGER)
  if (oldest < boundary) {
    return null
  }
  if (!(await stillCurrent())) {
    return null
  }
  return { ref: `check-plan:${evidence.input}`, status: 'passed', input, at: oldest }
}
