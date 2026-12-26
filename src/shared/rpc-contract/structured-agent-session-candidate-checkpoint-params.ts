// `agentSession.candidateCheckpoints`, `candidateCheckpointRecord`, `candidateCheckpointPromote`,
// `candidateCheckpointPreview` and `candidateCheckpointRestore`: keep and compare recoverable
// workspace checkpoints for a Pi-Bolt task, per objective revision. A client names the candidate
// and the preview it was shown; the host that owns the files does the rest.

import { z } from 'zod'
import {
  PiCandidateExportCleanupResultSchema,
  PiCandidateExportResultSchema,
  PiCandidateExportsSchema,
  PiCandidateListSchema,
  PiCandidatePreviewSchema,
  PiCandidateRecordResultSchema,
  PiCandidateRestoreResultSchema
} from '../pi-candidate-checkpoint'
import { TURN_REVERT_MAX_PATH_LENGTH, TURN_REVERT_MAX_TARGETS } from '../turn-changes-review'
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

export {
  PiCandidateExportCleanupResultSchema,
  PiCandidateExportResultSchema,
  PiCandidateExportsSchema,
  PiCandidateListSchema,
  PiCandidatePreviewSchema,
  PiCandidateRecordResultSchema,
  PiCandidateRestoreResultSchema
}
