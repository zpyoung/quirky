// `agentSession.candidateCheckpoints`, `candidateCheckpointRecord`, `candidateCheckpointPromote`,
// `candidateCheckpointPreview` and `candidateCheckpointRestore`: keep and compare recoverable
// workspace checkpoints for a Pi-Bolt task, on the host that owns the files.

import {
  AGENT_SESSION_CANDIDATE_CHECKPOINT_PREVIEW_METHOD,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_PROMOTE_METHOD,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_RECORD_METHOD,
  AGENT_SESSION_CANDIDATE_CHECKPOINT_RESTORE_METHOD,
  AGENT_SESSION_CANDIDATE_CHECKPOINTS_METHOD,
  AgentSessionCandidateCheckpointPreviewParams,
  AgentSessionCandidateCheckpointPromoteParams,
  AgentSessionCandidateCheckpointRecordParams,
  AgentSessionCandidateCheckpointRestoreParams,
  AgentSessionCandidateCheckpointsParams
} from '../../../../shared/rpc-contract/structured-agent-session-candidate-checkpoint-params'
import { defineMethod } from '../core'
import {
  requireInstalledStructuredHost,
  structuredCallerFor
} from './structured-agent-session-gate'

export const STRUCTURED_AGENT_SESSION_CANDIDATE_CHECKPOINT_METHODS = [
  defineMethod({
    name: AGENT_SESSION_CANDIDATE_CHECKPOINTS_METHOD,
    permission: 'workspace',
    params: AgentSessionCandidateCheckpointsParams,
    handler: async (params, ctx) => {
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      return host.candidateCheckpoints.list(params)
    }
  }),
  defineMethod({
    name: AGENT_SESSION_CANDIDATE_CHECKPOINT_RECORD_METHOD,
    permission: 'workspace',
    params: AgentSessionCandidateCheckpointRecordParams,
    handler: async (params, ctx) => {
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      return host.candidateCheckpoints.record(params)
    }
  }),
  defineMethod({
    name: AGENT_SESSION_CANDIDATE_CHECKPOINT_PROMOTE_METHOD,
    permission: 'workspace',
    params: AgentSessionCandidateCheckpointPromoteParams,
    handler: async (params, ctx) => {
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      return host.candidateCheckpoints.promote(params)
    }
  }),
  defineMethod({
    name: AGENT_SESSION_CANDIDATE_CHECKPOINT_PREVIEW_METHOD,
    permission: 'workspace',
    params: AgentSessionCandidateCheckpointPreviewParams,
    handler: async (params, ctx) => {
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      return host.candidateCheckpoints.preview(params)
    }
  }),
  defineMethod({
    name: AGENT_SESSION_CANDIDATE_CHECKPOINT_RESTORE_METHOD,
    permission: 'workspace',
    params: AgentSessionCandidateCheckpointRestoreParams,
    handler: async (params, ctx) => {
      const host = await requireInstalledStructuredHost(ctx, params.envelope.sessionId)
      return host.candidateCheckpoints.restore(structuredCallerFor(ctx), params)
    }
  })
]
