// What this client asks the host that owns the files about one chat's candidate checkpoints:
// pin the workspace as it stands, look at what taking a candidate back would do, take it back
// only as the preview showed, and copy a candidate out to a disposable folder. Call only against
// a host advertising the matching candidate-checkpoint capability.

import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import {
  PiCandidateExportCleanupResultSchema,
  PiCandidateExportResultSchema,
  PiCandidateExportsSchema,
  PiCandidateListSchema,
  PiCandidatePreviewSchema,
  PiCandidateRecordResultSchema,
  PiCandidateRestoreResultSchema,
  piCandidateObjectiveRevision,
  type PiCandidateExportCleanupResult,
  type PiCandidateExportResult,
  type PiCandidateExports,
  type PiCandidateList,
  type PiCandidatePreview,
  type PiCandidateRecordResult,
  type PiCandidateRestoreResult
} from '../../../shared/pi-candidate-checkpoint'
import {
  AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_CLEANUP_METHOD,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_METHOD,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORTS_METHOD,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_PREVIEW_METHOD,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_PROMOTE_METHOD,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_RECORD_METHOD,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_RESTORE_METHOD,
  AGENT_SESSION_CANDIDATE_CHECKPOINTS_METHOD
} from '../../../shared/rpc-contract/structured-agent-session-candidate-checkpoint-params'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../../shared/structured-agent-session-mutation'
import { readTurnReply, type UnansweredTurnReply } from '../../../shared/turn-undo-caller'
import { createBrowserUuid } from '@/lib/browser-uuid'
import {
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  type RuntimeCapability
} from '../../../shared/protocol-version'
import { AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY } from '../../../shared/agent-session-runtime-capabilities'
import { callStructuredAgentSession } from './structured-agent-session-client'
import { readRuntimeFence } from './structured-agent-session-v1-chat-client'

/** The objective revision every candidate call for a chat names. */
export const candidateObjectiveRevision = piCandidateObjectiveRevision

/**
 * Checkpoint calls declare their capabilities per request, never in the identity list: the
 * paired-desktop identity surface is already at the legacy parser maximum, and this pair
 * (structured family + checkpoint) is all the host guard for these methods needs.
 */
const CHECKPOINT_REQUEST_CAPABILITIES: readonly RuntimeCapability[] = [
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY
]

function callCandidate(
  target: RuntimeClientTarget,
  method: string,
  params: unknown
): Promise<unknown> {
  return callStructuredAgentSession<unknown>(target, method, params, {
    additionalClientCapabilities: CHECKPOINT_REQUEST_CAPABILITIES
  })
}

const UNAVAILABLE_RECORD: PiCandidateRecordResult = { ok: false, reason: 'unavailable' }
const UNAVAILABLE_EXPORT: PiCandidateExportResult = { ok: false, reason: 'unavailable' }
const UNAVAILABLE_CLEANUP: PiCandidateExportCleanupResult = { ok: false, reason: 'unavailable' }

/** A restore's answer. `failed`: nothing was asked, or the request never left. `unconfirmed`:
 *  it left and nothing says how it ended, so the host's durable answer decides on a retry. */
export type StructuredAgentSessionCandidateRestoreReply =
  | PiCandidateRestoreResult
  | UnansweredTurnReply

/** Every candidate and restore of this chat, or null when the host could not answer. */
export async function listCandidateCheckpoints(
  target: RuntimeClientTarget,
  sessionId: string
): Promise<PiCandidateList | null> {
  try {
    const reply = await callCandidate(target, AGENT_SESSION_CANDIDATE_CHECKPOINTS_METHOD, {
      sessionId,
      objectiveRevision: candidateObjectiveRevision()
    })
    const parsed = PiCandidateListSchema.safeParse(reply)
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** Pins the workspace as it stands now for this chat. Recording is explicit: nothing pins a
 *  candidate until the person asks. A thrown error reads as `unavailable`. */
export async function recordCandidateCheckpoint(
  target: RuntimeClientTarget,
  sessionId: string
): Promise<PiCandidateRecordResult> {
  try {
    const reply = await callCandidate(target, AGENT_SESSION_CANDIDATE_CHECKPOINT_RECORD_METHOD, {
      sessionId,
      objectiveRevision: candidateObjectiveRevision()
    })
    const parsed = PiCandidateRecordResultSchema.safeParse(reply)
    return parsed.success ? parsed.data : UNAVAILABLE_RECORD
  } catch {
    return UNAVAILABLE_RECORD
  }
}

/** Asks the host to mark one candidate best verified, on proof the host resolved itself. */
export async function promoteCandidateCheckpoint(
  target: RuntimeClientTarget,
  sessionId: string,
  candidate: number
): Promise<PiCandidateRecordResult> {
  return promoteCandidate(target, sessionId, candidate)
}

async function promoteCandidate(
  target: RuntimeClientTarget,
  sessionId: string,
  candidate: number
): Promise<PiCandidateRecordResult> {
  try {
    const reply = await callCandidate(target, AGENT_SESSION_CANDIDATE_CHECKPOINT_PROMOTE_METHOD, {
      sessionId,
      objectiveRevision: candidateObjectiveRevision(),
      candidate
    })
    const parsed = PiCandidateRecordResultSchema.safeParse(reply)
    return parsed.success ? parsed.data : UNAVAILABLE_RECORD
  } catch {
    return UNAVAILABLE_RECORD
  }
}

/** What taking one candidate back would do now, as the host shows it. */
export async function previewCandidateCheckpoint(
  target: RuntimeClientTarget,
  sessionId: string,
  candidate: number
): Promise<PiCandidatePreview> {
  try {
    const reply = await callCandidate(target, AGENT_SESSION_CANDIDATE_CHECKPOINT_PREVIEW_METHOD, {
      sessionId,
      objectiveRevision: candidateObjectiveRevision(),
      candidate
    })
    const parsed = PiCandidatePreviewSchema.safeParse(reply)
    return parsed.success ? parsed.data : { ok: false, reason: 'unavailable' }
  } catch {
    return { ok: false, reason: 'unavailable' }
  }
}

export type CandidateRestoreSelection = {
  candidate: number
  previewId: string
  paths?: readonly string[]
  includeNotOwned?: boolean
}

/** Takes the workspace back to what one preview showed, for the files the person picked. The
 *  preview stops matching when anything it showed changes, and the host refuses then. */
export async function restoreCandidateCheckpoint(
  target: RuntimeClientTarget,
  sessionId: string,
  selection: CandidateRestoreSelection
): Promise<StructuredAgentSessionCandidateRestoreReply> {
  let submitted = false
  try {
    const fence = await readRuntimeFence(target, sessionId)
    if (fence === null) {
      return { ok: false, reason: 'failed' }
    }
    const fields = {
      objectiveRevision: candidateObjectiveRevision(),
      candidate: selection.candidate,
      previewId: selection.previewId,
      ...(selection.paths ? { paths: [...selection.paths] } : {}),
      ...(selection.includeNotOwned ? { includeNotOwned: true } : {})
    }
    const envelope = {
      sessionId,
      clientOperationId: createStructuredAgentSessionOperationId(createBrowserUuid),
      expectedRuntimeFence: fence,
      payloadFingerprint: structuredAgentSessionPayloadFingerprint({
        method: AGENT_SESSION_CANDIDATE_CHECKPOINT_RESTORE_METHOD,
        sessionId,
        fields
      })
    }
    submitted = true
    return readTurnReply(
      await callCandidate(target, AGENT_SESSION_CANDIDATE_CHECKPOINT_RESTORE_METHOD, {
        envelope,
        ...fields
      }),
      PiCandidateRestoreResultSchema
    )
  } catch {
    return { ok: false, reason: submitted ? 'unconfirmed' : 'failed' }
  }
}

/** Copies one candidate into a disposable folder on the host, outside the workspace. */
export async function exportCandidateCheckpoint(
  target: RuntimeClientTarget,
  sessionId: string,
  candidate: number
): Promise<PiCandidateExportResult> {
  try {
    const reply = await callCandidate(target, AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_METHOD, {
      sessionId,
      objectiveRevision: candidateObjectiveRevision(),
      candidate
    })
    const parsed = PiCandidateExportResultSchema.safeParse(reply)
    return parsed.success ? parsed.data : UNAVAILABLE_EXPORT
  } catch {
    return UNAVAILABLE_EXPORT
  }
}

/** Every disposable copy made of this chat's candidates, cleaned-up ones included. */
export async function listCandidateExports(
  target: RuntimeClientTarget,
  sessionId: string
): Promise<PiCandidateExports | null> {
  try {
    const reply = await callCandidate(target, AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORTS_METHOD, {
      sessionId,
      objectiveRevision: candidateObjectiveRevision()
    })
    const parsed = PiCandidateExportsSchema.safeParse(reply)
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** Deletes one disposable copy on the host. Cleaning up twice is one cleanup. */
export async function cleanupCandidateExport(
  target: RuntimeClientTarget,
  sessionId: string,
  exportId: string
): Promise<PiCandidateExportCleanupResult> {
  try {
    const reply = await callCandidate(
      target,
      AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_CLEANUP_METHOD,
      { sessionId, exportId }
    )
    const parsed = PiCandidateExportCleanupResultSchema.safeParse(reply)
    return parsed.success ? parsed.data : UNAVAILABLE_CLEANUP
  } catch {
    return UNAVAILABLE_CLEANUP
  }
}
