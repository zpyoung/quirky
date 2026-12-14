// `agentSession.consult.*`: the lead's and the owner's calls into a chat's consults and debates.
//
// Lead side (`start`, `wait`, `openPoint`): what `quirky consult` calls from the lead's shell. The
// caller is resolved at the dispatch entry (`orchestration-session-caller.ts`), so each acts only as
// the chat it runs in. `stopPeer` and `roster` also admit the lead, for the CLI's interrupt and its
// peer/brief split.
//
// Owner side (every other method): what the desktop and a phone call. An agent's CLI is refused
// whatever its params claim, as `ask.answer` refuses it.
//
// A session whose record carries `peerOf`, retired or not, is refused on every lead-side call.
// An owner write is fenced on the tab it came from: the lead's own, or a peer tab of that lead.
// The service owns every consult; these methods resolve the caller and map refusals to errors.

import type { AgentSessionMutationEnvelope } from '../../../../shared/agent-session-wire'
import { LedgerError } from '../../../../shared/ledger'
import {
  AgentSessionConsultContinueToLeadParams,
  AgentSessionConsultDebateControlParams,
  AgentSessionConsultDebateDestinationsParams,
  AgentSessionConsultDebateExportParams,
  AgentSessionConsultDebateSaveDecisionParams,
  AgentSessionConsultDebateStartParams,
  AgentSessionConsultMarkOpenParams,
  AgentSessionConsultOpenPointParams,
  AgentSessionConsultOwnerSendParams,
  AgentSessionConsultResolveParams,
  AgentSessionConsultRetryParams,
  AgentSessionConsultRosterParams,
  AgentSessionConsultStartFreshParams,
  AgentSessionConsultStartParams,
  AgentSessionConsultStopPeerParams,
  AgentSessionConsultWaitParams,
  ConsultEnvelope,
  consultWaitInstruction
} from '../../../../shared/rpc-contract/consult-params'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-host'
import {
  ConsultRefusalError,
  type ConsultCaller,
  type ConsultService,
  type ConsultServiceResult
} from '../../../native-chat/consult/consult-service-contract'
import { defineMethod, type RpcContext } from '../core'
import { refuseStaleOwnerFence } from './structured-agent-session-owner-fence'
import { rpcCallerOperationKey } from '../rpc-caller-identity'
import { hasUserTransportProvenance } from '../user-transport-provenance'
import {
  requireInstalledStructuredHost,
  requireStructuredCapability
} from './structured-agent-session-gate'

const NOT_IN_CHAT = 'quirky consult runs inside a Quirky chat. Nothing was sent.'
const OWNER_ONLY = 'Only the owner can do this, from Quirky on the desktop or a paired phone.'
const PEER_REFUSED = "Peers can't start consults. Nothing was sent."

function settle<T>(result: ConsultServiceResult<T>): { ok: true } & T {
  if (!result.ok) {
    throw new ConsultRefusalError(result.reason, result.detail)
  }
  return result
}

function refuseIfPeer(host: StructuredAgentSessionHost, sessionId: string): void {
  // read fresh: a Start fresh or a rewind changes the record between calls
  if (host.deps.store.getRecord(sessionId)?.peerOf !== undefined) {
    throw new ConsultRefusalError('caller-is-peer', PEER_REFUSED)
  }
}

/**
 * The service's wait, or a pending envelope once the caller hangs up: the long-poll slot is held
 * until this settles, and an abandoned `--chunk-ms` wait would otherwise keep it for the chunk.
 */
function untilAborted(
  waited: Promise<ConsultServiceResult<ConsultEnvelope>>,
  signal: AbortSignal | undefined,
  consultId: string
): Promise<ConsultServiceResult<ConsultEnvelope>> {
  if (!signal) {
    return waited
  }
  return new Promise((resolve, reject) => {
    const abandoned = (): void =>
      resolve({
        ok: true,
        status: 'pending',
        consultId,
        instruction: consultWaitInstruction(consultId)
      })
    if (signal.aborted) {
      abandoned()
      return
    }
    signal.addEventListener('abort', abandoned, { once: true })
    waited.then(resolve, reject).finally(() => signal.removeEventListener('abort', abandoned))
  })
}

/** The calling chat's own CLI, which must be `leadSessionId` and not a peer. */
function leadCaller(
  ctx: RpcContext,
  host: StructuredAgentSessionHost,
  leadSessionId: string
): ConsultCaller {
  const sessionId = ctx.orchestrationCaller?.sessionId
  if (sessionId === undefined) {
    throw new LedgerError('session-refused', NOT_IN_CHAT)
  }
  refuseIfPeer(host, sessionId)
  if (sessionId !== leadSessionId) {
    throw new LedgerError(
      'session-refused',
      'quirky consult acts only on the chat it runs in. Nothing was sent.'
    )
  }
  return { kind: 'agent', sessionId }
}

function ownerCaller(ctx: RpcContext): ConsultCaller {
  const identity = ctx.caller
  if (
    !identity ||
    (identity.kind !== 'desktop' && identity.kind !== 'paired-device') ||
    !hasUserTransportProvenance(identity, ctx.clientKind)
  ) {
    throw new LedgerError('unauthorized', OWNER_ONLY)
  }
  return {
    kind: 'owner',
    transport: { kind: identity.kind, subject: rpcCallerOperationKey(identity) }
  }
}

/**
 * Admits an owner write whose envelope names the lead or one of the lead's peers (retired
 * included), at that session's current runtime fence.
 */
function requireOwnerEnvelope(
  host: StructuredAgentSessionHost,
  leadSessionId: string,
  envelope: AgentSessionMutationEnvelope
): void {
  const record = host.deps.store.getRecord(envelope.sessionId)
  const servesLead =
    envelope.sessionId === leadSessionId || record?.peerOf?.leadSessionId === leadSessionId
  if (!record || !servesLead) {
    throw new LedgerError(
      'session-refused',
      "This tab doesn't belong to that chat. Nothing was changed."
    )
  }
  refuseStaleOwnerFence(record, envelope)
}

function ownerOrLeadCaller(
  ctx: RpcContext,
  host: StructuredAgentSessionHost,
  params: { leadSessionId: string; envelope: AgentSessionMutationEnvelope }
): ConsultCaller {
  if (!hasUserTransportProvenance(ctx.caller, ctx.clientKind)) {
    return leadCaller(ctx, host, params.leadSessionId)
  }
  requireOwnerEnvelope(host, params.leadSessionId, params.envelope)
  return { kind: 'owner' }
}

/** The consult service for `leadSessionId`, gated on the structured capability before the owner
 *  check, with the owner as caller once the envelope is admitted. */
async function ownerConsults(
  ctx: RpcContext,
  params: { leadSessionId: string; envelope: AgentSessionMutationEnvelope }
): Promise<{ consults: ConsultService; caller: ConsultCaller }> {
  const host = await requireInstalledStructuredHost(ctx, params.leadSessionId)
  const caller = ownerCaller(ctx)
  requireOwnerEnvelope(host, params.leadSessionId, params.envelope)
  return { consults: host.consults, caller }
}

export const STRUCTURED_AGENT_SESSION_CONSULT_METHODS = [
  defineMethod({
    name: 'agentSession.consult.start',
    permission: 'workspace',
    params: AgentSessionConsultStartParams,
    handler: async (params, ctx) => {
      const host = await requireInstalledStructuredHost(ctx, params.leadSessionId)
      const caller = leadCaller(ctx, host, params.leadSessionId)
      const { consultId } = settle(await host.consults.start(params, caller))
      return { consultId }
    }
  }),
  defineMethod({
    name: 'agentSession.consult.wait',
    permission: 'workspace',
    params: AgentSessionConsultWaitParams,
    // the service checks that the caller is the lead that started this consult
    handler: async (params, ctx) => {
      requireStructuredCapability(ctx)
      const sessionId = ctx.orchestrationCaller?.sessionId
      if (sessionId === undefined) {
        throw new LedgerError('session-refused', NOT_IN_CHAT)
      }
      const host = await requireInstalledStructuredHost(ctx, sessionId)
      refuseIfPeer(host, sessionId)
      const waited = host.consults.wait(params, { kind: 'agent', sessionId })
      return ConsultEnvelope.parse(settle(await untilAborted(waited, ctx.signal, params.consultId)))
    }
  }),
  defineMethod({
    name: 'agentSession.consult.openPoint',
    permission: 'workspace',
    params: AgentSessionConsultOpenPointParams,
    handler: async (params, ctx) => {
      const host = await requireInstalledStructuredHost(ctx, params.leadSessionId)
      const caller = leadCaller(ctx, host, params.leadSessionId)
      const { openPointId } = settle(await host.consults.openPoint(params, caller))
      return { openPointId }
    }
  }),
  defineMethod({
    name: 'agentSession.consult.stopPeer',
    permission: 'workspace',
    params: AgentSessionConsultStopPeerParams,
    // the lead's CLI stops its own consult's peers when interrupted
    handler: async (params, ctx) => {
      const host = await requireInstalledStructuredHost(ctx, params.leadSessionId)
      const caller = ownerOrLeadCaller(ctx, host, params)
      settle(await host.consults.stopPeer(params, caller))
      return { ok: true as const }
    }
  }),
  defineMethod({
    name: 'agentSession.consult.roster',
    permission: 'workspace',
    params: AgentSessionConsultRosterParams,
    // the lead's CLI reads saved names to tell `<peer>...` from `<brief>`
    handler: async (params, ctx) => {
      const host = await requireInstalledStructuredHost(ctx, params.leadSessionId)
      const caller = hasUserTransportProvenance(ctx.caller, ctx.clientKind)
        ? ({ kind: 'owner' } as const)
        : leadCaller(ctx, host, params.leadSessionId)
      const { peers } = settle(await host.consults.roster(params, caller))
      return { peers }
    }
  }),
  defineMethod({
    name: 'agentSession.consult.ownerSend',
    permission: 'workspace',
    params: AgentSessionConsultOwnerSendParams,
    handler: async (params, ctx) => {
      const owner = await ownerConsults(ctx, params)
      const { consultId } = settle(await owner.consults.ownerSend(params, owner.caller))
      return { consultId }
    }
  }),
  defineMethod({
    name: 'agentSession.consult.retry',
    permission: 'workspace',
    params: AgentSessionConsultRetryParams,
    handler: async (params, ctx) => {
      const owner = await ownerConsults(ctx, params)
      settle(await owner.consults.retry(params, owner.caller))
      return { ok: true as const }
    }
  }),
  defineMethod({
    name: 'agentSession.consult.startFresh',
    permission: 'workspace',
    params: AgentSessionConsultStartFreshParams,
    handler: async (params, ctx) => {
      const owner = await ownerConsults(ctx, params)
      settle(await owner.consults.startFresh(params, owner.caller))
      return { ok: true as const }
    }
  }),
  defineMethod({
    name: 'agentSession.consult.markOpen',
    permission: 'workspace',
    params: AgentSessionConsultMarkOpenParams,
    handler: async (params, ctx) => {
      const owner = await ownerConsults(ctx, params)
      const { openPointId } = settle(await owner.consults.markOpen(params, owner.caller))
      return { openPointId }
    }
  }),
  defineMethod({
    name: 'agentSession.consult.resolve',
    permission: 'workspace',
    params: AgentSessionConsultResolveParams,
    handler: async (params, ctx) => {
      const owner = await ownerConsults(ctx, params)
      settle(await owner.consults.resolve(params, owner.caller))
      return { ok: true as const }
    }
  }),
  defineMethod({
    name: 'agentSession.consult.continueToLead',
    permission: 'workspace',
    params: AgentSessionConsultContinueToLeadParams,
    handler: async (params, ctx) => {
      const owner = await ownerConsults(ctx, params)
      settle(await owner.consults.continueToLead(params, owner.caller))
      return { ok: true as const }
    }
  }),
  defineMethod({
    name: 'agentSession.consult.debate.start',
    permission: 'workspace',
    params: AgentSessionConsultDebateStartParams,
    handler: async (params, ctx) => {
      const owner = await ownerConsults(ctx, params)
      const { debateId } = settle(await owner.consults.debateStart(params, owner.caller))
      return { debateId }
    }
  }),
  defineMethod({
    name: 'agentSession.consult.debate.control',
    permission: 'workspace',
    params: AgentSessionConsultDebateControlParams,
    handler: async (params, ctx) => {
      const owner = await ownerConsults(ctx, params)
      settle(await owner.consults.debateControl(params, owner.caller))
      return { ok: true as const }
    }
  }),
  defineMethod({
    name: 'agentSession.consult.debate.destinations',
    permission: 'workspace',
    params: AgentSessionConsultDebateDestinationsParams,
    handler: async (params, ctx) => {
      const { consults, caller } = await ownerConsults(ctx, params)
      const { destinations } = settle(await consults.debateDestinations(params, caller))
      return { destinations }
    }
  }),
  defineMethod({
    name: 'agentSession.consult.debate.export',
    permission: 'workspace',
    params: AgentSessionConsultDebateExportParams,
    handler: async (params, ctx) => {
      const { consults, caller } = await ownerConsults(ctx, params)
      const { reference } = settle(await consults.debateExport(params, caller))
      return { reference }
    }
  }),
  defineMethod({
    name: 'agentSession.consult.debate.saveDecision',
    permission: 'workspace',
    params: AgentSessionConsultDebateSaveDecisionParams,
    handler: async (params, ctx) => {
      const owner = await ownerConsults(ctx, params)
      const { decisionId } = settle(await owner.consults.debateSaveDecision(params, owner.caller))
      return { decisionId }
    }
  })
]
