import type { AppState } from '@/store/types'
import { defaultScopeHost } from './default-creation-host'
import { getActiveWorkspaceOwnerTarget } from './resolved-worktree-execution-host'
import { getEnvironmentRuntimeContextKey } from './provider-runtime-context'
import type { LocalPreflightContext } from './local-preflight-context-key'

export { localPreflightContextKey, type LocalPreflightContext } from './local-preflight-context-key'

export function getLocalPreflightContext(state: AppState): LocalPreflightContext {
  // Why: forge CLIs are checked on the focused workspace's owner, else the default scope host.
  const host = getActiveWorkspaceOwnerTarget(state) ?? defaultScopeHost(state.settings)
  if (host.kind === 'environment') {
    return { runtimeContextKey: getEnvironmentRuntimeContextKey(host.environmentId) }
  }
  return undefined
}
