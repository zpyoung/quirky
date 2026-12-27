// `agentSession.candidateCheckpoints`, `candidateCheckpointRecord`, `candidateCheckpointPromote`,
// `candidateCheckpointPreview` and `candidateCheckpointRestore`: keep and compare recoverable
// workspace checkpoints for a Pi-Bolt task, on the host that owns the files.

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
  AGENT_SESSION_CANDIDATE_CHECKPOINTS_METHOD,
  AgentSessionCandidateCheckpointExportCleanupParams,
  AgentSessionCandidateCheckpointExportParams,
  AgentSessionCandidateCheckpointExportsParams,
  AgentSessionCandidateCheckpointObjectiveParams,
  AgentSessionCandidateCheckpointObjectiveSetParams,
  AgentSessionCandidateCheckpointPreviewParams,
  AgentSessionCandidateCheckpointPromoteParams,
  AgentSessionCandidateCheckpointRecordParams,
  AgentSessionCandidateCheckpointRestoreParams,
  AgentSessionCandidateCheckpointsParams
} from '../../../../shared/rpc-contract/structured-agent-session-candidate-checkpoint-params'
import { AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY } from '../../../../shared/agent-session-runtime-capabilities'
import { agentSessionRefusalError } from '../../../../shared/agent-session-wire-refusals'
import { defineMethod, type RpcContext } from '../core'
import {
  requireInstalledStructuredHost,
  structuredCallerFor
} from './structured-agent-session-gate'

/** Guarded surface: a paired client must advertise the candidate-checkpoint capability, so an
 *  older peer learns the feature is unsupported instead of reaching the restore path. Disposable
 *  export negotiates on this same client capability; export support itself is host-advertised
 *  only, so no second client payload spends a slot in the legacy-capped client lists. */
function requireCandidateCheckpointClient(ctx: RpcContext): void {
  if (
    ctx.clientKind !== undefined &&
    ctx.clientCapabilities?.includes(AGENT_SESSION_CANDIDATE_CHECKPOINT_RUNTIME_CAPABILITY) !== true
  ) {
    throw agentSessionRefusalError('structured_agent_session_unsupported', {
      reason: 'clientCapabilityMissing'
    })
  }
}

export const STRUCTURED_AGENT_SESSION_CANDIDATE_CHECKPOINT_METHODS = [
  defineMethod({
    name: AGENT_SESSION_CANDIDATE_CHECKPOINTS_METHOD,
    permission: 'workspace',
    params: AgentSessionCandidateCheckpointsParams,
    handler: async (params, ctx) => {
      requireCandidateCheckpointClient(ctx)
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      return host.candidateCheckpoints.list(params)
    }
  }),
  defineMethod({
    name: AGENT_SESSION_CANDIDATE_CHECKPOINT_RECORD_METHOD,
    permission: 'workspace',
    params: AgentSessionCandidateCheckpointRecordParams,
    handler: async (params, ctx) => {
      requireCandidateCheckpointClient(ctx)
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      return host.candidateCheckpoints.record(params)
    }
  }),
  defineMethod({
    name: AGENT_SESSION_CANDIDATE_CHECKPOINT_PROMOTE_METHOD,
    permission: 'workspace',
    params: AgentSessionCandidateCheckpointPromoteParams,
    handler: async (params, ctx) => {
      requireCandidateCheckpointClient(ctx)
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      return host.candidateCheckpoints.promote(params)
    }
  }),
  defineMethod({
    name: AGENT_SESSION_CANDIDATE_CHECKPOINT_PREVIEW_METHOD,
    permission: 'workspace',
    params: AgentSessionCandidateCheckpointPreviewParams,
    handler: async (params, ctx) => {
      requireCandidateCheckpointClient(ctx)
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      return host.candidateCheckpoints.preview(params)
    }
  }),
  defineMethod({
    name: AGENT_SESSION_CANDIDATE_CHECKPOINT_RESTORE_METHOD,
    permission: 'workspace',
    params: AgentSessionCandidateCheckpointRestoreParams,
    handler: async (params, ctx) => {
      requireCandidateCheckpointClient(ctx)
      const host = await requireInstalledStructuredHost(ctx, params.envelope.sessionId)
      return host.candidateCheckpoints.restore(structuredCallerFor(ctx), params)
    }
  }),
  defineMethod({
    name: AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_METHOD,
    permission: 'workspace',
    params: AgentSessionCandidateCheckpointExportParams,
    handler: async (params, ctx) => {
      requireCandidateCheckpointClient(ctx)
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      return host.candidateCheckpoints.exportCandidate(params)
    }
  }),
  defineMethod({
    name: AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORTS_METHOD,
    permission: 'workspace',
    params: AgentSessionCandidateCheckpointExportsParams,
    handler: async (params, ctx) => {
      requireCandidateCheckpointClient(ctx)
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      return host.candidateCheckpoints.exports(params)
    }
  }),
  defineMethod({
    name: AGENT_SESSION_CANDIDATE_CHECKPOINT_EXPORT_CLEANUP_METHOD,
    permission: 'workspace',
    params: AgentSessionCandidateCheckpointExportCleanupParams,
    handler: async (params, ctx) => {
      requireCandidateCheckpointClient(ctx)
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      return host.candidateCheckpoints.cleanupExport(params)
    }
  }),
  defineMethod({
    name: AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_METHOD,
    permission: 'workspace',
    params: AgentSessionCandidateCheckpointObjectiveParams,
    handler: async (params, ctx) => {
      requireCandidateCheckpointClient(ctx)
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      return host.candidateCheckpoints.objective(params)
    }
  }),
  defineMethod({
    name: AGENT_SESSION_CANDIDATE_CHECKPOINT_OBJECTIVE_SET_METHOD,
    permission: 'workspace',
    params: AgentSessionCandidateCheckpointObjectiveSetParams,
    handler: async (params, ctx) => {
      requireCandidateCheckpointClient(ctx)
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      return host.candidateCheckpoints.setObjective(params)
    }
  })
]
