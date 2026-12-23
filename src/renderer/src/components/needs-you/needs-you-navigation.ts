import { revealTerminalPane } from '@/lib/reveal-terminal-pane'
import { activateAndRevealWorkspace } from '@/lib/worktree-activation'
import { useAppStore } from '@/store'
import { parsePaneKey } from '../../../../shared/stable-pane-id'
import { PLUGIN_CONSENT_SOURCE_KIND } from '../../../../shared/avatar/avatar-hold-keys'
import { usePluginApprovalRequest } from '../settings/plugin-approval-request'
import type { NeedsYouEntry } from '@/store/slices/needs-you/needs-you-view'
import { isRemoteEntry } from './needs-you-presentation'

function openWorktree(entry: NeedsYouEntry, worktreeId: string): boolean {
  return (
    activateAndRevealWorkspace(
      worktreeId,
      isRemoteEntry(entry) ? { executionHostId: entry.host.hostKey } : undefined
    ) !== false
  )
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
      if (worktreeId !== null && openWorktree(entry, worktreeId)) {
        store.setRightSidebarTab('checks')
        store.setRightSidebarOpen(true)
        return true
      }
      return false
    case 'loop-needs-you':
    case 'loop-paused':
    case 'loop-cap':
    case 'ask':
    case 'failed':
    case 'finished':
    case 'reopened':
    case 'permission':
    case 'chat-prompt':
    case 'approval':
    case 'agent-finished':
      break
  }
  if (openPane(entry, worktreeId)) {
    return true
  }
  return worktreeId !== null && openWorktree(entry, worktreeId)
}
