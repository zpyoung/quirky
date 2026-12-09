import { isLoopbackHttpUrl } from '../../../shared/localhost-worktree-labels'
import type { HttpLinkSourceOwner } from './http-link-routing'

// Why: a remote process's loopback URL names its own host; only that host's Quirky browser reaches it.
export function isRemoteLoopbackHttpLink(
  url: string | undefined,
  sourceOwner: HttpLinkSourceOwner | undefined
): boolean {
  return (
    (sourceOwner?.kind === 'runtime' || sourceOwner?.kind === 'ssh') &&
    url !== undefined &&
    isLoopbackHttpUrl(url)
  )
}
