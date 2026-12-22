import { remoteExecutionPlatform, type AgentLaunchRuntime } from '../../shared/agent-launch-runtime'
import type { AgentStartupShell } from '../../shared/tui-agent-startup-shell'
import type { Repo } from '../../shared/repo-types'
import { getRepoSshConnectionId } from '../../shared/execution-host'
import { resolveLocalPtyOptions } from '../local-project-runtime-resolution'
import type { RuntimeStore } from './runtime-store-contract'
import type { TerminalWorkspaceLaunchScope } from './runtime-legacy-worker-terminal-recovery-types'

type AgentLaunchRuntimeStore = Pick<RuntimeStore, 'getSettings'>

/** The platform an agent in this workspace is quoted for. */
export function agentLaunchPlatformForScope(
  scope: Pick<TerminalWorkspaceLaunchScope, 'connectionId'>
): NodeJS.Platform {
  return scope.connectionId ? remoteExecutionPlatform() : process.platform
}

/** The one runtime fact for an agent launched into this workspace. */
export function resolveAgentLaunchRuntime(
  store: AgentLaunchRuntimeStore,
  scope: TerminalWorkspaceLaunchScope,
  requestedShellOverride: string | undefined
): AgentLaunchRuntime {
  return {
    platform: agentLaunchPlatformForScope(scope),
    pty: scope.connectionId
      ? { shellOverride: undefined }
      : resolveLocalPtyOptions(store.getSettings(), requestedShellOverride)
  }
}

/** A new worktree of this repo, before it exists: it lands on the repo's own filesystem. */
export function newWorktreeLaunchScope(repo: Repo): TerminalWorkspaceLaunchScope {
  const connectionId = getRepoSshConnectionId(repo)
  return {
    id: repo.id,
    path: repo.path,
    connectionId,
    repo,
    folderWorkspace: null
  }
}

/** The fact for a startup agent, planned before its terminal is created. */
export function resolveStartupAgentLaunchRuntime(
  store: AgentLaunchRuntimeStore,
  scope: TerminalWorkspaceLaunchScope
): {
  platform: NodeJS.Platform
  shell: AgentStartupShell
  launchRuntime: AgentLaunchRuntime
} {
  const launchRuntime = resolveAgentLaunchRuntime(store, scope, undefined)
  return { platform: launchRuntime.platform, shell: 'posix', launchRuntime }
}
