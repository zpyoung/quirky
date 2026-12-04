import { useCallback, useMemo } from 'react'
import { toast } from 'sonner'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session-journal-types'
import type { AgentJournalDebateRoundItem } from '../../../../../shared/consult/consult-journal-items'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { isTuiAgent } from '../../../../../shared/tui-agent-config'
import { translate } from '@/i18n/i18n'
import { openStructuredAgentSessionProvisionalTab } from '@/lib/structured-agent-session-launch-surface'
import { callStructuredAgentSession } from '@/runtime/structured-agent-session-client'
import { executionHostIdForStructuredTarget } from '@/runtime/structured-agent-session-owner'
import type { ConsultTurnEnv } from '../turn/chat-turn-env'
import { debateDecisionDraft } from './debate-decision-draft'
import type { ConsultController } from './use-consult'

type RevealReply = { ok?: boolean }

/**
 * What the lead chat's transcript needs to act on its consults: the calls, opening a peer's session
 * in a tab beside this one, and the Save as decision prefill. Undefined where the host serves no
 * consults, which leaves every consult row as history.
 */
export function useConsultTurnEnv(args: {
  consult: ConsultController
  target: RuntimeClientTarget
  journalItems: readonly AgentJournalRenderItem[]
  /** The workspace that owns the chat; a peer's tab opens there. */
  worktreeId: string | null
  tabId: string
  /** The chat's name as its tab shows it, which a peer's tab title says it serves. */
  chatLabel: string
  leadLabel: string
}): ConsultTurnEnv | undefined {
  const { consult, target, journalItems, worktreeId, tabId, chatLabel, leadLabel } = args
  const openPeerSession = useCallback(
    (peerSessionId: string, peer: { name: string; agent: string }) => {
      if (worktreeId === null || !isTuiAgent(peer.agent)) {
        return
      }
      const agent = peer.agent
      void callStructuredAgentSession<RevealReply>(target, 'agentSession.reveal', {
        sessionId: peerSessionId
      })
        .then((reply) => {
          if (reply?.ok !== true) {
            throw new Error('not revealed')
          }
          openStructuredAgentSessionProvisionalTab({
            worktreeId,
            executionHostId: executionHostIdForStructuredTarget(target),
            sessionId: peerSessionId,
            agent,
            afterTabId: tabId,
            label: translate(
              'components.chat.consult.peerTabLabel',
              '{{peer}} (peer of {{chat}})',
              { peer: peer.name, chat: chatLabel }
            )
          })
        })
        .catch(() => {
          toast.error(
            translate(
              'components.chat.consult.openSessionFailed',
              "Couldn't open {{peer}}'s session.",
              { peer: peer.name }
            )
          )
        })
    },
    [chatLabel, tabId, target, worktreeId]
  )
  const decisionDraftFor = useCallback(
    (round: AgentJournalDebateRoundItem) => debateDecisionDraft(round, journalItems, leadLabel),
    [journalItems, leadLabel]
  )
  return useMemo(
    () =>
      consult.served ? { actions: consult.actions, openPeerSession, decisionDraftFor } : undefined,
    [consult.actions, consult.served, decisionDraftFor, openPeerSession]
  )
}
