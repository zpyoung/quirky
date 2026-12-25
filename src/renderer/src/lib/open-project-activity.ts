import { toast } from 'sonner'
import { goToNeedsYouSource } from '@/components/needs-you/needs-you-navigation'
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

/** The Needs you entry is the only thing that knows which surface can answer it. */
function openDecision(itemId: string): boolean {
  const { waiting, held } = selectNeedsYouView(useAppStore.getState())
  const entry = [...waiting, ...held].find(
    ({ item, host }) => item.id === itemId && host.hostKey === LOCAL_EXECUTION_HOST_ID
  )
  return entry !== undefined && goToNeedsYouSource(entry)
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
