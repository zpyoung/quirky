import type {
  AgentSessionModelCatalogResult,
  AgentSessionModelOption
} from '../../../src/shared/agent-session-wire'
import {
  debateExportPayload,
  type DebateDecisionDraft
} from '../../../src/shared/consult/consult-debate-decision-draft'
import type { PeerRefOrName } from '../../../src/shared/consult/consult-saved-peer'
import {
  CONSULT_REFUSAL_REASONS,
  type AgentSessionConsultRosterResult,
  type DebateDestination,
  type AgentSessionConsultDebateDestinationsResult,
  type ConsultRosterPeer
} from '../../../src/shared/rpc-contract/consult-params'
import { structuredAgentSessionPayloadFingerprint } from '../../../src/shared/structured-agent-session-mutation'
import { isRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'
import type { RpcClient } from '../transport/rpc-client'
import { isLogicalClientCutoverError } from '../transport/stable-logical-rpc-client'
import {
  AgentSessionRpcResponseError,
  callAgentSession
} from './mobile-structured-agent-session-rpc'
import { structuredSessionOperationId } from './structured-session-operation-id'

/** What one owner consult call came to. `unknown`: the call may have reached the host. */
export type MobileConsultOutcome =
  | { status: 'accepted' }
  | { status: 'refused'; message: string }
  | { status: 'unknown'; message: string }

export type DebateControlAction = 'wrap-up' | 'stop' | 'add-round'
export type OpenPointResolution = 'sided-lead' | 'sided-peer' | 'dismissed'

/** The owner's side of one chat's consults and debates, as the phone asks the host for them. */
export type MobileConsultActions = {
  ownerSend: (
    text: string,
    images: readonly { type: 'image-ref'; path: string }[]
  ) => Promise<MobileConsultOutcome>
  debateStart: (input: {
    peer: PeerRefOrName
    rounds?: number
    topic: string
  }) => Promise<MobileConsultOutcome>
  retry: (consultId: string, peerKey: string) => Promise<MobileConsultOutcome>
  stopPeer: (consultId: string, peerKey: string) => Promise<MobileConsultOutcome>
  startFresh: (peerKey: string) => Promise<MobileConsultOutcome>
  markOpen: (peerCardItemId: string, text?: string) => Promise<MobileConsultOutcome>
  resolve: (openPointId: string, resolution: OpenPointResolution) => Promise<MobileConsultOutcome>
  continueToLead: (consultId: string) => Promise<MobileConsultOutcome>
  debateControl: (debateId: string, action: DebateControlAction) => Promise<MobileConsultOutcome>
  destinations: () => Promise<DebateDestination[]>
  exportDebate: (
    debateId: string,
    destination: DebateDestination,
    draft: DebateDecisionDraft
  ) => Promise<MobileConsultOutcome>
}

const NOT_STARTED = 'This chat is still starting. Try again once it has opened.'
const NOT_CONFIRMED = "The host didn't confirm that. Check the chat before trying again."

/** Why the host refused a consult call, in the owner's words; the host's own detail otherwise. */
export function consultRefusalMessage(code: string, detail: string): string {
  const reason = CONSULT_REFUSAL_REASONS.find((known) => known === code)
  switch (reason) {
    case 'peer-unknown':
      return 'No saved peer has that name.'
    case 'peer-unavailable':
      return "That peer's harness isn't available on this host."
    case 'peer-ineligible':
      return "That harness can't be a peer: Quirky can't keep it read-only."
    case 'caller-is-peer':
      return "Peers can't start consults."
    case 'not-found':
      return 'That consult or debate is no longer on this host.'
    case 'conflict':
      return 'That changed in the meantime. Try again.'
    case 'unavailable':
    case undefined:
      return detail !== '' ? detail : "Couldn't reach consults on this host."
  }
}

function outcomeOfError(error: unknown): MobileConsultOutcome {
  if (isRpcDeliveryUnknown(error) || isLogicalClientCutoverError(error)) {
    return { status: 'unknown', message: NOT_CONFIRMED }
  }
  if (error instanceof AgentSessionRpcResponseError) {
    return { status: 'refused', message: consultRefusalMessage(error.code, error.message) }
  }
  return {
    status: 'refused',
    message: consultRefusalMessage('', error instanceof Error ? error.message : '')
  }
}

const METHOD = 'agentSession.consult'

/**
 * The consult calls one tab makes: the lead chat's own, or a peer's tab acting on the chat it
 * serves. Each write is fenced to the tab's own session, read at call time so it never lands on a
 * runtime the chat replaced, and is idempotent under its operation id.
 */
export function createMobileConsultActions(source: {
  client: RpcClient
  sessionId: string
  leadSessionId: string
  fence: () => number | null
}): MobileConsultActions {
  const { client, sessionId, leadSessionId } = source
  const send = async <T>(name: string, fields: Record<string, unknown>, fence: number) => {
    const method = `${METHOD}.${name}`
    const withLead = { leadSessionId, ...fields }
    return callAgentSession<T>(client, method, {
      envelope: {
        sessionId,
        clientOperationId: structuredSessionOperationId(),
        expectedRuntimeFence: fence,
        payloadFingerprint: structuredAgentSessionPayloadFingerprint({
          method,
          sessionId,
          fields: withLead
        })
      },
      ...withLead
    })
  }
  const call = async (
    name: string,
    fields: Record<string, unknown>
  ): Promise<MobileConsultOutcome> => {
    const fence = source.fence()
    if (fence === null) {
      return { status: 'refused', message: NOT_STARTED }
    }
    try {
      await send(name, fields, fence)
      return { status: 'accepted' }
    } catch (error) {
      return outcomeOfError(error)
    }
  }
  return {
    ownerSend: (text, images) =>
      call('ownerSend', { text, ...(images.length > 0 ? { images } : {}) }),
    debateStart: ({ peer, rounds, topic }) =>
      call('debate.start', { peer, topic, ...(rounds === undefined ? {} : { rounds }) }),
    retry: (consultId, peerKey) => call('retry', { consultId, peerKey }),
    stopPeer: (consultId, peerKey) => call('stopPeer', { consultId, peerKey }),
    startFresh: (peerKey) => call('startFresh', { peerKey }),
    markOpen: (peerCardItemId, text) =>
      call('markOpen', { peerCardItemId, ...(text === undefined ? {} : { text }) }),
    resolve: (openPointId, resolution) => call('resolve', { openPointId, resolution }),
    continueToLead: (consultId) => call('continueToLead', { consultId }),
    debateControl: (debateId, action) => call('debate.control', { debateId, action }),
    destinations: async () => {
      const fence = source.fence()
      if (fence === null) {
        return []
      }
      try {
        return (
          await send<AgentSessionConsultDebateDestinationsResult>('debate.destinations', {}, fence)
        ).destinations
      } catch {
        return []
      }
    },
    exportDebate: (debateId, destination, draft) =>
      call('debate.export', debateExportPayload(debateId, destination, draft))
  }
}

/** The peers a chat's `@@` menu offers, as its host resolves them; null when the host couldn't say. */
export async function readMobileConsultRoster(
  client: RpcClient,
  leadSessionId: string
): Promise<readonly ConsultRosterPeer[] | null> {
  try {
    const result = await callAgentSession<AgentSessionConsultRosterResult>(
      client,
      `${METHOD}.roster`,
      { leadSessionId }
    )
    return result.peers
  } catch {
    return null
  }
}

/** The models the chat's host lists for a harness, for an ad hoc `@@<harness>/<model>`. */
export async function readMobilePeerModels(
  client: RpcClient,
  agent: string,
  sessionId: string
): Promise<readonly AgentSessionModelOption[] | null> {
  try {
    const catalog = await callAgentSession<AgentSessionModelCatalogResult>(
      client,
      'agentSession.modelCatalog',
      { agent, sessionId }
    )
    return catalog.origin === 'unknown' ? null : catalog.models
  } catch {
    return null
  }
}
