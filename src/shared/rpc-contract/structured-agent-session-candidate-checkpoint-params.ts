// `agentSession.candidateCheckpoints`, `candidateCheckpointRecord`, `candidateCheckpointPromote`,
// `candidateCheckpointPreview` and `candidateCheckpointRestore`: keep and compare recoverable
// workspace checkpoints for a Pi-Bolt task, per objective revision. A client names the candidate
// and the preview it was shown; the host that owns the files does the rest.

import { z } from 'zod'
import {
  ObjectiveAllowedPathsSchema,
  PiCandidateExportCleanupResultSchema,
  PiCandidateExportResultSchema,
  PiCandidateExportsSchema,
  PiCandidateListSchema,
  PiCandidateObjectiveSetResultSchema,
  PiCandidateObjectiveStateSchema,
  PiCandidatePreviewSchema,
  PiCandidateRecordResultSchema,
  PiCandidateRestoreResultSchema
} from '../pi-candidate-checkpoint'
import { TURN_REVERT_MAX_PATH_LENGTH, TURN_REVERT_MAX_TARGETS } from '../turn-changes-review'
import {
  AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
} from '../agent-session-runtime-capabilities'
import type { RuntimeCapability } from '../protocol-version'
import { Identifier, MutationEnvelope } from './structured-agent-session-params'

export const AGENT_SESSION_CANDIDATE_CHECKPOINTS_METHOD =
  'agentSession.candidateCheckpoints' as const
export const AGENT_SESSION_CANDIDATE_CHECKPOINT_RECORD_METHOD =
  'agentSession.candidateCheckpointRecord' as const
export const AGENT_SESSION_CANDIDATE_CHECKPOINT_PROMOTE_METHOD =
  'agentSession.candidateCheckpointPromote' as const
export const AGENT_SESSION_CANDIDATE_CHECKPOINT_PREVIEW_METHOD =
  'agentSession.candidateCheckpointPreview' as const
export const AGENT_SESSION_CANDIDATE_CHECKPOINT_RESTORE_METHOD =
  'agentSession.candidateCheckpointRestore' as const
export const AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_METHOD =
  'agentSession.candidateCheckpointExport' as const
export const AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORTS_METHOD =
  'agentSession.candidateCheckpointExports' as const
export const AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_CLEANUP_METHOD =
  'agentSession.candidateCheckpointExportCleanup' as const
export const AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_METHOD =
  'agentSession.candidateCheckpointObjective' as const
export const AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_SET_METHOD =
  'agentSession.candidateCheckpointObjectiveSet' as const

/** The exact checkpoint RPC names whose transport may negotiate the checkpoint capability. */
export const CANDIDATE_CHECKPOINT_REQUEST_METHODS = [
  AGENT_SESSION_CANDIDATE_CHECKPOINTS_METHOD,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_RECORD_METHOD,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_PROMOTE_METHOD,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_PREVIEW_METHOD,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_RESTORE_METHOD,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_METHOD,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORTS_METHOD,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_CLEANUP_METHOD,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_METHOD,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_SET_METHOD
] as const

/**
 * The client capabilities a checkpoint request declares, derived in the trusted main
 * transport from the exact method name alone: the structured family the surface gate needs
 * plus the checkpoint capability its own guard needs. Every other method declares the
 * released identity list, so no renderer or IPC caller can assert these caps for other work.
 */
export function candidateCheckpointRequestCapabilities(
  method: string
): readonly RuntimeCapability[] | undefined {
  return (CANDIDATE_CHECKPOINT_REQUEST_METHODS as readonly string[]).includes(method)
    ? [
        STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
        AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY
      ]
    : undefined
}

const ObjectiveRevision = Identifier('Invalid objective revision')
const CandidateSeq = z.number().int().min(1)

export const AgentSessionCandidateCheckpointsParams = z
  .object({ sessionId: Identifier('Invalid session id'), objectiveRevision: ObjectiveRevision })
  .strict()
export type AgentSessionCandidateCheckpointsParams = z.infer<
  typeof AgentSessionCandidateCheckpointsParams
>

export const AgentSessionCandidateCheckpointRecordParams = z
  .object({
    sessionId: Identifier('Invalid session id'),
    objectiveRevision: ObjectiveRevision
  })
  .strict()
export type AgentSessionCandidateCheckpointRecordParams = z.infer<
  typeof AgentSessionCandidateCheckpointRecordParams
>

export const AgentSessionCandidateCheckpointPromoteParams = z
  .object({
    sessionId: Identifier('Invalid session id'),
    objectiveRevision: ObjectiveRevision,
    candidate: CandidateSeq
  })
  .strict()
export type AgentSessionCandidateCheckpointPromoteParams = z.infer<
  typeof AgentSessionCandidateCheckpointPromoteParams
>

export const AgentSessionCandidateCheckpointPreviewParams = z
  .object({
    sessionId: Identifier('Invalid session id'),
    objectiveRevision: ObjectiveRevision,
    candidate: CandidateSeq
  })
  .strict()
export type AgentSessionCandidateCheckpointPreviewParams = z.infer<
  typeof AgentSessionCandidateCheckpointPreviewParams
>

export const AgentSessionCandidateCheckpointRestoreParams = z
  .object({
    envelope: MutationEnvelope,
    objectiveRevision: ObjectiveRevision,
    candidate: CandidateSeq,
    previewId: Identifier('Invalid preview id'),
    /** Only these files; every ready file when left out. */
    paths: z
      .array(z.string().min(1).max(TURN_REVERT_MAX_PATH_LENGTH))
      .min(1)
      .max(TURN_REVERT_MAX_TARGETS)
      .optional(),
    /** Also files Quirky cannot prove Pi changed since the candidate. */
    includeNotOwned: z.boolean().optional()
  })
  .strict()
export type AgentSessionCandidateCheckpointRestoreParams = z.infer<
  typeof AgentSessionCandidateCheckpointRestoreParams
>

export const AgentSessionCandidateCheckpointExportParams = z
  .object({
    sessionId: Identifier('Invalid session id'),
    objectiveRevision: ObjectiveRevision,
    candidate: CandidateSeq
  })
  .strict()
export type AgentSessionCandidateCheckpointExportParams = z.infer<
  typeof AgentSessionCandidateCheckpointExportParams
>

export const AgentSessionCandidateCheckpointExportsParams = z
  .object({ sessionId: Identifier('Invalid session id'), objectiveRevision: ObjectiveRevision })
  .strict()
export type AgentSessionCandidateCheckpointExportsParams = z.infer<
  typeof AgentSessionCandidateCheckpointExportsParams
>

export const AgentSessionCandidateCheckpointExportCleanupParams = z
  .object({
    sessionId: Identifier('Invalid session id'),
    exportId: Identifier('Invalid export id')
  })
  .strict()
export type AgentSessionCandidateCheckpointExportCleanupParams = z.infer<
  typeof AgentSessionCandidateCheckpointExportCleanupParams
>

export const AgentSessionCandidateCheckpointObjectiveParams = z
  .object({ sessionId: Identifier('Invalid session id') })
  .strict()
export type AgentSessionCandidateCheckpointObjectiveParams = z.infer<
  typeof AgentSessionCandidateCheckpointObjectiveParams
>

export const AgentSessionCandidateCheckpointObjectiveSetParams = z
  .object({
    sessionId: Identifier('Invalid session id'),
    /** The objective revision the owner believes is current; null names the legacy initial one. */
    expectedCurrent: ObjectiveRevision.nullable(),
    label: z.string().trim().min(1).max(120).optional(),
    /** Explicit workspace-relative paths this objective may work in; absent keeps the whole workspace. */
    allowedPaths: ObjectiveAllowedPathsSchema.optional()
  })
  .strict()
export type AgentSessionCandidateCheckpointObjectiveSetParams = z.infer<
  typeof AgentSessionCandidateCheckpointObjectiveSetParams
>

export {
  PiCandidateExportCleanupResultSchema,
  PiCandidateExportResultSchema,
  PiCandidateExportsSchema,
  PiCandidateListSchema,
  PiCandidateObjectiveSetResultSchema,
  PiCandidateObjectiveStateSchema,
  PiCandidatePreviewSchema,
  PiCandidateRecordResultSchema,
  PiCandidateRestoreResultSchema
}
