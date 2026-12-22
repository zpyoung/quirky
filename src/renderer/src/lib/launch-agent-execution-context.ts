import { toast } from 'sonner'
import { launchHostIsRemote } from '../../../shared/agent-launch-remote'
import { getConnectionIdFromState } from '@/lib/connection-context'
import {
  refineLocalLaunchPlatform,
  resolveWorktreeExecutionHostPlatform
} from '@/lib/execution-host-facts'
import type { useAppStore } from '@/store'

/** Where a new-tab agent launch runs, and the quoting rules that follow from it. */
export type AgentLaunchExecutionContext = {
  /** `undefined` means rival host rows disagree, which is not evidence of a remote. */
  worktreeSshConnectionId: string | null | undefined
  resolvedLaunchPlatform: NodeJS.Platform
  isRemote: boolean
}

type AppStoreState = ReturnType<typeof useAppStore.getState>

export type AgentLaunchExecutionContextPeek =
  | { kind: 'resolved'; context: AgentLaunchExecutionContext }
  | { kind: 'withheld'; reason: string }

/** Where a new-tab launch would run, without telling the user when the host's OS is unknown. */
export function peekAgentLaunchExecutionContext(
  store: AppStoreState,
  args: { worktreeId: string; launchPlatform?: NodeJS.Platform }
): AgentLaunchExecutionContextPeek {
  // Why: `undefined` (rival host rows disagree) is not evidence of a remote; main rejects it anyway.
  const worktreeSshConnectionId = getConnectionIdFromState(store, args.worktreeId)
  // Why: the agent runs on the workspace's execution host, so its OS decides quoting (#22204).
  const fact = resolveWorktreeExecutionHostPlatform(store, args.worktreeId)
  if (fact.kind === 'withheld') {
    return { kind: 'withheld', reason: fact.reason }
  }
  const launchHost = refineLocalLaunchPlatform(fact, args.launchPlatform)
  return {
    kind: 'resolved',
    context: {
      worktreeSshConnectionId,
      resolvedLaunchPlatform: launchHost.platform,
      isRemote: launchHostIsRemote(launchHost.hostKind)
    }
  }
}

/** `null` means the host's OS is unknown; the user has been told why the launch stopped. */
export function resolveAgentLaunchExecutionContext(
  store: AppStoreState,
  args: { worktreeId: string; launchPlatform?: NodeJS.Platform }
): AgentLaunchExecutionContext | null {
  const peek = peekAgentLaunchExecutionContext(store, args)
  if (peek.kind === 'withheld') {
    toast.error(peek.reason)
    return null
  }
  return peek.context
}
