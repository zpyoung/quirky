import type { PluginInvocation } from '../../shared/plugins/plugin-host-protocol'

const RELATED_PROJECT_READ_METHODS = new Set([
  'workspaces.inspect',
  'sessions.inspect',
  'sessions.list',
  'repositoryReviews.inspect'
])

/** Related-project grants authorize observations only, never launches, writes or delegated requests. */
export function permitsRelatedProjectRead(
  caller: PluginInvocation,
  method: string,
  projectKey: string
): boolean {
  return (
    RELATED_PROJECT_READ_METHODS.has(method) &&
    (caller.readProjectKeys?.includes(projectKey) ?? false)
  )
}
