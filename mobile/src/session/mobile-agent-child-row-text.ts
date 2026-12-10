// The phone's words for one child row: the shared row model decides what it says (name, detail,
// lead order); this only puts each detail kind into English, as desktop's agent rows phrase it.

import {
  agentChildRowDetailText,
  agentChildRowLeadTrail,
  agentChildRowName
} from '../../../src/shared/agent-child-row-lead-trail'
import type { AgentChildRowModel } from '../../../src/shared/agent-child-row-model'
import type { AgentChildDisplayState } from '../../../src/shared/agent-status-child-work-display'
import { sayBackgroundTaskEnglish } from '../../../src/shared/background-task-copy'
import { agentStateLabel } from '../worktree/agent-row-display'

// Mobile's agent-row words for every state they cover; only child rows reach `unverifiable`.
export function mobileAgentChildStateLabel(state: AgentChildDisplayState): string {
  return state === 'unverifiable' ? 'No recent update' : agentStateLabel(state)
}

const MOBILE_AGENT_CHILD_ROW_COPY = {
  stateLabel: mobileAgentChildStateLabel,
  ended: () => 'Ended',
  sayBackgroundTask: sayBackgroundTaskEnglish
}

export function mobileAgentChildRowName(row: AgentChildRowModel): string {
  return agentChildRowName(row, mobileAgentChildStateLabel)
}

export function mobileAgentChildRowText(
  row: AgentChildRowModel,
  now: number
): { lead: string; trail: string } {
  return agentChildRowLeadTrail(
    row,
    mobileAgentChildRowName(row),
    agentChildRowDetailText(row, now, MOBILE_AGENT_CHILD_ROW_COPY)
  )
}
