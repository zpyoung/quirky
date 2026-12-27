// What this phone asks the host that owns the files about one chat's candidate checkpoints.
// Same guarded surface as the desktop: call only when the host advertised the matching
// capability, which the controller source already proves.

import type { AgentSessionHistoryResult } from '../../../../src/shared/agent-session-wire'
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
  type PiCandidatePreview,
  type PiCandidateRecordResult,
  type PiCandidateRestoreResult
} from '../../../../src/shared/pi-candidate-checkpoint'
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
} from '../../../../src/shared/rpc-contract/structured-agent-session-candidate-checkpoint-params'
import { structuredAgentSessionPayloadFingerprint } from '../../../../src/shared/structured-agent-session-mutation'
import { callAgentSession } from '../mobile-structured-agent-session-rpc'
import { structuredSessionOperationId } from '../structured-session-operation-id'
import type { MobileCandidateSource } from './mobile-candidate-source'

const UNAVAILABLE_RECORD: PiCandidateRecordResult = { ok: false, reason: 'unavailable' }
const UNAVAILABLE_EXPORT: PiCandidateExportResult = { ok: false, reason: 'unavailable' }
const UNAVAILABLE_CLEANUP: PiCandidateExportCleanupResult = { ok: false, reason: 'unavailable' }

/** Every candidate and restore of this chat, or null when the host could not answer. */
const UNAVAILABLE_OBJECTIVE_SET: PiCandidateObjectiveSetResult = {
  ok: false,
  reason: 'unavailable'
}

/** The host's objective state for this chat, or null when the host could not answer. */
export async function getMobileCandidateObjectiveState(
  source: MobileCandidateSource
): Promise<PiCandidateObjectiveState | null> {
  try {
    const reply = await callAgentSession<unknown>(
      source.client,
      AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_METHOD,
      { sessionId: source.sessionId }
    )
    const parsed = PiCandidateObjectiveStateSchema.safeParse(reply)
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** Starts the owner's next objective on the host, naming the revision believed current. */
export async function setMobileCandidateObjective(
  source: MobileCandidateSource,
  expectedCurrent: string | null
): Promise<PiCandidateObjectiveSetResult> {
  try {
    const reply = await callAgentSession<unknown>(
      source.client,
      AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_SET_METHOD,
      { sessionId: source.sessionId, expectedCurrent }
    )
    const parsed = PiCandidateObjectiveSetResultSchema.safeParse(reply)
    return parsed.success ? parsed.data : UNAVAILABLE_OBJECTIVE_SET
  } catch {
    return UNAVAILABLE_OBJECTIVE_SET
  }
}

/** The revision a call names: the caller's explicit one, else the host's current objective,
 *  else the legacy initial revision an older host still uses. */
async function resolveMobileObjectiveRevision(
  source: MobileCandidateSource,
  explicit?: string
): Promise<string | null> {
  if (explicit) {
    return explicit
  }
  if (!source.candidateObjective) {
    // Confirmed older host from the negotiated capability list: the legacy revision is its
    // objective, exactly as hosts before explicit objectives behaved.
    return piCandidateObjectiveRevision()
  }
  const state = await getMobileCandidateObjectiveState(source)
  return state?.current.revision ?? null
}

export async function listMobileCandidates(
  source: MobileCandidateSource,
  objectiveRevision?: string
): Promise<PiCandidateList | null> {
  try {
    const revision = await resolveMobileObjectiveRevision(source, objectiveRevision)
    if (revision === null) {
      return null
    }
    const reply = await callAgentSession<unknown>(
      source.client,
      AGENT_SESSION_CANDIDATE_CHECKPOINTS_METHOD,
      { sessionId: source.sessionId, objectiveRevision: revision }
    )
    const parsed = PiCandidateListSchema.safeParse(reply)
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** Pins the workspace as it stands now. Recording is explicit, never automatic. */
export async function recordMobileCandidate(
  source: MobileCandidateSource,
  objectiveRevision?: string
): Promise<PiCandidateRecordResult> {
  try {
    const revision = await resolveMobileObjectiveRevision(source, objectiveRevision)
    if (revision === null) {
      return UNAVAILABLE_RECORD
    }
    const reply = await callAgentSession<unknown>(
      source.client,
      AGENT_SESSION_CANDIDATE_CHECKPOINT_RECORD_METHOD,
      { sessionId: source.sessionId, objectiveRevision: revision }
    )
    const parsed = PiCandidateRecordResultSchema.safeParse(reply)
    return parsed.success ? parsed.data : UNAVAILABLE_RECORD
  } catch {
    return UNAVAILABLE_RECORD
  }
}

/** Asks the host to mark one candidate best verified, on proof the host resolved itself. */
export async function promoteMobileCandidate(
  source: MobileCandidateSource,
  candidate: number,
  objectiveRevision?: string
): Promise<PiCandidateRecordResult> {
  try {
    const revision = await resolveMobileObjectiveRevision(source, objectiveRevision)
    if (revision === null) {
      return UNAVAILABLE_RECORD
    }
    const reply = await callAgentSession<unknown>(
      source.client,
      AGENT_SESSION_CANDIDATE_CHECKPOINT_PROMOTE_METHOD,
      {
        sessionId: source.sessionId,
        objectiveRevision: revision,
        candidate
      }
    )
    const parsed = PiCandidateRecordResultSchema.safeParse(reply)
    return parsed.success ? parsed.data : UNAVAILABLE_RECORD
  } catch {
    return UNAVAILABLE_RECORD
  }
}

/** What taking one candidate back would do now, as the host shows it. */
export async function previewMobileCandidate(
  source: MobileCandidateSource,
  candidate: number,
  objectiveRevision?: string
): Promise<PiCandidatePreview> {
  try {
    const revision = await resolveMobileObjectiveRevision(source, objectiveRevision)
    if (revision === null) {
      return { ok: false, reason: 'unavailable' }
    }
    const reply = await callAgentSession<unknown>(
      source.client,
      AGENT_SESSION_CANDIDATE_CHECKPOINT_PREVIEW_METHOD,
      {
        sessionId: source.sessionId,
        objectiveRevision: revision,
        candidate
      }
    )
    const parsed = PiCandidatePreviewSchema.safeParse(reply)
    return parsed.success ? parsed.data : { ok: false, reason: 'unavailable' }
  } catch {
    return { ok: false, reason: 'unavailable' }
  }
}

export type MobileCandidateRestoreSelection = {
  candidate: number
  previewId: string
  objectiveRevision?: string
  paths?: readonly string[]
  includeNotOwned?: boolean
}

/** The fence a restore envelope names, read fresh from the chat's own history. */
async function readFence(source: MobileCandidateSource): Promise<number | null> {
  try {
    const history = await callAgentSession<AgentSessionHistoryResult>(
      source.client,
      'agentSession.history',
      { sessionId: source.sessionId, direction: 'tail', limit: 1 }
    )
    const fence = history.page.fence ?? (!history.ok ? history.fence : undefined)
    return typeof fence === 'number' ? fence : null
  } catch {
    return null
  }
}

/** Takes the workspace back to what one preview showed, for the picked files only. */
export async function restoreMobileCandidate(
  source: MobileCandidateSource,
  selection: MobileCandidateRestoreSelection
): Promise<PiCandidateRestoreResult> {
  let submitted = false
  try {
    const fence = await readFence(source)
    if (fence === null) {
      return { ok: false, reason: 'unavailable' }
    }
    const resolvedRevision =
      selection.objectiveRevision ?? (await resolveMobileObjectiveRevision(source))
    if (resolvedRevision === null) {
      return { ok: false, reason: 'unavailable' }
    }
    const fields = {
      objectiveRevision: resolvedRevision,
      candidate: selection.candidate,
      previewId: selection.previewId,
      ...(selection.paths ? { paths: [...selection.paths] } : {}),
      ...(selection.includeNotOwned ? { includeNotOwned: true } : {})
    }
    submitted = true
    const reply = await callAgentSession<unknown>(
      source.client,
      AGENT_SESSION_CANDIDATE_CHECKPOINT_RESTORE_METHOD,
      {
        envelope: {
          sessionId: source.sessionId,
          clientOperationId: structuredSessionOperationId(),
          expectedRuntimeFence: fence,
          payloadFingerprint: structuredAgentSessionPayloadFingerprint({
            method: AGENT_SESSION_CANDIDATE_CHECKPOINT_RESTORE_METHOD,
            sessionId: source.sessionId,
            fields
          })
        },
        ...fields
      }
    )
    const parsed = PiCandidateRestoreResultSchema.safeParse(reply)
    if (parsed.success) {
      return parsed.data
    }
    return submitted ? { ok: false, reason: 'interrupted' } : { ok: false, reason: 'unavailable' }
  } catch {
    return submitted ? { ok: false, reason: 'interrupted' } : { ok: false, reason: 'unavailable' }
  }
}

/** Copies one candidate into a disposable folder on the host, outside the workspace. */
export async function exportMobileCandidate(
  source: MobileCandidateSource,
  candidate: number,
  objectiveRevision?: string
): Promise<PiCandidateExportResult> {
  try {
    const revision = await resolveMobileObjectiveRevision(source, objectiveRevision)
    if (revision === null) {
      return UNAVAILABLE_EXPORT
    }
    const reply = await callAgentSession<unknown>(
      source.client,
      AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_METHOD,
      {
        sessionId: source.sessionId,
        objectiveRevision: revision,
        candidate
      }
    )
    const parsed = PiCandidateExportResultSchema.safeParse(reply)
    return parsed.success ? parsed.data : UNAVAILABLE_EXPORT
  } catch {
    return UNAVAILABLE_EXPORT
  }
}

/** Every disposable copy made of this chat's candidates, cleaned-up ones included. */
export async function listMobileCandidateExports(
  source: MobileCandidateSource,
  objectiveRevision?: string
): Promise<PiCandidateExports | null> {
  try {
    const revision = await resolveMobileObjectiveRevision(source, objectiveRevision)
    if (revision === null) {
      return null
    }
    const reply = await callAgentSession<unknown>(
      source.client,
      AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORTS_METHOD,
      { sessionId: source.sessionId, objectiveRevision: revision }
    )
    const parsed = PiCandidateExportsSchema.safeParse(reply)
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** Deletes one disposable copy on the host. Cleaning up twice is one cleanup. */
export async function cleanupMobileCandidateExport(
  source: MobileCandidateSource,
  exportId: string
): Promise<PiCandidateExportCleanupResult> {
  try {
    const reply = await callAgentSession<unknown>(
      source.client,
      AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_CLEANUP_METHOD,
      {
        sessionId: source.sessionId,
        exportId
      }
    )
    const parsed = PiCandidateExportCleanupResultSchema.safeParse(reply)
    return parsed.success ? parsed.data : UNAVAILABLE_CLEANUP
  } catch {
    return UNAVAILABLE_CLEANUP
  }
}
