import type { WorkspaceKey } from '../../../shared/folder-workspace-types'
import {
  isOneOffWorkstream,
  oneOffWaitingDecisionCount,
  WORKSTREAM_ONE_OFF_RUNS_RUNTIME_CAPABILITY
} from '../../../shared/fork-workstreams/one-off-run'
import type { Workstream } from '../../../shared/fork-workstreams/workstream-types'
import type { AppState } from '@/store/types'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host'
import {
  hostHasCapability,
  selectActiveWorkstreams,
  workstreamsByIdOf,
  type WorkstreamOwnerState,
  type WorkstreamsSelectorState
} from './workstream-selectors'

const listedWorkstreamsCache = new WeakMap<
  WorkstreamsSelectorState['workstreamsById'],
  Workstream[]
>()

/** Active workstreams the lists and counts show: `selectActiveWorkstreams` minus one-off runs. */
export function selectListedWorkstreams(state: WorkstreamsSelectorState): Workstream[] {
  const workstreamsById = workstreamsByIdOf(state)
  const cached = listedWorkstreamsCache.get(workstreamsById)
  if (cached) {
    return cached
  }
  const listed = selectActiveWorkstreams(state).filter(
    (workstream) => !isOneOffWorkstream(workstream)
  )
  listedWorkstreamsCache.set(workstreamsById, listed)
  return listed
}

/** The host a one-off record is on from this desktop; a remote runtime stamps its own worktrees `local`, so the owner environment stands in. */
export function oneOffEffectiveHostId(
  state: WorkstreamOwnerState,
  workstream: Pick<Workstream, 'id' | 'oneOff'>
): string | undefined {
  const environmentId = state.workstreamOwnerEnvironmentById?.[workstream.id]
  return environmentId ? toRuntimeExecutionHostId(environmentId) : workstream.oneOff?.hostId
}

/** The active one-off run on this workspace, if any. */
export function selectActiveOneOffByWorkspace(
  state: WorkstreamsSelectorState & WorkstreamOwnerState,
  hostId: string,
  workspaceKey: WorkspaceKey
): Workstream | undefined {
  return selectActiveWorkstreams(state).find(
    (workstream) =>
      workstream.oneOff?.workspaceKey === workspaceKey &&
      oneOffEffectiveHostId(state, workstream) === hostId
  )
}

/** Decisions waiting on you in the run; 0 for an unknown id. */
export function selectOneOffWaitingDecisionCount(
  state: WorkstreamsSelectorState,
  workstreamId: string
): number {
  const workstream = workstreamsByIdOf(state)[workstreamId]
  return workstream ? oneOffWaitingDecisionCount(workstream) : 0
}

/** Whether the host that would run the one-off advertises one-off runs; this machine always does. */
export function selectWorkstreamOneOffCapable(
  state: Partial<Pick<AppState, 'runtimeStatusByEnvironmentId'>>,
  hostId: string
): boolean {
  return hostHasCapability(state, hostId, WORKSTREAM_ONE_OFF_RUNS_RUNTIME_CAPABILITY)
}
