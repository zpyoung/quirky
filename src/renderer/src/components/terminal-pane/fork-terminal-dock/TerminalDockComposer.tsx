import { useCallback, useMemo, type Ref } from 'react'
import { useAppStore } from '../../../store'
import type { AgentType } from '../../../../../shared/agent-status-types'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import { Composer } from '../../chat/composer/Composer'
import type {
  ComposerHandle,
  ComposerSubmit,
  ComposerWorkspace
} from '../../chat/composer/composer-types'
import type { NativeChatResolvedTarget } from '../../native-chat/native-chat-composer-target'
import { useNativeChatInteractiveSend } from '../../native-chat/use-native-chat-interactive-send'
import { isTerminalInputQuarantined } from '../terminal-input-quarantine'
import { submitToTerminalAgent } from './terminal-dock-submit'
import { useTerminalInputQuarantined } from './use-terminal-input-quarantined'
import { usePtySwapDraftHold } from './use-pty-swap-draft-hold'
import { resolveCliChatResumeSource } from '../../tab-bar/cli-chat-resume-source'
import {
  attestCliChatResumeDraft,
  invalidateCliChatResumeDraft
} from '../../tab-bar/cli-chat-resume-draft'

export type TerminalDockComposerProps = {
  ref: Ref<ComposerHandle>
  terminalTabId: string
  paneKey: string
  targetPtyId: string | null
  agent: AgentType
  /** False greys the composer out: the terminal can't take input right now. */
  canSend: boolean
}

/**
 * The composer under an agent terminal. It types straight into the agent's PTY, with the same
 * editor, attachments and IME handling as the chat, and holds sends while the terminal's input is
 * quarantined after a re-attach, and once for a draft written before the pane's PTY was swapped.
 */
export function TerminalDockComposer({
  ref,
  terminalTabId,
  paneKey,
  targetPtyId,
  agent,
  canSend
}: TerminalDockComposerProps): React.JSX.Element {
  const working = useAppStore((state) => state.agentStatusByPaneKey[paneKey]?.state === 'working')
  const quarantined = useTerminalInputQuarantined(terminalTabId)
  const interactiveSend = useNativeChatInteractiveSend(terminalTabId, paneKey, targetPtyId, agent)
  const holdSendAfterPtySwap = usePtySwapDraftHold(paneKey, targetPtyId)
  const resolveTarget = useCallback((): NativeChatResolvedTarget | null => {
    if (!targetPtyId || isTerminalInputQuarantined(terminalTabId)) {
      return null
    }
    return { terminalTabId, ptyId: targetPtyId }
  }, [targetPtyId, terminalTabId])
  const workspace = useMemo<ComposerWorkspace>(
    () => ({ paneKey, terminalTabId, agent, targetPtyId, resolveTarget }),
    [agent, paneKey, resolveTarget, targetPtyId, terminalTabId]
  )
  const onSubmit: ComposerSubmit = (text, attachments) => {
    const target = resolveTarget()
    if (target && holdSendAfterPtySwap()) {
      return false
    }
    if (target) {
      invalidateCliChatResumeDraft(paneKey)
    }
    return submitToTerminalAgent({ agent, target, text, attachments })
  }

  return (
    <Composer
      ref={ref}
      mode="terminal"
      onSubmit={onSubmit}
      draftScopeKey={paneKey}
      onUnsentTextEdit={() => {
        const state = useAppStore.getState()
        const worktreeId = state.agentStatusByPaneKey[paneKey]?.worktreeId
        if (!worktreeId || !targetPtyId || quarantined) {
          return
        }
        const source = resolveCliChatResumeSource(state, {
          tab: { id: terminalTabId, worktreeId },
          paneKey
        })
        if (source?.ptyId === targetPtyId && source.agent === agent) {
          attestCliChatResumeDraft(source)
        }
      }}
      disabled={!canSend || targetPtyId === null}
      quarantined={quarantined}
      working={working}
      canStop={working}
      onStop={interactiveSend.cancel}
      workspace={workspace}
      agentLabel={structuredAgentLabel(agent)}
    />
  )
}
