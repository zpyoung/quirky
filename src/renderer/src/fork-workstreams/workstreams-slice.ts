import type { StateCreator } from 'zustand'
import { WORKSTREAMS_RUNTIME_CAPABILITY } from '../../../shared/fork-workstreams/capability'
import { effectiveRelaunches } from '../../../shared/fork-workstreams/pipeline-stage-rules'
import type { Decision } from '../../../shared/fork-workstreams/workstream-decision-types'
import type {
  PipelineLibraryEntry,
  PipelineRun,
  PipelineStage
} from '../../../shared/fork-workstreams/workstream-pipeline-types'
import type { Workstream } from '../../../shared/fork-workstreams/workstream-types'
import type { WorkspaceKey } from '../../../shared/folder-workspace-types'
import { isWorkspaceKey } from '../../../shared/workspace-scope'
import type { IssueKind, IssueStatus } from '../../../shared/issues/issue-types'
import type { WorkstreamStageSummary } from './workstream-selectors'
import type { AppState } from '../store/types'
import { sweepSupersededOrchestratorTabs } from './workstream-orchestrator-tabs'
import {
  dispatchWorkstreamMutation,
  type WorkstreamMutationMethod,
  type WorkstreamMutationParams,
  type WorkstreamMutationResultOf
} from './workstream-mutation-routing'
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
  quirkyIssue?: { id: string; title: string; status: IssueStatus; kind?: IssueKind }
}
/** The worktree or folder a one-off run starts on, shared by the `run-pipeline` and `pipeline-runs` modals. */
export type OneOffRunModalData = { workspaceKey: WorkspaceKey; hostId: string; worktreeId: string }
/** Data for the `run-pipeline` modal. */
export type RunPipelineModalData = OneOffRunModalData
/** Data for the `pipeline-runs` modal. */
export type PipelineRunsModalData = OneOffRunModalData

/** Narrows untyped modal data to the one-off run target, or null when a field is missing. */
export function readOneOffRunModalData(data: Record<string, unknown>): OneOffRunModalData | null {
  const { workspaceKey, hostId, worktreeId } = data
  if (
    typeof workspaceKey !== 'string' ||
    !isWorkspaceKey(workspaceKey) ||
    typeof hostId !== 'string' ||
    typeof worktreeId !== 'string'
  ) {
    return null
  }
  return { workspaceKey, hostId, worktreeId }
}

/** Data for the `close-workstream` modal. */
export type CloseWorkstreamModalData = { workstreamId: string }

/** The sheet open over the workstream dashboard, if any. */
export type WorkstreamDashboardSheet =
  | { kind: 'decision'; workstreamId: string; decisionId: string }
  | { kind: 'rules'; workstreamId: string }
  | { kind: 'stage'; workstreamId: string; stageId: string }

/** The fixed tab the workstream dashboard view shows. */
export type WorkstreamDashboardTab = 'dashboard' | 'liaison' | 'orchestrator'

export type WorkstreamsSlice = {
  /** Active (non-archived) workstreams from this host and from paired hosts that advertise them. */
  workstreamsById: Record<string, Workstream>
  liveWorkerCountById: Record<string, number>
  stalledWorkersById: Record<string, NonNullable<WorkstreamWithLiveWorkers['stalledWorkers']>>
  /** Paired runtime environment that serves each workstream; ids absent here belong to this host. */
  workstreamOwnerEnvironmentById: Record<string, string>
  /** True once the first hydration settled, including when no bridge exists. */
  workstreamsHydrated: boolean
  hydrateWorkstreams: () => Promise<void>
  /** Pipelines from this host's profile library, valid and invalid entries alike. */
  pipelines: PipelineLibraryEntry[]
  pipelinesHydrated: boolean
  hydratePipelines: () => Promise<void>
  /** Refetches one workstream from its owning host; archived ones leave the store. */
  applyWorkstream: (id: string) => Promise<void>
  /** Loads a workstream from one known paired owner, never from another host with the same ID. */
  loadPairedWorkstream: (environmentId: string, id: string) => Promise<Workstream | null>
  /**
   * Sends a mutation to the host that owns the workstream (a paired host or this one), then
   * refetches the record from that host. Rejects with the host's error.
   */
  runWorkstreamMutation: <M extends WorkstreamMutationMethod>(
    id: string,
    method: M,
    params: WorkstreamMutationParams<M>
  ) => Promise<WorkstreamMutationResultOf<M>>
  removeWorkstreamFromStore: (id: string) => void
  /** Closes chat tabs of replaced orchestrator sessions in each workstream's home workspace. */
  sweepOrchestratorTabs: () => void
  /** The workstream the `workstream-dashboard` view shows; not persisted, so a restart falls back to the terminal view. */
  activeWorkstreamDashboardId: string | null
  /** Which tab the dashboard view shows; not persisted, and every open resets it unless a tab is named. */
  workstreamDashboardTab: WorkstreamDashboardTab
  openWorkstreamDashboard: (workstreamId: string, tab?: WorkstreamDashboardTab) => void
  setWorkstreamDashboardTab: (tab: WorkstreamDashboardTab) => void
  workstreamDashboardSheet: WorkstreamDashboardSheet | null
  openDecisionDetail: (workstreamId: string, decisionId: string) => void
  openStandingRules: (workstreamId: string) => void
  openStageDetail: (workstreamId: string, stageId: string) => void
  closeWorkstreamDashboardSheet: () => void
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
  { workstream, liveWorkerCount, stalledWorkers }: WorkstreamWithLiveWorkers
): void {
  set((state) => {
    if (workstream.archivedAt !== null) {
      return {
        workstreamsById: withoutKey(state.workstreamsById, workstream.id),
        liveWorkerCountById: withoutKey(state.liveWorkerCountById, workstream.id),
        stalledWorkersById: withoutKey(state.stalledWorkersById, workstream.id)
      }
    }
    return {
      workstreamsById: { ...state.workstreamsById, [workstream.id]: workstream },
      liveWorkerCountById: { ...state.liveWorkerCountById, [workstream.id]: liveWorkerCount },
      stalledWorkersById: stalledWorkers
        ? { ...state.stalledWorkersById, [workstream.id]: stalledWorkers }
        : withoutKey(state.stalledWorkersById, workstream.id)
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

/** Latest non-skipped stage before `beforeStageId` (or end) that left a handoff note. */
export function selectLatestNonSkippedHandoff(
  run: PipelineRun,
  beforeStageId?: string
): { stage: PipelineStage; note: string } | null {
  const stages = run.definition.stages
  const beforeIndex = beforeStageId ? stages.findIndex((stage) => stage.id === beforeStageId) : -1
  const endIndex = beforeIndex === -1 ? stages.length : beforeIndex
  for (let i = endIndex - 1; i >= 0; i -= 1) {
    const stage = stages[i]
    const state = run.stages[stage.id]
    if (!state || state.status === 'skipped' || !state.handoffNote) {
      continue
    }
    return { stage, note: state.handoffNote }
  }
  return null
}

/** Decisions in the current pipeline run linked to `stageId`. */
export function selectStageDecisions(workstream: Workstream, stageId: string): readonly Decision[] {
  const runId = workstream.pipelineRun?.id
  if (!runId) {
    return []
  }
  return (workstream.decisions ?? []).filter(
    (d) => d.stage?.pipelineRunId === runId && d.stage.stageId === stageId
  )
}

export type StageStuckSummary = {
  summary: string
  since: string
  relaunches: number
  maxRelaunches: number
  fromDecision: boolean
}

/** Stuck-session summary for an active stage when a stuck decision or recent `stage-stuck` event exists. */
export function selectStageStuckSummary(
  workstream: Workstream,
  summary: WorkstreamStageSummary
): StageStuckSummary | null {
  const { run, stage, state } = summary
  if (state.status === 'passed' || state.status === 'skipped' || state.status === 'waiting') {
    return null
  }
  const maxRelaunches = effectiveRelaunches(stage, state)
  const stuckDecision = (workstream.decisions ?? []).find(
    (d) =>
      d.state !== 'settled' &&
      d.stage?.pipelineRunId === run.id &&
      d.stage.stageId === stage.id &&
      (d.stage.kind === 'stuck-hard-limit' ||
        d.stage.kind === 'unanswered-question' ||
        d.stage.kind === 'relaunches-exhausted')
  )
  if (stuckDecision) {
    return {
      summary: stuckDecision.presented?.question ?? stuckDecision.question,
      since: stuckDecision.createdAt,
      relaunches: state.relaunches,
      maxRelaunches,
      fromDecision: true
    }
  }
  const openedMs = state.openedAt ? Date.parse(state.openedAt) : Number.NEGATIVE_INFINITY
  for (let i = workstream.activity.length - 1; i >= 0; i -= 1) {
    const entry = workstream.activity[i]
    const atMs = Date.parse(entry.at)
    if (!Number.isNaN(openedMs) && !Number.isNaN(atMs) && atMs < openedMs) {
      break
    }
    const kind = entry.pipelineKind ?? entry.kind
    if (kind === 'stage-stuck' && (entry.subject === null || entry.subject === stage.id)) {
      return {
        summary: entry.summary,
        since: entry.at,
        relaunches: state.relaunches,
        maxRelaunches,
        fromDecision: false
      }
    }
  }
  return null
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
  const priorLiaisonSessionIds = new Map<string, Set<string>>()

  function rememberReplaced(
    prior: Map<string, Set<string>>,
    before: Record<string, Workstream>,
    after: Record<string, Workstream>,
    sessionIdOf: (workstream: Workstream) => string | null
  ): void {
    for (const [id, workstream] of Object.entries(before)) {
      const sessionId = sessionIdOf(workstream)
      if (sessionId && sessionId !== (after[id] ? sessionIdOf(after[id]) : null)) {
        const ids = prior.get(id) ?? new Set<string>()
        ids.add(sessionId)
        prior.set(id, ids)
      }
    }
    for (const [id, workstream] of Object.entries(after)) {
      const sessionId = sessionIdOf(workstream)
      if (sessionId) {
        prior.get(id)?.delete(sessionId)
      }
    }
  }

  function rememberReplacedSessions(
    before: Record<string, Workstream>,
    after: Record<string, Workstream>
  ): void {
    rememberReplaced(
      priorOrchestratorSessionIds,
      before,
      after,
      (workstream) => workstream.orchestrator.agentSessionId
    )
    rememberReplaced(
      priorLiaisonSessionIds,
      before,
      after,
      (workstream) => workstream.liaison?.agentSessionId ?? null
    )
  }

  function sweepOrchestratorTabs(): void {
    for (const workstream of Object.values(get().workstreamsById)) {
      const prior = priorOrchestratorSessionIds.get(workstream.id)
      if (prior && prior.size > 0) {
        sweepSupersededOrchestratorTabs(get, workstream, prior)
      }
      const liaisonSessionId = workstream.liaison?.agentSessionId
      const priorLiaison = priorLiaisonSessionIds.get(workstream.id)
      if (liaisonSessionId && priorLiaison && priorLiaison.size > 0) {
        // the sweep keys on the orchestrator field, so the liaison's session stands in for it
        sweepSupersededOrchestratorTabs(
          get,
          {
            ...workstream,
            orchestrator: { ...workstream.orchestrator, agentSessionId: liaisonSessionId }
          },
          priorLiaison
        )
      }
    }
  }

  function publishOwners(): void {
    const next = Object.fromEntries(ownerEnvironmentById)
    const current = get().workstreamOwnerEnvironmentById
    const ids = Object.keys(next)
    if (ids.length === Object.keys(current).length && ids.every((id) => current[id] === next[id])) {
      return
    }
    set({ workstreamOwnerEnvironmentById: next })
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
      const stalledWorkersById: WorkstreamsSlice['stalledWorkersById'] = {}
      for (const [id, workstream] of Object.entries(state.workstreamsById)) {
        if (ownedBy(id) !== owner || pushedDuringHydration.has(id)) {
          workstreamsById[id] = workstream
          liveWorkerCountById[id] = state.liveWorkerCountById[id] ?? 0
          const stalledWorkers = state.stalledWorkersById[id]
          if (stalledWorkers) {
            stalledWorkersById[id] = stalledWorkers
          }
        }
      }
      for (const { workstream, liveWorkerCount, stalledWorkers } of entries) {
        const id = workstream.id
        // a push that landed while the list was in flight is newer than the list response
        if (pushedDuringHydration.has(id) || (id in workstreamsById && ownedBy(id) !== owner)) {
          continue
        }
        workstreamsById[id] = workstream
        liveWorkerCountById[id] = liveWorkerCount
        if (stalledWorkers) {
          stalledWorkersById[id] = stalledWorkers
        }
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
      return { workstreamsById, liveWorkerCountById, stalledWorkersById }
    })
    rememberReplacedSessions(before, get().workstreamsById)
    publishOwners()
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
    stalledWorkersById: {},
    workstreamOwnerEnvironmentById: {},
    workstreamsHydrated: false,
    pipelines: [],
    pipelinesHydrated: false,
    hydratePipelines: async () => {
      const bridge = getWorkstreamsBridge()
      if (!bridge || typeof bridge.pipelineList !== 'function') {
        set({ pipelinesHydrated: true })
        return
      }
      try {
        const { pipelines } = await bridge.pipelineList({})
        set({ pipelines, pipelinesHydrated: true })
      } catch {
        set({ pipelinesHydrated: true })
      }
    },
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
          publishOwners()
        }
      } catch {
        // an id this host does not own (or cannot reach) leaves the store as it was
      }
    },
    loadPairedWorkstream: async (environmentId, id) => {
      const environment = get().runtimeEnvironments.find(
        (candidate) => candidate.id === environmentId
      )
      const conflicts = (): boolean =>
        get().workstreamsById[id] !== undefined && ownerEnvironmentById.get(id) !== environmentId
      if (!environment || conflicts()) {
        return null
      }
      const fetched = await readRuntimeWorkstream(environmentId, id)
      const current = get().runtimeEnvironments.find((candidate) => candidate.id === environmentId)
      if (
        !current ||
        (current.pairingRevision ?? current.createdAt) !==
          (environment.pairingRevision ?? environment.createdAt) ||
        conflicts() ||
        fetched.workstream.id !== id ||
        fetched.workstream.archivedAt !== null
      ) {
        return null
      }
      markPushed(id)
      ownerEnvironmentById.set(id, environmentId)
      const before = get().workstreamsById
      putWorkstream(set, fetched)
      publishOwners()
      rememberReplacedSessions(before, get().workstreamsById)
      sweepOrchestratorTabs()
      return fetched.workstream
    },
    runWorkstreamMutation: async (id, method, params) => {
      const result = await dispatchWorkstreamMutation(
        ownerEnvironmentById.get(id) ?? null,
        getWorkstreamsBridge(),
        method,
        params
      )
      await get().applyWorkstream(id)
      return result
    },
    removeWorkstreamFromStore: (id) => {
      markPushed(id)
      ownerEnvironmentById.delete(id)
      const before = get().workstreamsById
      set((state) => ({
        workstreamsById: withoutKey(state.workstreamsById, id),
        liveWorkerCountById: withoutKey(state.liveWorkerCountById, id),
        stalledWorkersById: withoutKey(state.stalledWorkersById, id)
      }))
      rememberReplacedSessions(before, get().workstreamsById)
      publishOwners()
    },
    sweepOrchestratorTabs,
    activeWorkstreamDashboardId: null,
    workstreamDashboardTab: 'dashboard',
    openWorkstreamDashboard: (workstreamId, tab = 'dashboard') => {
      set({
        activeWorkstreamDashboardId: workstreamId,
        workstreamDashboardTab: tab,
        workstreamDashboardSheet: null
      })
      get().setActiveView('workstream-dashboard')
    },
    setWorkstreamDashboardTab: (tab) => set({ workstreamDashboardTab: tab }),
    workstreamDashboardSheet: null,
    openDecisionDetail: (workstreamId, decisionId) =>
      set({ workstreamDashboardSheet: { kind: 'decision', workstreamId, decisionId } }),
    openStandingRules: (workstreamId) =>
      set({ workstreamDashboardSheet: { kind: 'rules', workstreamId } }),
    openStageDetail: (workstreamId, stageId) =>
      set({ workstreamDashboardSheet: { kind: 'stage', workstreamId, stageId } }),
    closeWorkstreamDashboardSheet: () => set({ workstreamDashboardSheet: null })
  }
}
