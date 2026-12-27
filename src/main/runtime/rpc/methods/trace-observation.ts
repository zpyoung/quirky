// The Observe grant and the only way trajectory events get in or out of this host. A session is the
// one its own proof names, never one its params name. The person's verbs refuse every known agent.
// Phones reach only `cost`, and only for one chat.

import type { StableErrorCode } from '../../../../shared/public-rpc/error-contract'
import {
  TraceObservationClearRetentionControlParams,
  TraceObservationCostParams,
  TraceObservationEnableParams,
  TraceObservationIngestParams,
  TraceObservationOpenParams,
  TraceObservationReadParams,
  TraceObservationRetentionControlParams,
  TraceObservationScopeParams,
  TraceObservationSetRetentionControlParams,
  TraceObservationStatusParams
} from '../../../../shared/rpc-contract/trace-observation-params'
import { TRACE_COST_METHOD, type TraceCostAnswer } from '../../../../shared/trace-cost'
import type {
  TraceObservationRefusal,
  TraceObservationScope,
  TraceObservationStatus,
  TraceReceipt,
  TraceRetentionControlStanding
} from '../../../../shared/trace-observation'
import type { CollectedTrace } from '../../../trace-observation/collected-trace-events'
import { traceCostReport } from '../../../trace-observation/trace-cost-report'
import { retentionAdvice } from '../../../trace-observation/trace-retention-advice'
import { normalizeDelegationRoutingPreferences } from '../../../../shared/delegation/delegation-model-routing'
import type { TracePage } from '../../../trace-observation/trace-event-page'
import type {
  TraceObservationService,
  TraceOpening,
  TraceSessionCaller
} from '../../../trace-observation/trace-observation-service'
import { TraceObservationError } from '../../../trace-observation/trace-observation-error'
import { getTraceObservation } from '../../../trace-observation/runtime-trace-observation'
import { readAgentSessionRecordStore } from '../../orchestration/structured-session-lineage'
import { defineMethod, type RpcContext } from '../core'
import { PublicRpcError } from '../public-rpc-error'

// How long an erase waits for every copy to go before it answers with the deletion still pending.
const ERASE_WAIT_MS = 3_000

const REFUSALS: Record<TraceObservationRefusal, [StableErrorCode, string]> = {
  not_enabled: ['unavailable', 'Observe is off for this project and agent.'],
  session_unproven: ['unauthorized', 'Only the session’s own processes can use its traces.'],
  scope_unresolved: ['unavailable', 'This session has no project on this host.'],
  cross_project: ['unauthorized', 'A session can read only its own project.'],
  workspace_out_of_scope: ['unauthorized', 'Observe does not cover this workspace.'],
  branch_out_of_scope: ['unauthorized', 'Observe does not cover this branch.'],
  held_out: ['unauthorized', 'This workspace is held out of Observe.'],
  collection_closed: ['conflict', 'This collection is closed. Open the current one.'],
  version_unsupported: ['unavailable', 'This host reads no event version that you offered.'],
  project_not_found: ['not_found', 'No project or folder with that key has files on this host.'],
  workspace_not_found: ['not_found', 'A named workspace is not in this project on this host.'],
  store_not_found: ['not_found', 'A named store is not connected to this host.'],
  storage_unavailable: ['unavailable', 'Trace storage on this host can’t be opened.']
}

function refuse(code: StableErrorCode, reason: string, message: string): PublicRpcError {
  return new PublicRpcError(code, reason, [], undefined, message)
}

async function withService<T>(
  { runtime }: RpcContext,
  run: (service: TraceObservationService) => Promise<T>
): Promise<T> {
  const service = getTraceObservation(runtime)
  if (!service) {
    throw refuse('unavailable', 'storage_unavailable', REFUSALS.storage_unavailable[1])
  }
  try {
    return await run(service)
  } catch (error) {
    if (error instanceof TraceObservationError) {
      const [code, message] = REFUSALS[error.refusal]
      throw refuse(code, error.refusal, message)
    }
    throw error
  }
}

function requirePerson(context: RpcContext): void {
  const evidence = context.orchestrationCompatibilityEvidence
  if (
    !context.caller ||
    context.caller.kind === 'avatar' ||
    evidence?.agentSessionId ||
    context.runtime.verifiedTerminalAgent(evidence)
  ) {
    throw refuse('unauthorized', 'person_only', 'Only a person can manage Observe.')
  }
}

function sessionCaller(context: RpcContext): TraceSessionCaller | null {
  const caller = context.orchestrationCaller
  const record = caller && readAgentSessionRecordStore()?.getRecord(caller.sessionId)
  return record ? { record, holdsProof: caller.holdsSessionProof === true } : null
}

function requireSession(context: RpcContext): TraceSessionCaller {
  const session = sessionCaller(context)
  if (!session) {
    throw refuse('unauthorized', 'session_unproven', REFUSALS.session_unproven[1])
  }
  return session
}

async function costAnswer(
  context: RpcContext,
  {
    collection,
    events,
    session,
    coverage,
    revoked,
    pinEvidence,
    pinRevision,
    pinAsOfMs,
    pinBranch
  }: CollectedTrace
): Promise<TraceCostAnswer> {
  // Shadow retention advice is opt-in and read-only: computed for the report, never applied.
  // The grant checks that admitted this read already refused a revoked or closed collection.
  // The settings store is optional on this host: without it the core report still returns
  // and shadow simply stays off, never failing the read.
  let shadow = false
  try {
    shadow = normalizeDelegationRoutingPreferences(
      context.runtime.requireStore().getSettings().delegationRouting
    ).shadowRetention
  } catch {
    shadow = false
  }
  return {
    status: 'report',
    report: {
      collection,
      ...traceCostReport(events, session),
      coverage,
      retention: shadow
        ? await retentionAdvice({
            events,
            session,
            coverageMissing: coverage.missing,
            pinEvidence,
            pinRevision: pinRevision ?? undefined,
            pinAsOfMs: pinAsOfMs ?? undefined,
            pinBranch,
            revoked
          })
        : null
    }
  }
}

/** Not being observed is an answer about a chat, not a failure. */
async function chatCost(context: RpcContext, sessionId: string): Promise<TraceCostAnswer> {
  const record = readAgentSessionRecordStore()?.getRecord(sessionId)
  if (!record) {
    return { status: 'not-observed', reason: 'scope_unresolved' }
  }
  return withService(context, async (service) => {
    try {
      return costAnswer(context, await service.collectedOfChat(record))
    } catch (error) {
      if (error instanceof TraceObservationError && error.refusal !== 'storage_unavailable') {
        return { status: 'not-observed', reason: error.refusal }
      }
      throw error
    }
  })
}

export const TRACE_OBSERVATION_METHODS = [
  defineMethod({
    name: 'traceObservation.enable',
    permission: 'host-admin',
    params: TraceObservationEnableParams,
    handler: ({ maxAgeDays, maxBytes, ...scope }, context): Promise<TraceObservationScope> => {
      requirePerson(context)
      return withService(context, (service) =>
        service.enable({ ...scope, limits: { maxAgeDays, maxBytes } })
      )
    }
  }),
  defineMethod({
    name: 'traceObservation.stop',
    permission: 'host-admin',
    params: TraceObservationScopeParams,
    handler: ({ project, agent }, context): Promise<TraceObservationScope> => {
      requirePerson(context)
      return withService(context, (service) => service.stopCollecting(project, agent))
    }
  }),
  defineMethod({
    name: 'traceObservation.erase',
    permission: 'host-admin',
    params: TraceObservationScopeParams,
    handler: ({ project, agent }, context): Promise<TraceObservationScope> => {
      requirePerson(context)
      return withService(context, (service) => service.erase(project, agent, ERASE_WAIT_MS))
    }
  }),
  defineMethod({
    name: 'traceObservation.setRetentionControl',
    permission: 'host-admin',
    params: TraceObservationSetRetentionControlParams,
    handler: async ({ session, ...input }, context): Promise<TraceRetentionControlStanding> => {
      requirePerson(context)
      return withService(context, async (service) => {
        const result = await service.setRetentionControl({
          ...input,
          ...(session === undefined ? {} : { sessionId: session })
        })
        if (result.status === 'conflict') {
          throw refuse(
            'conflict',
            'retention_control_revision_conflict',
            'This retention control changed since it was read; read the current revision and try again.'
          )
        }
        return result.control
      })
    }
  }),
  defineMethod({
    name: 'traceObservation.clearRetentionControl',
    permission: 'host-admin',
    params: TraceObservationClearRetentionControlParams,
    handler: async ({ session, ...input }, context): Promise<TraceRetentionControlStanding> => {
      requirePerson(context)
      return withService(context, async (service) => {
        const result = await service.clearRetentionControl({
          ...input,
          ...(session === undefined ? {} : { sessionId: session })
        })
        if (result.status === 'conflict') {
          throw refuse(
            'conflict',
            'retention_control_revision_conflict',
            'This retention control changed since it was read; read the current revision and try again.'
          )
        }
        return result.control
      })
    }
  }),
  defineMethod({
    name: 'traceObservation.retentionControl',
    permission: 'host-admin',
    params: TraceObservationRetentionControlParams,
    handler: async ({ session, ...input }, context): Promise<TraceRetentionControlStanding> => {
      requirePerson(context)
      return withService(context, (service) =>
        service.retentionControlOf({
          ...input,
          ...(session === undefined ? {} : { sessionId: session })
        })
      )
    }
  }),
  defineMethod({
    name: 'traceObservation.status',
    permission: 'host-admin',
    params: TraceObservationStatusParams,
    handler: ({ project }, context): Promise<TraceObservationStatus> => {
      requirePerson(context)
      return withService(context, (service) => service.status(project))
    }
  }),
  defineMethod({
    name: 'traceObservation.open',
    permission: 'workspace',
    params: TraceObservationOpenParams,
    handler: ({ offer }, context): Promise<TraceOpening> => {
      const session = requireSession(context)
      return withService(context, (service) => service.openCollection(session, offer))
    }
  }),
  defineMethod({
    name: 'traceObservation.ingest',
    permission: 'workspace',
    params: TraceObservationIngestParams,
    handler: ({ collection, events }, context): Promise<{ receipts: TraceReceipt[] }> => {
      const session = requireSession(context)
      return withService(context, async (service) => ({
        receipts: await service.ingest(session, collection, events)
      }))
    }
  }),
  defineMethod({
    name: 'traceObservation.read',
    permission: 'workspace',
    params: TraceObservationReadParams,
    handler: ({ project, agent, ...query }, context): Promise<TracePage> => {
      const session = sessionCaller(context)
      if (session) {
        return withService(context, (service) => service.readAsSession(session, project, query))
      }
      requirePerson(context)
      if (!project || !agent) {
        throw refuse('invalid_argument', 'project_required', 'Name a project and an agent.')
      }
      return withService(context, (service) => service.readAsPerson(project, agent, query))
    }
  }),
  defineMethod({
    name: TRACE_COST_METHOD,
    permission: 'workspace',
    params: TraceObservationCostParams,
    handler: async ({ session, project, agent, collection }, context): Promise<TraceCostAnswer> => {
      const caller = sessionCaller(context)
      if (caller) {
        if (session !== undefined) {
          throw refuse('unauthorized', 'cross_project', REFUSALS.cross_project[1])
        }
        return withService(context, async (service) =>
          costAnswer(context, await service.collectedAsSession(caller, project, collection))
        )
      }
      requirePerson(context)
      if (session !== undefined) {
        return chatCost(context, session)
      }
      if (context.clientKind === 'mobile') {
        throw refuse('unauthorized', 'chat_only', 'A phone can ask only what one chat cost.')
      }
      if (!project || !agent) {
        throw refuse('invalid_argument', 'project_required', 'Name a project and an agent.')
      }
      return withService(context, async (service) =>
        costAnswer(context, await service.collectedAsPerson(project, agent, collection))
      )
    }
  })
]
