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
const UNAVAILABLE_OBJECTIVE_SET: PiCandidateObjectiveSetResult = {
  ok: false,
  reason: 'unavailable'
}

type CandidateReplySchema<T> = {
  safeParse(value: unknown): { success: true; data: T } | { success: false }
}

type CandidateCheckpointMethod =
  | typeof AGENT_SESSION_CANDIDATE_CHECKPOINTS_METHOD
  | typeof AGENT_SESSION_CANDIDATE_CHECKPOINT_RECORD_METHOD
  | typeof AGENT_SESSION_CANDIDATE_CHECKPOINT_PROMOTE_METHOD
  | typeof AGENT_SESSION_CANDIDATE_CHECKPOINT_PREVIEW_METHOD
  | typeof AGENT_SESSION_CANDIDATE_CHECKPOINT_RESTORE_METHOD
  | typeof AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_METHOD
  | typeof AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORTS_METHOD
  | typeof AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_CLEANUP_METHOD
  | typeof AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_METHOD
  | typeof AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_SET_METHOD

/** One guarded call, parsed whole; any failure reads as the caller's fallback answer. */
async function requestCandidate<T>(
  source: MobileCandidateSource,
  method: CandidateCheckpointMethod,
  params: Record<string, unknown>,
  schema: CandidateReplySchema<T>,
  fallback: T
): Promise<T> {
  try {
    const reply = await callAgentSession<unknown>(source.client, method, params)
    const parsed = schema.safeParse(reply)
    return parsed.success ? parsed.data : fallback
  } catch {
    return fallback
  }
}

/** The host's objective state for this chat, or null when the host could not answer. */
export async function getMobileCandidateObjectiveState(
  source: MobileCandidateSource
): Promise<PiCandidateObjectiveState | null> {
  return requestCandidate(
    source,
    AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_METHOD,
    { sessionId: source.sessionId },
    PiCandidateObjectiveStateSchema,
    null
  )
}

/** Starts the owner's next objective on the host, naming the revision believed current. */
export async function setMobileCandidateObjective(
  source: MobileCandidateSource,
  expectedCurrent: string | null
): Promise<PiCandidateObjectiveSetResult> {
  return requestCandidate(
    source,
    AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_SET_METHOD,
    { sessionId: source.sessionId, expectedCurrent },
    PiCandidateObjectiveSetResultSchema,
    UNAVAILABLE_OBJECTIVE_SET
  )
}

/** The revision a call names: the caller's explicit one, else the host's current objective on
 *  a capable host, else the legacy initial revision on a confirmed older host. Null is
 *  unavailable: never manufactured from a failed read. */
async function resolveMobileObjectiveRevision(
  source: MobileCandidateSource,
  explicit?: string
): Promise<string | null> {
  if (explicit) {
    return explicit
  }
  if (!source.candidateObjective) {
    return piCandidateObjectiveRevision()
  }
  const state = await getMobileCandidateObjectiveState(source)
  return state?.current.revision ?? null
}

/** Every candidate and restore of this chat, or null when the host could not answer. */
export async function listMobileCandidates(
  source: MobileCandidateSource,
  objectiveRevision?: string
): Promise<PiCandidateList | null> {
  const revision = await resolveMobileObjectiveRevision(source, objectiveRevision)
  return revision === null
    ? null
    : requestCandidate(
        source,
        AGENT_SESSION_CANDIDATE_CHECKPOINTS_METHOD,
        { sessionId: source.sessionId, objectiveRevision: revision },
        PiCandidateListSchema,
        null
      )
}

/** Pins the workspace as it stands now. Recording is explicit, never automatic. */
export async function recordMobileCandidate(
  source: MobileCandidateSource,
  objectiveRevision?: string
): Promise<PiCandidateRecordResult> {
  const revision = await resolveMobileObjectiveRevision(source, objectiveRevision)
  return revision === null
    ? UNAVAILABLE_RECORD
    : requestCandidate(
        source,
        AGENT_SESSION_CANDIDATE_CHECKPOINT_RECORD_METHOD,
        { sessionId: source.sessionId, objectiveRevision: revision },
        PiCandidateRecordResultSchema,
        UNAVAILABLE_RECORD
      )
}

/** Asks the host to mark one candidate best verified, on proof the host resolved itself. */
export async function promoteMobileCandidate(
  source: MobileCandidateSource,
  candidate: number,
  objectiveRevision?: string
): Promise<PiCandidateRecordResult> {
  const revision = await resolveMobileObjectiveRevision(source, objectiveRevision)
  return revision === null
    ? UNAVAILABLE_RECORD
    : requestCandidate(
        source,
        AGENT_SESSION_CANDIDATE_CHECKPOINT_PROMOTE_METHOD,
        { sessionId: source.sessionId, objectiveRevision: revision, candidate },
        PiCandidateRecordResultSchema,
        UNAVAILABLE_RECORD
      )
}

/** What taking one candidate back would do now, as the host shows it. */
export async function previewMobileCandidate(
  source: MobileCandidateSource,
  candidate: number,
  objectiveRevision?: string
): Promise<PiCandidatePreview> {
  const revision = await resolveMobileObjectiveRevision(source, objectiveRevision)
  return revision === null
    ? { ok: false, reason: 'unavailable' }
    : requestCandidate(
        source,
        AGENT_SESSION_CANDIDATE_CHECKPOINT_PREVIEW_METHOD,
        { sessionId: source.sessionId, objectiveRevision: revision, candidate },
        PiCandidatePreviewSchema,
        { ok: false, reason: 'unavailable' }
      )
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
  const revision = await resolveMobileObjectiveRevision(source, objectiveRevision)
  return revision === null
    ? UNAVAILABLE_EXPORT
    : requestCandidate(
        source,
        AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_METHOD,
        { sessionId: source.sessionId, objectiveRevision: revision, candidate },
        PiCandidateExportResultSchema,
        UNAVAILABLE_EXPORT
      )
}

/** Every disposable copy made of this chat's candidates, cleaned-up ones included. */
export async function listMobileCandidateExports(
  source: MobileCandidateSource,
  objectiveRevision?: string
): Promise<PiCandidateExports | null> {
  const revision = await resolveMobileObjectiveRevision(source, objectiveRevision)
  return revision === null
    ? null
    : requestCandidate(
        source,
        AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORTS_METHOD,
        { sessionId: source.sessionId, objectiveRevision: revision },
        PiCandidateExportsSchema,
        null
      )
}

/** Deletes one disposable copy on the host. Cleaning up twice is one cleanup. */
export async function cleanupMobileCandidateExport(
  source: MobileCandidateSource,
  exportId: string
): Promise<PiCandidateExportCleanupResult> {
  return requestCandidate(
    source,
    AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_CLEANUP_METHOD,
    { sessionId: source.sessionId, exportId },
    PiCandidateExportCleanupResultSchema,
    UNAVAILABLE_CLEANUP
  )
}
