import type { AppState } from '@/store/types'
import { getIndexedWorktreeOnHost } from '@/store/worktree-repo-index'
import {
  resolveWorktreeOperationRoute,
  resolveWorktreeOperationRouteForHost
} from './worktree-operation-route'
import { callRuntimeRpc } from '../runtime/runtime-rpc-client'
import { runtimeTargetForOwnerEnvironment } from '../runtime/runtime-client-target'
import type { WorktreeRemovalTarget } from '../../../shared/worktree/removal'
import { parseExecutionHostId } from '../../../shared/execution-host'
import {
  SIDEBAR_REMOVAL_CHANGED,
  SIDEBAR_REMOVAL_HELD,
  SIDEBAR_REMOVAL_UNAVAILABLE,
  type SidebarRemovalReview
} from '../../../shared/rpc-contract/sidebar-removal-review'

export type SidebarRemovalApproval = { receipt: string; assertCurrent: () => void }
export type SidebarRemovalVerdict =
  | ({ status: 'clear' } & SidebarRemovalApproval)
  | { status: 'held' | 'unavailable' }

export function sidebarRemovalBlocker(status: 'held' | 'unavailable'): string {
  return status === 'held' ? SIDEBAR_REMOVAL_HELD : SIDEBAR_REMOVAL_UNAVAILABLE
}

export async function reviewSidebarWorkspaceRemoval(
  target: WorktreeRemovalTarget,
  getState: () => AppState
): Promise<SidebarRemovalVerdict> {
  const routeFor = () => {
    const state = getState()
    return target.executionHostId
      ? resolveWorktreeOperationRouteForHost(state, target.id, target.executionHostId)
      : resolveWorktreeOperationRoute(state, target.id)
  }
  const currentInstance = () =>
    getIndexedWorktreeOnHost(
      getState().worktreesByRepo,
      target.id,
      target.executionHostId ?? undefined
    )?.instanceId
  const route = routeFor()
  if (!route || parseExecutionHostId(route.executionHostId)?.kind === 'ssh') {
    return { status: 'unavailable' }
  }
  const instanceId = currentInstance()
  const assertCurrent = () => {
    const current = routeFor()
    if (
      current?.executionHostId !== route.executionHostId ||
      current?.runtimeEnvironmentId !== route.runtimeEnvironmentId ||
      instanceId !== currentInstance()
    ) {
      throw new Error(SIDEBAR_REMOVAL_CHANGED)
    }
  }
  try {
    const result = await callRuntimeRpc<SidebarRemovalReview>(
      runtimeTargetForOwnerEnvironment(route.runtimeEnvironmentId),
      'workspaceCleanup.reviewSidebarRemoval',
      { workspaceId: target.id },
      { timeoutMs: 15_000 }
    )
    assertCurrent()
    if (result?.status === 'held') {
      return { status: 'held' }
    }
    if (
      result?.status === 'clear' &&
      typeof result.receipt === 'string' &&
      /^[a-f0-9]{64}$/.test(result.receipt)
    ) {
      return { status: 'clear', receipt: result.receipt, assertCurrent }
    }
  } catch {
    // An older, changed or unreachable owner cannot clear the review.
  }
  return { status: 'unavailable' }
}
