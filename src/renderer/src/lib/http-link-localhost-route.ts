import { isLoopbackHttpUrl } from '../../../shared/localhost-worktree-labels'
import { isLoopbackBrowserUrl } from '../../../shared/loopback-browser-url'
import type { HttpLinkSourceOwner } from './http-link-routing'
import { serverForwardsWorkspacePorts, sshForwardsPorts } from './server-port-forward-support'

// Why: a remote process's loopback URL names its own host; only that host's Quirky browser reaches it,
// unless its SSH host or paired server forwards its ports here, where the system browser opens the forward.
export function isRemoteLoopbackHttpLink(
  url: string | undefined,
  sourceOwner: HttpLinkSourceOwner | undefined,
  worktreeId?: string | null
): boolean {
  return (
    ((sourceOwner?.kind === 'ssh' && !sshForwardsPorts(sourceOwner.connectionId)) ||
      (sourceOwner?.kind === 'runtime' &&
        !serverForwardsWorkspacePorts(sourceOwner.runtimeEnvironmentId, worktreeId))) &&
    url !== undefined &&
    isLoopbackHttpUrl(url)
  )
}

/** Opens a link in the system browser; an SSH host's or paired server's own localhost opens through
 *  a forward of its port, never as this computer's localhost. */
export function openOwnedSystemHttpLink(
  url: string,
  sourceOwner: HttpLinkSourceOwner | undefined,
  worktreeId: string | null | undefined,
  openSystem: (url: string) => Promise<void>
): void {
  if (
    (sourceOwner?.kind !== 'runtime' && sourceOwner?.kind !== 'ssh') ||
    !isLoopbackBrowserUrl(url)
  ) {
    void openSystem(url)
    return
  }
  // Loaded on demand: the opener reads the store, which imports link routing.
  void import('./server-port-forward-open')
    .then(({ openServerLoopbackInSystemBrowser, openSshLoopbackInSystemBrowser }) =>
      sourceOwner.kind === 'ssh'
        ? openSshLoopbackInSystemBrowser(url, sourceOwner.connectionId)
        : openServerLoopbackInSystemBrowser(url, sourceOwner.runtimeEnvironmentId, worktreeId)
    )
    .catch((error: unknown) => console.error('Failed to open the server port:', error))
}
