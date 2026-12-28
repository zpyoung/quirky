import type { AutomationPrecheck } from '../../../../shared/automations-types'
import type { Worktree } from '../../../../shared/worktree/types'
import {
  hasExtraAgentArgs,
  parseExtraAgentArgs
} from '../../../../shared/automation-extra-agent-args'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import { isTuiAgent } from '../../../../shared/tui-agent-config'
import type { AutomationDraft } from './AutomationEditorDialog'

export const AUTOMATION_DEFAULT_TIME = '09:00'

export function getDefaultWorktree(worktrees: readonly Worktree[]): Worktree | null {
  return worktrees.find((worktree) => worktree.isMainWorktree) ?? worktrees[0] ?? null
}

export function formatTimeInput(hour: number, minute: number): string {
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

export function parseDraftTime(time: string): { hour: number; minute: number } {
  const [rawHour, rawMinute] = time.split(':').map((part) => Number(part))
  return {
    hour: Number.isInteger(rawHour) && rawHour >= 0 && rawHour <= 23 ? rawHour : 9,
    minute: Number.isInteger(rawMinute) && rawMinute >= 0 && rawMinute <= 59 ? rawMinute : 0
  }
}

export function buildDraftPrecheck(draft: AutomationDraft): AutomationPrecheck | null {
  const command = draft.precheckCommand.trim()
  if (!command) {
    return null
  }
  const rawTimeout = Number(draft.precheckTimeoutSeconds)
  return {
    command,
    timeoutSeconds: Number.isFinite(rawTimeout) ? rawTimeout : 60
  }
}

export function getAgentLabel(agentId: string): string {
  return structuredAgentLabel(agentId)
}

/** The field's error, or null when the draft's extras can be saved. */
export function getDraftExtraAgentArgsError(
  draft: Pick<AutomationDraft, 'agentId' | 'extraAgentArgs'>
): string | null {
  if (!hasExtraAgentArgs(draft.extraAgentArgs)) {
    return null
  }
  // Extras are terminal CLI arguments; a Pi-Bolt structured chat takes none.
  const agentId = draft.agentId
  if (!isTuiAgent(agentId)) {
    return "Extra arguments aren't supported for this agent yet."
  }
  const parsed = parseExtraAgentArgs({
    agent: agentId,
    extraAgentArgs: draft.extraAgentArgs
  })
  return parsed.ok ? null : parsed.error
}

/** Reuse can't carry extras; the field offers a switch instead of flipping it silently. */
export function draftExtraAgentArgsNeedFreshSession(
  draft: Pick<AutomationDraft, 'extraAgentArgs' | 'reuseSession' | 'workspaceMode'>
): boolean {
  return (
    hasExtraAgentArgs(draft.extraAgentArgs) &&
    draft.workspaceMode === 'existing' &&
    draft.reuseSession
  )
}
