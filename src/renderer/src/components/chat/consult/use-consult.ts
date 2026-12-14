import { useEffect, useMemo, useRef } from 'react'
import type { z } from 'zod'
import { AGENT_SESSION_CONSULT_RUNTIME_CAPABILITY } from '../../../../../shared/consult/consult-capability'
import type { PeerRefOrName } from '../../../../../shared/consult/consult-saved-peer'
import type {
  AgentSessionConsultOwnerSendParams,
  AgentSessionConsultContinueToLeadResult,
  AgentSessionConsultDebateControlResult,
  AgentSessionConsultDebateDestinationsResult,
  AgentSessionConsultDebateExportResult,
  DebateDestination,
  AgentSessionConsultDebateStartResult,
  AgentSessionConsultMarkOpenResult,
  AgentSessionConsultOwnerSendResult,
  AgentSessionConsultResolveResult,
  AgentSessionConsultRetryResult,
  AgentSessionConsultStartFreshResult,
  AgentSessionConsultStopPeerResult
} from '../../../../../shared/rpc-contract/consult-params'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import {
  debateExportPayload,
  type DebateDecisionDraft
} from '../../../../../shared/consult/consult-debate-decision-draft'
import { callStructuredAgentSessionOwnerMethod } from '@/components/native-chat/structured-agent-session-owner-call'
import { callConsult } from './consult-call'
import { useStructuredAgentSessionHostCapability } from '@/runtime/structured-agent-session-host-capability'

const METHOD = 'agentSession.consult'

export type OwnerSendImages = NonNullable<
  z.infer<typeof AgentSessionConsultOwnerSendParams>['images']
>

export type DebateControlAction = 'wrap-up' | 'stop' | 'add-round'
export type OpenPointResolution = 'sided-lead' | 'sided-peer' | 'dismissed'
export type { DebateDecisionDraft, DebateDestination }

/** What the owner can do to a chat's consults and debates. Each write reports whether the host
 *  took it; a refusal has already been shown as a toast. */
export type ConsultActions = {
  ownerSend(text: string, images?: OwnerSendImages): Promise<boolean>
  debateStart(input: { peer: PeerRefOrName; rounds?: number; topic: string }): Promise<boolean>
  retry(consultId: string, peerKey: string): Promise<boolean>
  stopPeer(consultId: string, peerKey: string): Promise<boolean>
  startFresh(peerKey: string): Promise<boolean>
  markOpen(peerCardItemId: string, text?: string): Promise<boolean>
  resolve(openPointId: string, resolution: OpenPointResolution): Promise<boolean>
  continueToLead(consultId: string): Promise<boolean>
  debateControl(debateId: string, action: DebateControlAction): Promise<boolean>
  destinations(): Promise<DebateDestination[]>
  exportDebate(
    debateId: string,
    destination: DebateDestination,
    draft: DebateDecisionDraft
  ): Promise<string | null>
}

export type ConsultController = {
  /** The chat's host serves `agentSession.consult.*`; every consult entry point hides without it. */
  served: boolean
  actions: ConsultActions
}

/** The consult and debate calls made from one chat's tab: the lead's own, or a peer's tab acting on
 *  the lead it serves. */
export function useConsult(args: {
  sessionId: string
  target: RuntimeClientTarget
  fence: number | null
  /** The chat whose consults these are, when it is not `sessionId` itself. */
  leadSessionId?: string
}): ConsultController {
  const { sessionId, target, fence } = args
  const leadSessionId = args.leadSessionId ?? sessionId
  const served = useStructuredAgentSessionHostCapability(
    target,
    AGENT_SESSION_CONSULT_RUNTIME_CAPABILITY
  )
  const stateRef = useRef({ fence })
  useEffect(() => {
    stateRef.current = { fence }
  }, [fence])
  const actions = useMemo<ConsultActions>(() => {
    // the fence is read at press time, so a write never targets a runtime the chat replaced
    const call = async <T>(name: string, fields: Record<string, unknown>): Promise<T | null> =>
      callConsult<T>({
        target,
        sessionId,
        fence: stateRef.current.fence,
        method: `${METHOD}.${name}`,
        fields: { leadSessionId, ...fields }
      })
    const took = async <T>(name: string, fields: Record<string, unknown>): Promise<boolean> =>
      (await call<T>(name, fields)) !== null
    return {
      ownerSend: (text, images) =>
        took<AgentSessionConsultOwnerSendResult>('ownerSend', {
          text,
          ...(images && images.length > 0 ? { images } : {})
        }),
      debateStart: ({ peer, rounds, topic }) =>
        took<AgentSessionConsultDebateStartResult>('debate.start', {
          peer,
          topic,
          ...(rounds === undefined ? {} : { rounds })
        }),
      retry: (consultId, peerKey) =>
        took<AgentSessionConsultRetryResult>('retry', { consultId, peerKey }),
      stopPeer: (consultId, peerKey) =>
        took<AgentSessionConsultStopPeerResult>('stopPeer', { consultId, peerKey }),
      startFresh: (peerKey) => took<AgentSessionConsultStartFreshResult>('startFresh', { peerKey }),
      markOpen: (peerCardItemId, text) =>
        took<AgentSessionConsultMarkOpenResult>('markOpen', {
          peerCardItemId,
          ...(text === undefined ? {} : { text })
        }),
      resolve: (openPointId, resolution) =>
        took<AgentSessionConsultResolveResult>('resolve', { openPointId, resolution }),
      continueToLead: (consultId) =>
        took<AgentSessionConsultContinueToLeadResult>('continueToLead', { consultId }),
      debateControl: (debateId, action) =>
        took<AgentSessionConsultDebateControlResult>('debate.control', { debateId, action }),
      destinations: async () => {
        const result =
          await callStructuredAgentSessionOwnerMethod<AgentSessionConsultDebateDestinationsResult>({
            target,
            sessionId,
            fence,
            method: `${METHOD}.debate.destinations`,
            fields: { leadSessionId }
          })
        return result.kind === 'done' ? result.value.destinations : []
      },
      exportDebate: async (debateId, destination, draft) =>
        (
          await call<AgentSessionConsultDebateExportResult>(
            'debate.export',
            debateExportPayload(debateId, destination, draft)
          )
        )?.reference ?? null
    }
  }, [fence, leadSessionId, sessionId, target])
  return useMemo(() => ({ served, actions }), [actions, served])
}
