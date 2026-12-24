import { toast } from 'sonner'
import { activateAndRevealWorkspace } from '@/lib/worktree-activation'
import { activateTabAndFocusPane } from '@/lib/activate-tab-and-focus-pane'
import { activateTerminalTabOnOwner } from '@/lib/terminal-tab-owner-activation'
import { activateStructuredAgentSessionTab } from '@/lib/structured-agent-session-tab-activation'
import { activateAiVaultStructuredSession } from '@/lib/activate-ai-vault-structured-session'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/runtime-client-target'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { openAvatarTab } from '../avatar/open-avatar-tab'
import type { DashboardRevealAgentArgs } from '../../../../shared/dashboard-snapshot'
import {
  isAvatarHomeFolderPath,
  isBotHomeFolderPath
} from '../../../../shared/avatar/avatar-home-paths'
import { structuredAgentSessionIdFromTabId } from '../../../../shared/structured-agent-session-projection'
import { parseWorkspaceKey } from '../../../../shared/workspace-scope'

function isAvatarHomeWorkspace(worktreeId: string): boolean {
  const scope = parseWorkspaceKey(worktreeId)
  if (scope?.type !== 'folder') {
    return false
  }
  const folderPath = useAppStore
    .getState()
    .folderWorkspaces.find((workspace) => workspace.id === scope.folderWorkspaceId)?.folderPath
  return isAvatarHomeFolderPath(folderPath) && !isBotHomeFolderPath(folderPath)
}

/**
 * Click-to-focus from either Agent Dashboard surface (pop-out relay or in-window drawer). Shows the
 * card's chat or terminal pane, or the avatar's own tab for the avatar's cards. Returns false only
 * when this window does not know the card's workspace.
 */
export function revealDashboardAgent(args: DashboardRevealAgentArgs): boolean {
  if (isAvatarHomeWorkspace(args.worktreeId)) {
    openAvatarTab()
    return true
  }
  const activated = activateAndRevealWorkspace(
    args.worktreeId,
    args.executionHostId ? { executionHostId: args.executionHostId } : undefined
  )
  if (activated === false) {
    return false
  }
  const target = ipcOrRuntimeTargetForHostId(args.executionHostId) ?? undefined
  if (
    activateStructuredAgentSessionTab({ worktreeId: args.worktreeId, tabId: args.tabId, target })
  ) {
    return true
  }
  const sessionId = structuredAgentSessionIdFromTabId(args.tabId)
  if (args.chat || sessionId) {
    if (sessionId) {
      void activateAiVaultStructuredSession(
        { structuredSession: { sessionId, workspaceId: args.worktreeId } },
        undefined,
        target
      )
    } else {
      toast.error(
        translate(
          'components.agentBoard.chatUnavailable',
          "This agent's chat can't be opened here."
        )
      )
    }
    return true
  }
  activateTabAndFocusPane(args.tabId, args.leafId, { flashFocusedPane: true })
  activateTerminalTabOnOwner(args.worktreeId, args.tabId, args.leafId)
  return true
}

/** Tells the person why a card click showed nothing, without closing the board. */
export function dashboardAgentWorkspaceUnavailableMessage(): string {
  return translate(
    'components.agentBoard.workspaceUnavailable',
    "This agent's workspace isn't in the sidebar, so it can't be opened from the board."
  )
}

export function notifyDashboardAgentWorkspaceUnavailable(): void {
  toast.error(dashboardAgentWorkspaceUnavailableMessage())
}
