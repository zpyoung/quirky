// What the `agentSession.consult.*` RPC methods call on the host. The methods parse params, resolve
// the caller and check its provenance; the service owns every consult and debate. Each host holds
// one as `StructuredAgentSessionHost.consults`.
//
// Refusals come back as values so the methods map each to an error code once; the service throws
// only for faults.

import { LedgerError } from '../../../shared/ledger'
import type { z } from 'zod'
import type {
  AgentSessionConsultContinueToLeadParams,
  AgentSessionConsultContinueToLeadResult,
  AgentSessionConsultDebateControlParams,
  AgentSessionConsultDebateControlResult,
  AgentSessionConsultDebateDestinationsParams,
  AgentSessionConsultDebateExportParams,
  AgentSessionConsultDebateSaveDecisionParams,
  AgentSessionConsultDebateDestinationsResult,
  AgentSessionConsultDebateExportResult,
  AgentSessionConsultDebateSaveDecisionResult,
  AgentSessionConsultDebateStartParams,
  AgentSessionConsultDebateStartResult,
  AgentSessionConsultMarkOpenParams,
  AgentSessionConsultMarkOpenResult,
  AgentSessionConsultOpenPointParams,
  AgentSessionConsultOpenPointResult,
  AgentSessionConsultOwnerSendParams,
  AgentSessionConsultOwnerSendResult,
  AgentSessionConsultResolveParams,
  AgentSessionConsultResolveResult,
  AgentSessionConsultRetryParams,
  AgentSessionConsultRetryResult,
  AgentSessionConsultRosterParams,
  AgentSessionConsultRosterResult,
  AgentSessionConsultStartFreshParams,
  AgentSessionConsultStartFreshResult,
  AgentSessionConsultStartParams,
  AgentSessionConsultStartResult,
  AgentSessionConsultStopPeerParams,
  AgentSessionConsultStopPeerResult,
  AgentSessionConsultWaitParams,
  AgentSessionConsultWaitResult,
  ConsultRefusalReason
} from '../../../shared/rpc-contract/consult-params'

/**
 * Who is calling, as the RPC method resolved it. `agent` is a session's own CLI, named by the
 * orchestration caller; `owner` is the desktop or a phone, proven by user transport provenance.
 * The service still refuses an agent caller that is a peer (`caller-is-peer`).
 */
export type ConsultCaller =
  | { kind: 'agent'; sessionId: string }
  | { kind: 'owner'; transport?: { kind: 'desktop' | 'paired-device'; subject: string } }

export type ConsultServiceResult<T> =
  | ({ ok: true } & T)
  | { ok: false; reason: ConsultRefusalReason; detail?: string }

type Call<P extends z.ZodType, R> = (
  params: z.output<P>,
  caller: ConsultCaller
) => Promise<ConsultServiceResult<R>>

export type ConsultService = {
  start: Call<typeof AgentSessionConsultStartParams, AgentSessionConsultStartResult>
  /** Resolves at `done` or `declined`, or with `pending` once `chunkMs` passes. */
  wait: Call<typeof AgentSessionConsultWaitParams, AgentSessionConsultWaitResult>
  openPoint: Call<typeof AgentSessionConsultOpenPointParams, AgentSessionConsultOpenPointResult>
  ownerSend: Call<typeof AgentSessionConsultOwnerSendParams, AgentSessionConsultOwnerSendResult>
  retry: Call<typeof AgentSessionConsultRetryParams, AgentSessionConsultRetryResult>
  stopPeer: Call<typeof AgentSessionConsultStopPeerParams, AgentSessionConsultStopPeerResult>
  startFresh: Call<typeof AgentSessionConsultStartFreshParams, AgentSessionConsultStartFreshResult>
  markOpen: Call<typeof AgentSessionConsultMarkOpenParams, AgentSessionConsultMarkOpenResult>
  resolve: Call<typeof AgentSessionConsultResolveParams, AgentSessionConsultResolveResult>
  continueToLead: Call<
    typeof AgentSessionConsultContinueToLeadParams,
    AgentSessionConsultContinueToLeadResult
  >
  debateStart: Call<
    typeof AgentSessionConsultDebateStartParams,
    AgentSessionConsultDebateStartResult
  >
  debateControl: Call<
    typeof AgentSessionConsultDebateControlParams,
    AgentSessionConsultDebateControlResult
  >
  debateDestinations: Call<
    typeof AgentSessionConsultDebateDestinationsParams,
    AgentSessionConsultDebateDestinationsResult
  >
  debateExport: Call<
    typeof AgentSessionConsultDebateExportParams,
    AgentSessionConsultDebateExportResult
  >
  debateSaveDecision: Call<
    typeof AgentSessionConsultDebateSaveDecisionParams,
    AgentSessionConsultDebateSaveDecisionResult
  >
  roster: Call<typeof AgentSessionConsultRosterParams, AgentSessionConsultRosterResult>
}

/** The error an RPC method throws for a refusal. `code` is the reason the CLI and clients branch on. */
export class ConsultRefusalError extends LedgerError {
  constructor(reason: ConsultRefusalReason, detail?: string) {
    super(reason, detail ?? reason, { reason, ...(detail === undefined ? {} : { detail }) })
    this.name = 'ConsultRefusalError'
  }
}

function refuseUnavailable(): Promise<{ ok: false; reason: 'unavailable'; detail: string }> {
  return Promise.resolve({
    ok: false,
    reason: 'unavailable',
    detail: 'Consults are not available on this host yet.'
  })
}

/** A service that refuses every call as `unavailable`. */
export const UNAVAILABLE_CONSULT_SERVICE: ConsultService = {
  start: refuseUnavailable,
  wait: refuseUnavailable,
  openPoint: refuseUnavailable,
  ownerSend: refuseUnavailable,
  retry: refuseUnavailable,
  stopPeer: refuseUnavailable,
  startFresh: refuseUnavailable,
  markOpen: refuseUnavailable,
  resolve: refuseUnavailable,
  continueToLead: refuseUnavailable,
  debateStart: refuseUnavailable,
  debateControl: refuseUnavailable,
  debateDestinations: refuseUnavailable,
  debateExport: refuseUnavailable,
  debateSaveDecision: refuseUnavailable,
  roster: refuseUnavailable
}
