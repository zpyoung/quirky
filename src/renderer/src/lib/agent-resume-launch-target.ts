import { CLIENT_PLATFORM } from '@/lib/new-workspace'
import { parseExecutionHostId } from '../../../shared/execution-host'
import type { AppState } from '@/store/types'

export type AgentResumeLaunchTargetArgs = {
  /** SSH connection owning the workspace, if any. */
  connectionId: string | null | undefined
  /** Pane/workspace execution owner. */
  executionHostId: string | null
  /** OS the SSH execution host reported; null/undefined when unknown. */
  remotePlatform?: NodeJS.Platform | null
}

function isRemoteResumeTarget(args: AgentResumeLaunchTargetArgs): boolean {
  return Boolean(args.connectionId) || parseExecutionHostId(args.executionHostId)?.kind !== 'local'
}

/** The OS an SSH execution host reported, else null. */
export function resolveSshHostReportedPlatform(
  state: Pick<AppState, 'sshConnectionStates' | 'sshStateByEnvironment'>,
  executionHostId: string | null,
  /** Paired server that owns the SSH target, when it is not this client's own connection. */
  sshOwnerEnvironmentId: string | null
): NodeJS.Platform | null {
  const host = parseExecutionHostId(executionHostId)
  if (host?.kind !== 'ssh') {
    return null
  }
  const sshState = sshOwnerEnvironmentId
    ? state.sshStateByEnvironment.get(sshOwnerEnvironmentId)?.connectionStates.get(host.targetId)
    : state.sshConnectionStates.get(host.targetId)
  return sshState?.remotePlatform ?? null
}

/** Platform a queued agent-resume command must be quoted for. */
export function resolveAgentResumeLaunchPlatform(
  args: AgentResumeLaunchTargetArgs
): NodeJS.Platform {
  if (args.remotePlatform && isRemoteResumeTarget(args)) {
    return args.remotePlatform
  }
  if (args.connectionId) {
    return 'linux'
  }
  return CLIENT_PLATFORM
}
