import type { StateCreator } from 'zustand'
import { WORKSTREAMS_RUNTIME_CAPABILITY } from '../../../shared/fork-workstreams/capability'
import type { Workstream } from '../../../shared/fork-workstreams/workstream-types'
import type { IssueStatus } from '../../../shared/issues/issue-types'
import type { AppState } from '../store/types'
import { sweepSupersededOrchestratorTabs } from './workstream-orchestrator-tabs'
import {
  getWorkstreamsBridge,
  readRuntimeWorkstream,
  readRuntimeWorkstreams,
  type WorkstreamWithLiveWorkers
} from './workstreams-bridge-access'

/**
 * Data for the `new-workstream` modal: `trackerKey` pre-fills the tracker picker, and
 * `quirkyIssue` preselects a Quirky issue from this host's issue store.
 */
export type NewWorkstreamModalData = {
  trackerKey?: string
  quirkyIssue?: { id: string; title: string; status: IssueStatus }
}
/** Data for the `close-workstream` modal. */
export type CloseWorkstreamModalData = { workstreamId: string }

export type WorkstreamsSlice = {
  /** Active (non-archived) workstreams from this host and from paired hosts that advertise them. */
  workstreamsById: Record<string, Workstream>
  liveWorkerCountById: Record<string, number>
  /** True once the first hydration settled, including when no bridge exists. */
  workstreamsHydrated: boolean
  hydrateWorkstreams: () => Promise<void>
  /** Refetches one workstream from its owning host; archived ones leave the store. */
  applyWorkstream: (id: string) => Promise<void>
  removeWorkstreamFromStore: (id: string) => void
  /** Closes chat tabs of replaced orchestrator sessions in each workstream's home workspace. */
  sweepOrchestratorTabs: () => void
}

type WorkstreamsSet = Parameters<StateCreator<AppState, [], [], WorkstreamsSlice>>[0]

function withoutKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) {
    return record
  }
  const { [key]: _removed, ...rest } = record
  return rest
}

function putWorkstream(
  set: WorkstreamsSet,
  { workstream, liveWorkerCount }: WorkstreamWithLiveWorkers
): void {
  set((state) => {
    if (workstream.archivedAt !== null) {
      return {
        workstreamsById: withoutKey(state.workstreamsById, workstream.id),
        liveWorkerCountById: withoutKey(state.liveWorkerCountById, workstream.id)
      }
    }
    return {
      workstreamsById: { ...state.workstreamsById, [workstream.id]: workstream },
      liveWorkerCountById: { ...state.liveWorkerCountById, [workstream.id]: liveWorkerCount }
    }
  })
}

/** Paired runtime hosts whose last verified status advertises workstreams. */
export function selectWorkstreamHostEnvironmentIds(
  state: Pick<AppState, 'runtimeEnvironments' | 'runtimeStatusByEnvironmentId'>
): string[] {
  return state.runtimeEnvironments
    .filter(
      (environment) =>
        state.runtimeStatusByEnvironmentId
          .get(environment.id)
          ?.status?.capabilities?.includes(WORKSTREAMS_RUNTIME_CAPABILITY) === true
    )
    .map((environment) => environment.id)
}

export const createWorkstreamsSlice: StateCreator<AppState, [], [], WorkstreamsSlice> = (
  set,
  get
) => {
  // owning paired host per workstream id; ids absent here belong to this host
  const ownerEnvironmentById = new Map<string, string>()
  const pendingHydrations = new Set<Set<string>>()
  // survives archive so a reopened workstream still knows which session tabs are stale
  const priorOrchestratorSessionIds = new Map<string, Set<string>>()

  function rememberReplacedSessions(
    before: Record<string, Workstream>,
    after: Record<string, Workstream>
  ): void {
    for (const [id, workstream] of Object.entries(before)) {
      const sessionId = workstream.orchestrator.agentSessionId
      if (sessionId && sessionId !== after[id]?.orchestrator.agentSessionId) {
        const prior = priorOrchestratorSessionIds.get(id) ?? new Set<string>()
        prior.add(sessionId)
        priorOrchestratorSessionIds.set(id, prior)
      }
    }
    for (const [id, workstream] of Object.entries(after)) {
      const sessionId = workstream.orchestrator.agentSessionId
      if (sessionId) {
        priorOrchestratorSessionIds.get(id)?.delete(sessionId)
      }
    }
  }

  function sweepOrchestratorTabs(): void {
    const state = get()
    for (const workstream of Object.values(state.workstreamsById)) {
      const prior = priorOrchestratorSessionIds.get(workstream.id)
      if (prior && prior.size > 0) {
        sweepSupersededOrchestratorTabs(state, workstream, prior)
      }
    }
  }

  function markPushed(id: string): void {
    for (const pushed of pendingHydrations) {
      pushed.add(id)
    }
  }

  /** Replaces everything one source (this host, or one paired host) owns with its fresh listing. */
  function replaceSource(
    owner: string | null,
    entries: readonly WorkstreamWithLiveWorkers[],
    pushedDuringHydration: ReadonlySet<string>
  ): void {
    const ownedBy = (id: string): string | null => ownerEnvironmentById.get(id) ?? null
    const before = get().workstreamsById
    set((state) => {
      const workstreamsById: Record<string, Workstream> = {}
      const liveWorkerCountById: Record<string, number> = {}
      for (const [id, workstream] of Object.entries(state.workstreamsById)) {
        if (ownedBy(id) !== owner || pushedDuringHydration.has(id)) {
          workstreamsById[id] = workstream
          liveWorkerCountById[id] = state.liveWorkerCountById[id] ?? 0
        }
      }
      for (const { workstream, liveWorkerCount } of entries) {
        const id = workstream.id
        // a push that landed while the list was in flight is newer than the list response
        if (pushedDuringHydration.has(id) || (id in workstreamsById && ownedBy(id) !== owner)) {
          continue
        }
        workstreamsById[id] = workstream
        liveWorkerCountById[id] = liveWorkerCount
        if (owner === null) {
          ownerEnvironmentById.delete(id)
        } else {
          ownerEnvironmentById.set(id, owner)
        }
      }
      for (const id of Object.keys(state.workstreamsById)) {
        if (!(id in workstreamsById)) {
          ownerEnvironmentById.delete(id)
        }
      }
      return { workstreamsById, liveWorkerCountById }
    })
    rememberReplacedSessions(before, get().workstreamsById)
  }

  async function readLocal(): Promise<WorkstreamWithLiveWorkers[] | null> {
    const bridge = getWorkstreamsBridge()
    if (!bridge) {
      return []
    }
    try {
      const { workstreams } = await bridge.list({})
      const fetched = await Promise.all(
        workstreams.map((summary) => bridge.get({ id: summary.id }))
      )
      return fetched.filter((entry) => entry.workstream.archivedAt === null)
    } catch {
      // an unreachable main process leaves the previous local entries in place
      return null
    }
  }

  return {
    workstreamsById: {},
    liveWorkerCountById: {},
    workstreamsHydrated: false,
    hydrateWorkstreams: async () => {
      const pushedDuringHydration = new Set<string>()
      pendingHydrations.add(pushedDuringHydration)
      try {
        const local = await readLocal()
        if (local) {
          replaceSource(null, local, pushedDuringHydration)
        }
        // local entries show immediately; paired hosts fill in as each one answers
        set({ workstreamsHydrated: true })
        sweepOrchestratorTabs()
        const environmentIds = selectWorkstreamHostEnvironmentIds(get())
        await Promise.all(
          environmentIds.map(async (environmentId) => {
            try {
              replaceSource(
                environmentId,
                await readRuntimeWorkstreams(environmentId),
                pushedDuringHydration
              )
            } catch {
              // an unreachable host keeps the entries it already contributed
            }
          })
        )
        const known = new Set(environmentIds)
        for (const [id, owner] of ownerEnvironmentById) {
          if (!known.has(owner) && !pushedDuringHydration.has(id)) {
            get().removeWorkstreamFromStore(id)
          }
        }
        sweepOrchestratorTabs()
      } finally {
        pendingHydrations.delete(pushedDuringHydration)
      }
    },
    applyWorkstream: async (id) => {
      const environmentId = ownerEnvironmentById.get(id)
      try {
        const fetched: WorkstreamWithLiveWorkers | null = environmentId
          ? await readRuntimeWorkstream(environmentId, id)
          : ((await getWorkstreamsBridge()?.get({ id })) ?? null)
        if (!fetched) {
          return
        }
        markPushed(id)
        const before = get().workstreamsById
        putWorkstream(set, fetched)
        rememberReplacedSessions(before, get().workstreamsById)
        if (fetched.workstream.archivedAt === null) {
          sweepOrchestratorTabs()
        }
        if (fetched.workstream.archivedAt !== null) {
          ownerEnvironmentById.delete(id)
        }
      } catch {
        // an id this host does not own (or cannot reach) leaves the store as it was
      }
    },
    removeWorkstreamFromStore: (id) => {
      markPushed(id)
      ownerEnvironmentById.delete(id)
      const before = get().workstreamsById
      set((state) => ({
        workstreamsById: withoutKey(state.workstreamsById, id),
        liveWorkerCountById: withoutKey(state.liveWorkerCountById, id)
      }))
      rememberReplacedSessions(before, get().workstreamsById)
    },
    sweepOrchestratorTabs
  }
}
