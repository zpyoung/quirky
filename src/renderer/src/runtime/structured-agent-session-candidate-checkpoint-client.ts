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
  PiCandidateObjectiveSetResultSchema,
  PiCandidateObjectiveStateSchema,
  PiCandidatePreviewSchema,
  PiCandidateRecordResultSchema,
  PiCandidateRestoreResultSchema,
  piCandidateObjectiveRevision,
  type PiCandidateExportCleanupResult,
  type PiCandidateExportResult,
  type PiCandidateExports,
  type PiCandidateList,
  type PiCandidateObjectiveSetResult,
  type PiCandidateObjectiveState,
  type PiCandidateObjectiveSupport,
  type PiCandidatePreview,
  type PiCandidateRecordResult,
  type PiCandidateRestoreResult
} from '../../../shared/pi-candidate-checkpoint'
import {
  AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_CLEANUP_METHOD,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_METHOD,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORTS_METHOD,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_METHOD,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_SET_METHOD,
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
import { callStructuredAgentSession } from './structured-agent-session-client'
import { readRuntimeFence } from './structured-agent-session-v1-chat-client'

/** The objective revision every candidate call for a chat names. */
export const candidateObjectiveRevision = piCandidateObjectiveRevision

const UNAVAILABLE_OBJECTIVE_SET: PiCandidateObjectiveSetResult = {
  ok: false,
  reason: 'unavailable'
}

/** The host's objective state for this chat, or null when the host could not answer (an older
 *  host without the objective methods included). */
export async function getCandidateObjectiveState(
  target: RuntimeClientTarget,
  sessionId: string
): Promise<PiCandidateObjectiveState | null> {
  try {
    const reply = await callStructuredAgentSession<unknown>(
      target,
      AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_METHOD,
      { sessionId }
    )
    const parsed = PiCandidateObjectiveStateSchema.safeParse(reply)
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** Starts the owner's next objective on the host, naming the revision believed current. */
export async function setCandidateObjective(
  target: RuntimeClientTarget,
  sessionId: string,
  expectedCurrent: string | null,
  allowedPaths?: readonly string[]
): Promise<PiCandidateObjectiveSetResult> {
  try {
    const reply = await callStructuredAgentSession<unknown>(
      target,
      AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_SET_METHOD,
      {
        sessionId,
        expectedCurrent,
        ...(allowedPaths !== undefined ? { allowedPaths: [...allowedPaths] } : {})
      }
    )
    const parsed = PiCandidateObjectiveSetResultSchema.safeParse(reply)
    return parsed.success ? parsed.data : UNAVAILABLE_OBJECTIVE_SET
  } catch {
    return UNAVAILABLE_OBJECTIVE_SET
  }
}

/** The revision a call names: the caller's explicit one, else the host's current objective,
 *  else the legacy initial revision an older host still uses. */
async function resolveCandidateObjectiveRevision(
  target: RuntimeClientTarget,
  sessionId: string,
  explicit?: string,
  support?: PiCandidateObjectiveSupport
): Promise<string | null> {
  if (explicit) {
    return explicit
  }
  if (support === 'unsupported') {
    // Confirmed older host from the negotiated capability list: the legacy revision is its
    // objective, exactly as hosts before explicit objectives behaved.
    return piCandidateObjectiveRevision()
  }
  if (support !== 'supported') {
    return null
  }
  const state = await getCandidateObjectiveState(target, sessionId)
  return state?.current.revision ?? null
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
  sessionId: string,
  objectiveRevision?: string,
  objectiveSupport?: PiCandidateObjectiveSupport
): Promise<PiCandidateList | null> {
  try {
    const revision = await resolveCandidateObjectiveRevision(
      target,
      sessionId,
      objectiveRevision,
      objectiveSupport
    )
    if (revision === null) {
      return null
    }
    const reply = await callStructuredAgentSession<unknown>(
      target,
      AGENT_SESSION_CANDIDATE_CHECKPOINTS_METHOD,
      { sessionId, objectiveRevision: revision }
    )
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
  sessionId: string,
  objectiveRevision?: string,
  objectiveSupport?: PiCandidateObjectiveSupport
): Promise<PiCandidateRecordResult> {
  try {
    const revision = await resolveCandidateObjectiveRevision(
      target,
      sessionId,
      objectiveRevision,
      objectiveSupport
    )
    if (revision === null) {
      return UNAVAILABLE_RECORD
    }
    const reply = await callStructuredAgentSession<unknown>(
      target,
      AGENT_SESSION_CANDIDATE_CHECKPOINT_RECORD_METHOD,
      { sessionId, objectiveRevision: revision }
    )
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
  candidate: number,
  objectiveRevision?: string,
  objectiveSupport?: PiCandidateObjectiveSupport
): Promise<PiCandidateRecordResult> {
  return promoteCandidate(target, sessionId, candidate, objectiveRevision, objectiveSupport)
}

async function promoteCandidate(
  target: RuntimeClientTarget,
  sessionId: string,
  candidate: number,
  objectiveRevision?: string,
  objectiveSupport?: PiCandidateObjectiveSupport
): Promise<PiCandidateRecordResult> {
  try {
    const revision = await resolveCandidateObjectiveRevision(
      target,
      sessionId,
      objectiveRevision,
      objectiveSupport
    )
    if (revision === null) {
      return UNAVAILABLE_RECORD
    }
    const reply = await callStructuredAgentSession<unknown>(
      target,
      AGENT_SESSION_CANDIDATE_CHECKPOINT_PROMOTE_METHOD,
      { sessionId, objectiveRevision: revision, candidate }
    )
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
  candidate: number,
  objectiveRevision?: string,
  objectiveSupport?: PiCandidateObjectiveSupport
): Promise<PiCandidatePreview> {
  try {
    const revision = await resolveCandidateObjectiveRevision(
      target,
      sessionId,
      objectiveRevision,
      objectiveSupport
    )
    if (revision === null) {
      return { ok: false, reason: 'unavailable' }
    }
    const reply = await callStructuredAgentSession<unknown>(
      target,
      AGENT_SESSION_CANDIDATE_CHECKPOINT_PREVIEW_METHOD,
      { sessionId, objectiveRevision: revision, candidate }
    )
    const parsed = PiCandidatePreviewSchema.safeParse(reply)
    return parsed.success ? parsed.data : { ok: false, reason: 'unavailable' }
  } catch {
    return { ok: false, reason: 'unavailable' }
  }
}

export type CandidateRestoreSelection = {
  candidate: number
  previewId: string
  objectiveRevision?: string
  objectiveSupport?: PiCandidateObjectiveSupport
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
    const resolvedRevision = await resolveCandidateObjectiveRevision(
      target,
      sessionId,
      selection.objectiveRevision,
      selection.objectiveSupport
    )
    if (resolvedRevision === null) {
      return { ok: false, reason: 'failed' }
    }
    const fields = {
      objectiveRevision: resolvedRevision,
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
      await callStructuredAgentSession<unknown>(
        target,
        AGENT_SESSION_CANDIDATE_CHECKPOINT_RESTORE_METHOD,
        { envelope, ...fields }
      ),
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
  candidate: number,
  objectiveRevision?: string,
  objectiveSupport?: PiCandidateObjectiveSupport
): Promise<PiCandidateExportResult> {
  try {
    const revision = await resolveCandidateObjectiveRevision(
      target,
      sessionId,
      objectiveRevision,
      objectiveSupport
    )
    if (revision === null) {
      return UNAVAILABLE_EXPORT
    }
    const reply = await callStructuredAgentSession<unknown>(
      target,
      AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_METHOD,
      { sessionId, objectiveRevision: revision, candidate }
    )
    const parsed = PiCandidateExportResultSchema.safeParse(reply)
    return parsed.success ? parsed.data : UNAVAILABLE_EXPORT
  } catch {
    return UNAVAILABLE_EXPORT
  }
}

/** Every disposable copy made of this chat's candidates, cleaned-up ones included. */
export async function listCandidateExports(
  target: RuntimeClientTarget,
  sessionId: string,
  objectiveRevision?: string,
  objectiveSupport?: PiCandidateObjectiveSupport
): Promise<PiCandidateExports | null> {
  try {
    const revision = await resolveCandidateObjectiveRevision(
      target,
      sessionId,
      objectiveRevision,
      objectiveSupport
    )
    if (revision === null) {
      return null
    }
    const reply = await callStructuredAgentSession<unknown>(
      target,
      AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORTS_METHOD,
      { sessionId, objectiveRevision: revision }
    )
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
    const reply = await callStructuredAgentSession<unknown>(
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
