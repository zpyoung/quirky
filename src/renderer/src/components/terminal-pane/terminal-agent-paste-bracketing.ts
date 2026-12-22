import type { AgentStatusEntry } from '../../../../shared/agent-status-types'
import { isTuiAgent } from '../../../../shared/tui-agent-config'
import { makePaneKey } from '../../../../shared/stable-pane-id'
import type { PaneForegroundAgentEntry } from '../../store/slices/pane-foreground-agent'
import type { TerminalPasteTextOptions } from './terminal-paste-model'

/**
 * Why: xterm brackets a paste only after seeing DECSET 2004, which can be lost by
 * remote replay. Unprotected CR submits an agent's parked draft.
 *
 * Why keyed on the pane's agent and not on the mode bit itself: "we never observed
 * DECSET 2004" is not usable evidence. Measured in real ptys — zsh 5.9, fish 4.8.1 and
 * bash >= 5.1 emit `?2004h` at the prompt and `?2004l` just before exec, but macOS
 * /bin/bash 3.2, /bin/sh, bash 4.4, and any shell with bracketed paste turned off in
 * .inputrc/zle emit *nothing at all*. A deliberate opt-out is byte-identical to a bare
 * `cat`. So silence cannot be read as "nobody has an opinion".
 *
 * Agent identity disambiguates silence because a TUI agent enables bracketed paste. It only
 * decides how to encode a user-requested paste, whose ESC bytes are sanitized downstream.
 */
export function resolveProtectedMultilinePasteOptionsForPane({
  agentStatusByPaneKey,
  paneForegroundAgentByPaneKey,
  tabId,
  leafId
}: {
  agentStatusByPaneKey: Record<string, AgentStatusEntry>
  paneForegroundAgentByPaneKey: Record<string, PaneForegroundAgentEntry>
  tabId: string
  leafId: string
}): TerminalPasteTextOptions | undefined {
  let paneKey: string
  try {
    paneKey = makePaneKey(tabId, leafId)
  } catch {
    // Why: unreachable today (pane.leafId is a minted UUID), but a legacy/malformed
    // layout must degrade to the pre-fix path, not throw out of the paste handler --
    // the throw would escape before pasteTerminalClipboard's catch is attached and
    // the paste would be a silent no-op with no error surface.
    return undefined
  }
  return resolveProtectedMultilinePasteOptionsForAgentEvidence({
    foregroundAgent: paneForegroundAgentByPaneKey[paneKey]?.agent,
    entry: agentStatusByPaneKey[paneKey]
  })
}

export function resolveProtectedMultilinePasteOptionsForAgentEvidence({
  foregroundAgent,
  entry
}: {
  foregroundAgent: unknown
  entry: AgentStatusEntry | undefined
}): TerminalPasteTextOptions | undefined {
  // Why: a row rehydrated from disk across a restart describes the previous process,
  // not the shell now attached to this pane.
  const agent = isTuiAgent(foregroundAgent)
    ? foregroundAgent
    : entry?.restoredUnconfirmed !== true && isTuiAgent(entry?.agentType)
      ? entry.agentType
      : null
  return agent ? { forceBracketedPasteForMultiline: true } : undefined
}
