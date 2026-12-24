import { revealTerminalPane } from '@/lib/reveal-terminal-pane'
import { getWorkItemRepo } from '@/lib/work-item-repo-row'
import {
  activateStructuredAgentSessionTab,
  findStructuredAgentSessionTab
} from '@/lib/structured-agent-session-tab-activation'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/runtime-client-target'
import { parseGitHubIssueOrPRLink } from '../../../../shared/github/links'
import { activateAndRevealWorkspace } from '@/lib/worktree-activation'
import { ensurePluginTab } from '@/lib/ensure-plugin-tab'
import { navigatePluginPanel } from '@/lib/plugin-panel-navigation'
import { useAppStore } from '@/store'
import { usePluginPanelsStore } from '@/store/plugin-panels'
import { parsePaneKey } from '../../../../shared/stable-pane-id'
import {
  PLUGIN_CONSENT_SOURCE_KIND,
  parseHoldKey
} from '../../../../shared/avatar/avatar-hold-keys'
import { usePluginApprovalRequest } from '../settings/plugin-approval-request'
import type { NeedsYouEntry } from '@/store/slices/needs-you/needs-you-view'
import { isRemoteEntry } from './needs-you-presentation'

function openWorktree(
  entry: NeedsYouEntry,
  worktreeId: string,
  providesInitialSurface = false
): boolean {
  return (
    activateAndRevealWorkspace(worktreeId, {
      executionHostId: entry.host.hostKey,
      ...(providesInitialSurface ? { providesInitialSurface: true } : {})
    }) !== false
  )
}

function openChat(entry: NeedsYouEntry, worktreeId: string | null): boolean {
  if (worktreeId === null) {
    return false
  }
  const target = runtimeTargetForOwnerEnvironment(entry.host.environmentId)
  const tab = findStructuredAgentSessionTab(useAppStore.getState().unifiedTabsByWorktree, {
    workspaceId: worktreeId,
    sessionId: entry.item.source.id,
    target
  })
  if (!tab) {
    return openWorktree(entry, worktreeId)
  }
  if (!openWorktree(entry, worktreeId, true)) {
    return false
  }
  return activateStructuredAgentSessionTab({ worktreeId, tabId: tab.id, target })
}

function openPullRequest(entry: NeedsYouEntry): boolean {
  const { item } = entry
  const lines = item.context?.trim().split('\n') ?? []
  const url = lines.pop() ?? ''
  const link = parseGitHubIssueOrPRLink(url)
  const repoId = item.source.repoId
  if (!repoId || link?.type !== 'pr' || String(link.number) !== item.source.id) {
    return false
  }
  const store = useAppStore.getState()
  if (!getWorkItemRepo(store.repos, { repoId, repoHostId: entry.host.hostKey })) {
    return false
  }
  store.openTaskPage({
    taskSource: 'github',
    preselectedRepoId: repoId,
    openGitHubInitialTab: item.kind === 'ci-failing' ? 'checks' : 'conversation',
    openGitHubWorkItem: {
      id: url,
      type: 'pr',
      number: link.number,
      title: lines[0]?.trim() || item.title || item.originalText,
      state: item.kind === 'pr-merged' ? 'merged' : 'open',
      url,
      labels: [],
      updatedAt: new Date(item.updatedAt).toISOString(),
      author: null,
      repoId,
      repoHostId: entry.host.hostKey
    }
  })
  return true
}

const WORKSTREAMS_PLUGIN_KEY = 'quirky.workstreams'
const WORKSTREAMS_WORKSPACE_SLOT = 'workstreams-workspace'

/**
 * Opens the Workstreams page in the active workspace, as Plugins does, on the workstream that
 * asked the question when its hold key names one; false when the page can't open.
 */
function openWorkstreams(entry: NeedsYouEntry): boolean {
  if (isRemoteEntry(entry)) {
    return false
  }
  const plugin = usePluginPanelsStore
    .getState()
    .plugins.find((candidate) => candidate.pluginKey === WORKSTREAMS_PLUGIN_KEY)
  const panel = plugin?.panels.find((candidate) => candidate.location === 'main')
  const store = useAppStore.getState()
  if (
    !plugin?.generation ||
    plugin.needsReconsent ||
    !['idle', 'running', 'restarting'].includes(plugin.status) ||
    !panel ||
    !store.activeWorktreeId
  ) {
    return false
  }
  const tabId = ensurePluginTab(store.activeWorktreeId, panel.tabKey)
  store.setActiveView('terminal')
  const key = parseHoldKey(entry.item.holdKey)
  if (key?.kind === 'plugin-approval' && key.pluginKey === WORKSTREAMS_PLUGIN_KEY) {
    navigatePluginPanel(
      { tabId, generation: plugin.generation },
      {
        slotId: WORKSTREAMS_WORKSPACE_SLOT,
        projectKey: key.projectKey,
        resourceId: key.correlationId
      }
    )
  }
  return true
}

function openPane(entry: NeedsYouEntry, worktreeId: string | null): boolean {
  const paneKey = entry.item.origin?.paneKey
  const pane = paneKey ? parsePaneKey(paneKey) : null
  if (worktreeId === null || pane === null) {
    return false
  }
  return revealTerminalPane({
    worktreeId,
    tabId: pane.tabId,
    leafId: pane.leafId,
    executionHostId: isRemoteEntry(entry) ? entry.host.hostKey : null
  })
}

/**
 * Takes you to where an item came from: its workstream, watcher, pane or worktree. Returns false
 * when this window cannot show it, such as a worktree that no longer exists.
 */
export function goToNeedsYouSource(entry: NeedsYouEntry): boolean {
  const { item } = entry
  const store = useAppStore.getState()
  const worktreeId = item.origin?.worktreeId ?? item.source.worktreeId ?? null
  if (item.source.kind === 'agent-session') {
    return openChat(entry, worktreeId)
  }
  const local = !isRemoteEntry(entry)
  if (item.source.kind === PLUGIN_CONSENT_SOURCE_KIND) {
    if (!local) {
      return false
    }
    usePluginApprovalRequest.setState({ consentPluginKey: item.source.id })
    store.openSettingsTarget({ pane: 'plugins', repoId: null })
    return true
  }
  switch (item.kind) {
    case 'workstream-decision':
    case 'workstream-escalation':
      if (openWorkstreams(entry)) {
        return true
      }
      break
    case 'heimdall-approval':
    case 'heimdall-escalation':
      if (local) {
        store.openHeimdallPage()
        return true
      }
      break
    case 'ci-failing':
    case 'pr-ready':
    case 'pr-merged':
      if (openPullRequest(entry)) {
        return true
      }
      if (worktreeId !== null && openWorktree(entry, worktreeId)) {
        store.setRightSidebarTab('checks')
        store.setRightSidebarOpen(true)
        return true
      }
      return false
    case 'chat-prompt':
      return openChat(entry, worktreeId)
    case 'loop-needs-you':
    case 'loop-paused':
    case 'loop-cap':
    case 'ask':
    case 'failed':
    case 'finished':
    case 'reopened':
    case 'permission':
    case 'approval':
    case 'agent-finished':
      break
  }
  if (openPane(entry, worktreeId)) {
    return true
  }
  return worktreeId !== null && openWorktree(entry, worktreeId)
}
