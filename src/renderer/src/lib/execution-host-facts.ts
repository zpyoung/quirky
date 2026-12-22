import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  type ParsedExecutionHost
} from '../../../shared/execution-host'
import { lastVerifiedRuntimeStatus } from '../../../shared/runtime-host-status'
import type { AppState } from '@/store/types'
import { getConnectionIdFromState } from './connection-owner-resolution'
import { CLIENT_PLATFORM } from './new-workspace'
import {
  getExecutionHostIdForWorktree,
  runtimeEnvironmentIdWithLegacyFallbackUnlessTwin
} from './worktree-runtime-owner'

/**
 * The OS of the machine an agent runs on. `withheld` means no host has reported it; a launch must
 * stop there, because the client's or the endpoint's OS would quote the command for the wrong shell.
 */
export type ExecutionHostPlatformFact =
  | { kind: 'known'; platform: NodeJS.Platform; hostKind: ParsedExecutionHost['kind'] }
  | { kind: 'withheld'; reason: string }

type HostFactsState = Pick<
  AppState,
  'sshConnectionStates' | 'sshStateByEnvironment' | 'runtimeStatusByEnvironmentId'
>

type WorktreeHostFactsState = HostFactsState &
  Pick<
    AppState,
    | 'activeRepoId'
    | 'activeWorktreeId'
    | 'detectedWorktreesByRepo'
    | 'folderWorkspaces'
    | 'projectGroups'
    | 'projects'
    | 'repos'
    | 'settings'
    | 'worktreesByRepo'
  >

const SSH_PLATFORM_WITHHELD =
  'The SSH host has not reported its operating system yet. Connect to it and try again.'
const RUNTIME_PLATFORM_WITHHELD =
  'The Quirky server has not reported its operating system yet. Reconnect to it and try again.'
const RUNTIME_PLATFORM_UPDATE =
  'This Quirky server does not report its operating system. Update the server to launch agents on it.'
const HOST_UNRESOLVED_WITHHELD = 'Quirky cannot tell which host owns this workspace yet.'

function resolveHostPlatform(
  state: HostFactsState,
  args: {
    host: ParsedExecutionHost | null
    /** SSH target reached through a runtime host (`runtime:E` + target T). */
    nestedSshTargetId: string | null
    /** Runtime host owning an `ssh:T` workspace, when it is nested rather than direct. */
    sshOwnerEnvironmentId: string | null
  }
): ExecutionHostPlatformFact {
  const { host } = args
  if (!host) {
    return { kind: 'withheld', reason: HOST_UNRESOLVED_WITHHELD }
  }
  if (host.kind === 'local') {
    return { kind: 'known', platform: CLIENT_PLATFORM, hostKind: 'local' }
  }
  const sshTargetId = host.kind === 'ssh' ? host.targetId : args.nestedSshTargetId
  if (sshTargetId) {
    const ownerEnvironmentId =
      host.kind === 'runtime' ? host.environmentId : args.sshOwnerEnvironmentId
    const sshState = ownerEnvironmentId
      ? state.sshStateByEnvironment.get(ownerEnvironmentId)?.connectionStates.get(sshTargetId)
      : state.sshConnectionStates.get(sshTargetId)
    return sshState?.remotePlatform
      ? { kind: 'known', platform: sshState.remotePlatform, hostKind: 'ssh' }
      : { kind: 'withheld', reason: SSH_PLATFORM_WITHHELD }
  }
  if (host.kind !== 'runtime') {
    return { kind: 'withheld', reason: HOST_UNRESOLVED_WITHHELD }
  }
  const status = lastVerifiedRuntimeStatus(
    state.runtimeStatusByEnvironmentId.get(host.environmentId)
  )
  const hostPlatform = status?.hostPlatform
  if (!hostPlatform) {
    const reason = status ? RUNTIME_PLATFORM_UPDATE : RUNTIME_PLATFORM_WITHHELD
    return { kind: 'withheld', reason }
  }
  return { kind: 'known', platform: hostPlatform, hostKind: 'runtime' }
}

/** Platform of the host that runs agents for a repo's workspaces, read from the repo row's owner. */
export function resolveRepoExecutionHostPlatform(
  state: HostFactsState,
  repo: { connectionId?: string | null; executionHostId?: string | null }
): ExecutionHostPlatformFact {
  const host = parseExecutionHostId(getRepoExecutionHostId(repo))
  return resolveHostPlatform(state, {
    host,
    nestedSshTargetId: host?.kind === 'runtime' ? repo.connectionId?.trim() || null : null,
    sshOwnerEnvironmentId: null
  })
}

/** Platform of the host that runs agents for a worktree or folder workspace. */
export function resolveWorktreeExecutionHostPlatform(
  state: WorktreeHostFactsState,
  worktreeId: string
): ExecutionHostPlatformFact {
  // Why the routing default: an owner-less row launches where routing sends it, so read that host.
  const host = parseExecutionHostId(getExecutionHostIdForWorktree(state, worktreeId))
  return resolveHostPlatform(state, {
    host,
    nestedSshTargetId:
      host?.kind === 'runtime' ? (getConnectionIdFromState(state, worktreeId) ?? null) : null,
    sshOwnerEnvironmentId:
      host?.kind === 'ssh'
        ? runtimeEnvironmentIdWithLegacyFallbackUnlessTwin(state, worktreeId)
        : null
  })
}

export type KnownExecutionHostPlatform = Extract<ExecutionHostPlatformFact, { kind: 'known' }>

/** A caller's platform only refines a local launch; a remote host's own OS wins. */
export function refineLocalLaunchPlatform(
  fact: KnownExecutionHostPlatform,
  callerPlatform: NodeJS.Platform | undefined
): KnownExecutionHostPlatform {
  return fact.hostKind === 'local' && callerPlatform ? { ...fact, platform: callerPlatform } : fact
}

/**
 * Preflight platform for a worktree's agent launch: the worktree's own host when its row names
 * one, else its repo's owner. `undefined` when withheld: the launch itself resolves the host and
 * tells the user why it stopped.
 */
export function resolveRepoWorktreeLaunchPlatform(
  state: WorktreeHostFactsState,
  repo: { connectionId?: string | null; executionHostId?: string | null },
  worktree: {
    id: string
    hostId?: string | null
    runtimeOwnerEnvironmentId?: string | null
  }
): NodeJS.Platform | undefined {
  const repoHost = parseExecutionHostId(getRepoExecutionHostId(repo))
  const ownHost = parseExecutionHostId(worktree.hostId)
  // Why: a per-worktree host (e.g. a local checkout of a server project) outranks the repo's.
  const host = ownHost && ownHost.id !== repoHost?.id ? ownHost : repoHost
  const serverOwner =
    worktree.runtimeOwnerEnvironmentId?.trim() ||
    (repoHost?.kind === 'runtime' ? repoHost.environmentId : null)
  const fact = resolveHostPlatform(state, {
    host,
    nestedSshTargetId:
      host?.kind === 'runtime' && host === repoHost ? repo.connectionId?.trim() || null : null,
    // Why: a server-projected SSH worktree is reached through that server's own connection.
    sshOwnerEnvironmentId: host?.kind === 'ssh' ? serverOwner : null
  })
  return fact.kind === 'known' ? fact.platform : undefined
}

export function requireExecutionHostPlatform(fact: ExecutionHostPlatformFact): NodeJS.Platform {
  if (fact.kind === 'withheld') {
    throw new Error(fact.reason)
  }
  return fact.platform
}
