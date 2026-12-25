import { toast } from 'sonner'
import { goToNeedsYouSource } from '@/components/needs-you/needs-you-navigation'
import { openNeedsYouTab } from '@/components/needs-you/open-needs-you-tab'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { selectNeedsYouView } from '@/store/slices/needs-you/needs-you-view'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host'
import type { ProjectActivityWindowTarget } from '../../../shared/plugins/project-activity'
import { revealTerminalPane } from './reveal-terminal-pane'
import {
  activateStructuredAgentSessionTab,
  findStructuredAgentSessionTab
} from './structured-agent-session-tab-activation'
import { activateAndRevealWorkspace } from './worktree-activation'

const LOCAL_TARGET = { kind: 'local' } as const

/** Goes where the question was asked, which only its Needs you entry knows. */
function openDecision(itemId: string): boolean {
  const { waiting, held } = selectNeedsYouView(useAppStore.getState())
  const entry = [...waiting, ...held].find(
    ({ item, host }) => item.id === itemId && host.hostKey === LOCAL_EXECUTION_HOST_ID
  )
  if (!entry) {
    return false
  }
  if (!goToNeedsYouSource(entry)) {
    // An approval from a plugin such as Pipelines is only answered in the list itself.
    openNeedsYouTab()
  }
  return true
}

function openSession({
  workspaceId,
  surface
}: Extract<ProjectActivityWindowTarget, { kind: 'session' }>): boolean {
  if (surface?.kind === 'terminal') {
    const { tabId, leafId } = surface
    return revealTerminalPane({ worktreeId: workspaceId, tabId, leafId, executionHostId: null })
  }
  const tab =
    surface &&
    findStructuredAgentSessionTab(useAppStore.getState().unifiedTabsByWorktree, {
      workspaceId,
      sessionId: surface.sessionId,
      target: LOCAL_TARGET
    })
  const opened =
    activateAndRevealWorkspace(workspaceId, {
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      ...(tab ? { providesInitialSurface: true } : {})
    }) !== false
  return tab
    ? opened &&
        activateStructuredAgentSessionTab({
          worktreeId: workspaceId,
          tabId: tab.id,
          target: LOCAL_TARGET
        })
    : opened
}

/** Shows a session or a pending decision that a plugin listed. Its host has checked it. */
export function openProjectActivity(target: ProjectActivityWindowTarget): void {
  const opened = target.kind === 'decision' ? openDecision(target.itemId) : openSession(target)
  if (!opened) {
    toast.error(
      target.kind === 'decision'
        ? translate(
            'plugins.activity.decisionGone',
            "Couldn't open this decision. It may have been answered already."
          )
        : translate(
            'plugins.activity.sessionGone',
            "Couldn't open this session. Its workspace may be gone."
          )
    )
  }
}
