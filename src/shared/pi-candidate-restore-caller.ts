// Asks the host that owns the files to restore one candidate, the same way from every client.

import {
  PiCandidateRestoreResultSchema,
  type PiCandidateRestoreResult
} from './pi-candidate-checkpoint'
import { AGENT_SESSION_CANDIDATE_CHECKPOINT_RESTORE_METHOD } from './rpc-contract/structured-agent-session-candidate-checkpoint-params'
import { structuredAgentSessionPayloadFingerprint } from './structured-agent-session-mutation'
import { readTurnReply, type TurnUndoTransport, type UnansweredTurnReply } from './turn-undo-caller'

export type PiCandidateRestoreReply = PiCandidateRestoreResult | UnansweredTurnReply

export type PiCandidateRestoreRequest = {
  candidate: number
  previewId: string
  paths?: readonly string[]
  includeNotOwned?: boolean
}

/** Takes the workspace back to what one preview showed, for the files the person picked. The preview
 *  stops matching when anything it showed changes, and the host refuses then. Never rejects. */
export async function restorePiCandidate(
  { call, readFence, newOperationId }: TurnUndoTransport,
  sessionId: string,
  { candidate, previewId, paths, includeNotOwned }: PiCandidateRestoreRequest,
  /** Null when nobody can say which objective the chat is under, so nothing is sent. */
  readObjective: () => Promise<string | null>
): Promise<PiCandidateRestoreReply> {
  let submitted = false
  try {
    const fence = await readFence()
    const objectiveRevision = fence === null ? null : await readObjective()
    if (fence === null || objectiveRevision === null) {
      return { ok: false, reason: 'failed' }
    }
    const fields = {
      objectiveRevision,
      candidate,
      previewId,
      ...(paths ? { paths: [...paths] } : {}),
      ...(includeNotOwned ? { includeNotOwned: true } : {})
    }
    submitted = true
    const reply = await call(AGENT_SESSION_CANDIDATE_CHECKPOINT_RESTORE_METHOD, {
      envelope: {
        sessionId,
        clientOperationId: newOperationId(),
        expectedRuntimeFence: fence,
        payloadFingerprint: structuredAgentSessionPayloadFingerprint({
          method: AGENT_SESSION_CANDIDATE_CHECKPOINT_RESTORE_METHOD,
          sessionId,
          fields
        })
      },
      ...fields
    })
    return readTurnReply(reply, PiCandidateRestoreResultSchema)
  } catch {
    return { ok: false, reason: submitted ? 'unconfirmed' : 'failed' }
  }
}
