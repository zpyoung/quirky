import { openOwnedHttpLink, type HttpLinkSourceOwner } from '@/lib/http-link-routing'
import { getLocalClientCreationActionPolicy } from '@/lib/client-creation-action-policy'
import {
  canOpenWorkspaceBrowserTabOnRuntime,
  canOpenWorkspaceBrowserTabOnSsh
} from '@/lib/workspace-browser-tab-open'
import type { AppState } from '@/store/types'

/**
 * Opens a Markdown link to an http(s) URL where the Link routing setting says. A source whose
 * workspace cannot host a Quirky browser tab falls back to the system browser.
 */
export function openMarkdownExternalUrl(
  url: string,
  {
    state,
    worktreeId,
    sourceOwner,
    destination,
    modifierHeld
  }: {
    state: AppState
    worktreeId: string | null
    sourceOwner: HttpLinkSourceOwner
    destination?: 'system'
    modifierHeld?: boolean
  }
): void {
  if (sourceOwner.kind === 'unknown') {
    return
  }
  if (destination === 'system' || !worktreeId) {
    openOwnedHttpLink(url, { worktreeId, sourceOwner, forceSystemBrowser: true })
    return
  }
  const canOpenOwnedBrowser =
    sourceOwner.kind === 'runtime'
      ? canOpenWorkspaceBrowserTabOnRuntime(state, worktreeId, sourceOwner.runtimeEnvironmentId)
      : sourceOwner.kind === 'ssh'
        ? canOpenWorkspaceBrowserTabOnSsh(state, worktreeId, sourceOwner.connectionId)
        : getLocalClientCreationActionPolicy(worktreeId)['managed-browser'].state === 'enabled'
  if (!canOpenOwnedBrowser) {
    openOwnedHttpLink(url, { worktreeId, sourceOwner, forceSystemBrowser: true })
    return
  }
  openOwnedHttpLink(url, {
    allowRemoteInApp: true,
    worktreeId,
    sourceOwner,
    ...(modifierHeld ? { modifierHeld: true } : {})
  })
}
