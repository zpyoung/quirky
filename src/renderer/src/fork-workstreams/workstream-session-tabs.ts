import type { Workstream } from '../../../shared/fork-workstreams/workstream-types'
import type { Tab } from '../../../shared/tab-types'
import type { AppState } from '@/store/types'
import {
  selectWorkstreamHomeHostId,
  selectWorkstreamLiaisonCapable,
  type WorkstreamOwnerState
} from './workstream-selectors'

export type WorkstreamSessionTabsState = Partial<Pick<AppState, 'workstreamsById'>> &
  Pick<AppState, 'runtimeStatusByEnvironmentId'> &
  WorkstreamOwnerState

const NO_WORKSTREAMS: Record<string, Workstream> = {}
const NO_SESSION_IDS: ReadonlySet<string> = new Set()

type CachedSessionIds = {
  runtimeStatusByEnvironmentId: unknown
  workstreamOwnerEnvironmentById: unknown
  ids: ReadonlySet<string>
}

const cacheByWorkstreams = new WeakMap<Record<string, Workstream>, CachedSessionIds>()
let lastIds: ReadonlySet<string> = NO_SESSION_IDS

function sameMembers(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((id) => b.has(id))
}

function collectSessionIds(
  state: WorkstreamSessionTabsState,
  workstreamsById: Record<string, Workstream>
): ReadonlySet<string> {
  const ids = new Set<string>()
  for (const workstream of Object.values(workstreamsById)) {
    if (!selectWorkstreamLiaisonCapable(state, selectWorkstreamHomeHostId(state, workstream))) {
      continue
    }
    for (const sessionId of [
      workstream.orchestrator.agentSessionId,
      workstream.liaison?.agentSessionId
    ]) {
      if (sessionId) {
        ids.add(sessionId)
      }
    }
  }
  return ids
}

/**
 * Ids of the orchestrator and liaison sessions that the dashboard switcher owns, across workstreams
 * on hosts that advertise the liaison. Hosts that predate it have no dashboard, so their sessions
 * stay in the tab bar. The Set keeps its identity while its members hold, so it is safe to
 * subscribe to from a store selector.
 */
export function selectWorkstreamSessionIds(state: WorkstreamSessionTabsState): ReadonlySet<string> {
  const workstreamsById = state.workstreamsById ?? NO_WORKSTREAMS
  const cached = cacheByWorkstreams.get(workstreamsById)
  if (
    cached &&
    cached.runtimeStatusByEnvironmentId === state.runtimeStatusByEnvironmentId &&
    cached.workstreamOwnerEnvironmentById === state.workstreamOwnerEnvironmentById
  ) {
    return cached.ids
  }
  const collected = collectSessionIds(state, workstreamsById)
  const ids = sameMembers(lastIds, collected) ? lastIds : collected
  lastIds = ids
  cacheByWorkstreams.set(workstreamsById, {
    runtimeStatusByEnvironmentId: state.runtimeStatusByEnvironmentId,
    workstreamOwnerEnvironmentById: state.workstreamOwnerEnvironmentById,
    ids
  })
  return ids
}

/** Whether a tab is the chat of a workstream's orchestrator or liaison, which the home tab bar hides. */
export function isWorkstreamSessionTab(
  tab: Pick<Tab, 'contentType' | 'entityId'>,
  workstreamSessionIds: ReadonlySet<string>
): boolean {
  return tab.contentType === 'agent-session' && workstreamSessionIds.has(tab.entityId)
}

/**
 * The tab a group should show: its active tab, or the nearest visible one after (then before) it
 * when the active tab is a hidden workstream session. Null when only hidden tabs remain.
 */
export function resolveVisibleActiveTab<T extends Pick<Tab, 'contentType' | 'entityId'>>(args: {
  tabOrder: readonly string[]
  tabById: ReadonlyMap<string, T>
  activeTabId: string | null
  workstreamSessionIds: ReadonlySet<string>
}): T | null {
  const { tabOrder, tabById, activeTabId, workstreamSessionIds } = args
  const active = activeTabId === null ? undefined : tabById.get(activeTabId)
  if (!active) {
    return null
  }
  if (!isWorkstreamSessionTab(active, workstreamSessionIds)) {
    return active
  }
  const activeIndex = tabOrder.indexOf(activeTabId ?? '')
  const after = tabOrder.slice(activeIndex + 1)
  const before = tabOrder.slice(0, Math.max(activeIndex, 0)).toReversed()
  for (const tabId of [...after, ...before]) {
    const candidate = tabById.get(tabId)
    if (candidate && !isWorkstreamSessionTab(candidate, workstreamSessionIds)) {
      return candidate
    }
  }
  return null
}

/**
 * The tab a group should switch to when its active tab is a hidden workstream session: the nearest
 * visible tab. Null when the active tab is already visible or no visible tab remains.
 */
export function resolveHiddenActiveTabReplacementId<
  T extends Pick<Tab, 'id' | 'contentType' | 'entityId'>
>(args: {
  tabOrder: readonly string[]
  tabById: ReadonlyMap<string, T>
  activeTabId: string | null
  workstreamSessionIds: ReadonlySet<string>
}): string | null {
  const active = args.activeTabId === null ? undefined : args.tabById.get(args.activeTabId)
  if (!active || !isWorkstreamSessionTab(active, args.workstreamSessionIds)) {
    return null
  }
  return resolveVisibleActiveTab(args)?.id ?? null
}
