import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { Workstream } from '../../../../shared/fork-workstreams/workstream-types'
import type { NativeChatComposerNotice } from '../native-chat/native-chat-composer-notice'
import { workstreamForOrchestratorSession } from './workstream-activity-interleave'

/**
 * The notice above the composer while this chat's workstream has no live orchestrator, or null
 * for any other chat. The bridge has no restart call, so a stopped orchestrator gets text only.
 */
export function workstreamOrchestratorNotice(
  workstream: Workstream | null
): NativeChatComposerNotice | null {
  const state = workstream?.orchestrator.state
  if (state === 'restarting') {
    return {
      key: 'workstream-orchestrator-restarting',
      kind: 'host',
      tone: 'muted',
      text: translate(
        'components.fork-workstreams.chat.orchestratorRestarting',
        "The orchestrator's session ended and couldn't be resumed. A fresh one is starting from brief.md, plan.md, log.md and each worker's status. Workers keep running."
      )
    }
  }
  if (state === 'stopped') {
    return {
      key: 'workstream-orchestrator-stopped',
      kind: 'error',
      text: translate(
        'components.fork-workstreams.chat.orchestratorStopped',
        "The orchestrator's session ended and Quirky stopped restarting it. Workers keep running."
      )
    }
  }
  return null
}

/** The orchestrator notice for the chat session `sessionId`, when it is a workstream's orchestrator. */
export function useWorkstreamOrchestratorNotice(
  sessionId: string
): NativeChatComposerNotice | null {
  const workstream = useAppStore((state) =>
    workstreamForOrchestratorSession(state.workstreamsById, sessionId)
  )
  return workstreamOrchestratorNotice(workstream)
}
