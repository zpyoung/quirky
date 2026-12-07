import type { WorkspaceKey } from '../../../shared/folder-workspace-types'
import type { ProjectGroup } from '../../../shared/project-group-types'
import { isTerminalAskStatus } from '../../../shared/fork-ask-question-tool/ask-answer-envelope'
import { formatAgentTypeLabel } from '../../../shared/agent-type-label'
import { parseExecutionHostId, toRuntimeExecutionHostId } from '../../../shared/execution-host'
import { WORKSTREAM_LIAISON_RUNTIME_CAPABILITY } from '../../../shared/fork-workstreams/liaison-capability'
import { WORKSTREAM_PIPELINES_RUNTIME_CAPABILITY } from '../../../shared/fork-workstreams/pipeline-capability'
import type { PipelineRun, PipelineStage, StageRunState } from '../../../shared/fork-workstreams/workstream-pipeline-types'
import type { Decision, StandingRule } from '../../../shared/fork-workstreams/workstream-decision-types'
import { rollupWorkstream, type RollupSessionPhase } from '../../../shared/fork-workstreams/workstream-rollup'
import { buildWorkstreamDiversion } from '../../../shared/fork-workstreams/workstream-sidebar-diversion'
import type { Workstream, WorkstreamRollup } from '../../../shared/fork-workstreams/workstream-types'
import { isStructuredTab } from '../../../shared/structured-agent-session-tab'
import { structuredAgentSessionPaneKey } from '../../../shared/structured-agent-session-projection'
import { parseWorkspaceKey } from '../../../shared/workspace-scope'
import type { DashboardBucket } from '../../../shared/dashboard-snapshot'
import { dashboardRowBucketProjection, readAgentRowTurnRecords } from '@/components/dashboard/dashboard-row-bucket'
import { createWorktreeAgentRowsCache, selectWorktreeAgentRowsCached } from '@/components/dashboard/worktree-agent-rows-cache'
import { selectRuntimeAgentOrchestrationForWorktree } from '@/components/sidebar/worktree-agent-row-selectors'
import type { AppState } from '@/store/types'

export type WorkstreamMemberSession = {
  sessionId: string
  paneKey: string
  workspaceKey: WorkspaceKey
  hostId: string
  label: string
  agent: string
  phase: RollupSessionPhase
}

export type WorkstreamsSelectorState = Pick<AppState, 'workstreamsById'>

export type WorkstreamSessionState = WorkstreamsSelectorState &
  Pick<AppState, 'agentStatusByPaneKey' | 'migrationUnsupportedByPtyId' | 'retainedAgentsByPaneKey' | 'acknowledgedAgentsByPaneKey' | 'runtimeAgentOrchestrationByPaneKey' | 'tabsByWorktree' | 'terminalLayoutsByTabId' | 'ptyIdsByTabId' | 'runtimePaneTitlesByTabId' | 'pendingAsksByPaneKey' | 'agentStatusEpoch'> &
  Partial<Pick<AppState, 'unifiedTabsByWorktree' | 'paneForegroundAgentByPaneKey'>>
const NO_WORKSTREAMS: WorkstreamsSelectorState['workstreamsById'] = {}

// stores assembled without the workstreams slice leave the field undefined
function workstreamsByIdOf(
  state: WorkstreamsSelectorState
): WorkstreamsSelectorState['workstreamsById'] {
  return state.workstreamsById ?? NO_WORKSTREAMS
}

const activeWorkstreamsCache = new WeakMap<
  WorkstreamsSelectorState['workstreamsById'],
  Workstream[]
>()

/** Non-archived workstreams, oldest first. Same array identity until `workstreamsById` changes. */
export function selectActiveWorkstreams(state: WorkstreamsSelectorState): Workstream[] {
  const workstreamsById = workstreamsByIdOf(state)
  const cached = activeWorkstreamsCache.get(workstreamsById)
  if (cached) {
    return cached
  }
  const active = Object.values(workstreamsById)
    .filter((workstream) => workstream.archivedAt === null)
    .sort(
      (a, b) => a.createdAt.localeCompare(b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    )
  activeWorkstreamsCache.set(workstreamsById, active)
  return active
}

type DiversionEntry = { byKey: ReadonlyMap<WorkspaceKey, string>; keys: ReadonlySet<WorkspaceKey> }

const diversionCache = new WeakMap<
  WorkstreamsSelectorState['workstreamsById'],
  Map<string, DiversionEntry>
>()

function diversionFor(state: WorkstreamsSelectorState, hostId: string): DiversionEntry {
  const workstreamsById = workstreamsByIdOf(state)
  let byHost = diversionCache.get(workstreamsById)
  if (!byHost) {
    byHost = new Map()
    diversionCache.set(workstreamsById, byHost)
  }
  let entry = byHost.get(hostId)
  if (!entry) {
    const byKey = buildWorkstreamDiversion(selectActiveWorkstreams(state), hostId)
    entry = { byKey, keys: new Set(byKey.keys()) }
    byHost.set(hostId, entry)
  }
  return entry
}

/** Workspace keys on `hostId` that the sidebar hides because an active workstream claims them. */
export function selectDivertedWorkspaceKeys(
  state: WorkstreamsSelectorState,
  hostId: string
): ReadonlySet<WorkspaceKey> {
  return diversionFor(state, hostId).keys
}

/** The active workstream that claims this workspace (as member or home), or null. */
export function selectWorkstreamIdForWorkspace(
  state: WorkstreamsSelectorState,
  hostId: string,
  workspaceKey: WorkspaceKey
): string | null {
  return diversionFor(state, hostId).byKey.get(workspaceKey) ?? null
}

const homeGroupIdsCache = new WeakMap<
  WorkstreamsSelectorState['workstreamsById'],
  ReadonlySet<string>
>()

/** Project groups that hold the home folder of an active workstream. */
export function selectWorkstreamHomeGroupIds(state: WorkstreamsSelectorState): ReadonlySet<string> {
  const workstreamsById = workstreamsByIdOf(state)
  let ids = homeGroupIdsCache.get(workstreamsById)
  if (!ids) {
    ids = new Set(
      Object.values(workstreamsById).flatMap((workstream) =>
        workstream.home.projectGroupId ? [workstream.home.projectGroupId] : []
      )
    )
    homeGroupIdsCache.set(workstreamsById, ids)
  }
  return ids
}

const WORKSTREAMS_GROUP_NAME = 'Workstreams'

/**
 * Whether a project group only exists to hold workstream home folders, so the project list hides it.
 * Archived workstreams leave the slice, so besides the ids of active homes this also matches the
 * group the service creates (named "Workstreams" under a `workstreams` directory), which keeps an
 * archived workstream's home folder out of the list.
 */
export function isWorkstreamHomeProjectGroup(
  group: Pick<ProjectGroup, 'id' | 'name' | 'parentPath'>,
  homeGroupIds: ReadonlySet<string>
): boolean {
  if (homeGroupIds.has(group.id)) {
    return true
  }
  return (
    group.name === WORKSTREAMS_GROUP_NAME &&
    group.parentPath !== null &&
    /(^|\/)workstreams\/*$/.test(group.parentPath)
  )
}

const rowsCache = createWorktreeAgentRowsCache()

const PHASE_BY_BUCKET: Record<DashboardBucket, RollupSessionPhase> = {
  attention: 'needs-you',
  working: 'working',
  done: 'done',
  idle: 'idle'
}

function worktreeIdForWorkspaceKey(workspaceKey: WorkspaceKey): string {
  const scope = parseWorkspaceKey(workspaceKey)
  return scope?.type === 'worktree' ? scope.worktreeId : workspaceKey
}

function workspacesOf(workstream: Workstream): { workspaceKey: WorkspaceKey; hostId: string }[] {
  const seen = new Set<string>()
  const workspaces: { workspaceKey: WorkspaceKey; hostId: string }[] = []
  for (const claim of [workstream.home, ...workstream.members]) {
    const identity = `${claim.hostId}\u0000${claim.workspaceKey}`
    if (!seen.has(identity)) {
      seen.add(identity)
      workspaces.push({ workspaceKey: claim.workspaceKey, hostId: claim.hostId })
    }
  }
  return workspaces
}

function hasPendingAsk(state: WorkstreamSessionState, paneKey: string): boolean {
  return (state.pendingAsksByPaneKey[paneKey] ?? []).some((ask) => !isTerminalAskStatus(ask.status))
}

const NO_SESSION_IDS: ReadonlySet<string> = new Set()

function computeMemberSessions(
  state: WorkstreamSessionState,
  workstream: Workstream,
  homeOnly?: { extraSessionIds: ReadonlySet<string> }
): WorkstreamMemberSession[] {
  const turnRecords = readAgentRowTurnRecords(state)
  const now = Date.now()
  const sessions: WorkstreamMemberSession[] = []
  const orchestratorSessionId = workstream.orchestrator.agentSessionId
  const extraHomeSessionIds = homeOnly?.extraSessionIds ?? NO_SESSION_IDS
  for (const { workspaceKey, hostId } of workspacesOf(workstream)) {
    // earlier orchestrator sessions stay in the home folder after a restart; only the current one belongs
    const isHome =
      workspaceKey === workstream.home.workspaceKey && hostId === workstream.home.hostId
    if (homeOnly && !isHome) {
      continue
    }
    const belongs = (sessionId: string): boolean =>
      !isHome || sessionId === orchestratorSessionId || extraHomeSessionIds.has(sessionId)
    const worktreeId = worktreeIdForWorkspaceKey(workspaceKey)
    const structuredSessionIdByPaneKey = new Map<
      string,
      { sessionId: string; label: string; agent: string }
    >()
    for (const tab of state.unifiedTabsByWorktree?.[worktreeId] ?? []) {
      if (isStructuredTab(tab)) {
        structuredSessionIdByPaneKey.set(structuredAgentSessionPaneKey(tab.id, tab.entityId), {
          sessionId: tab.entityId,
          label: tab.customLabel || tab.generatedLabel || tab.label,
          agent: tab.agentSessionAgent ?? 'unknown'
        })
      }
    }
    const rows = selectWorktreeAgentRowsCached({
      state,
      worktreeId,
      orchestration: selectRuntimeAgentOrchestrationForWorktree(state, worktreeId),
      now,
      generation: state.agentStatusEpoch,
      cache: rowsCache
    })
    const seenPaneKeys = new Set<string>()
    for (const row of rows) {
      if (row.rowSource === 'subagent') {
        continue
      }
      seenPaneKeys.add(row.paneKey)
      const structured = structuredSessionIdByPaneKey.get(row.paneKey)
      const sessionId = structured?.sessionId ?? row.paneKey
      if (!belongs(sessionId)) {
        continue
      }
      sessions.push({
        sessionId,
        paneKey: row.paneKey,
        workspaceKey,
        hostId,
        label:
          row.tab.customTitle ||
          row.tab.generatedTitle ||
          row.tab.title ||
          structured?.label ||
          formatAgentTypeLabel(row.agentType),
        agent: row.agentType,
        phase: PHASE_BY_BUCKET[dashboardRowBucketProjection(row, turnRecords).bucket]
      })
    }
    // a chat with no status row yet still owns its escalations
    for (const [paneKey, structured] of structuredSessionIdByPaneKey) {
      if (!seenPaneKeys.has(paneKey) && belongs(structured.sessionId)) {
        sessions.push({
          sessionId: structured.sessionId,
          paneKey,
          workspaceKey,
          hostId,
          label: structured.label,
          agent: structured.agent,
          phase: 'idle'
        })
      }
    }
  }
  return sessions
}

function sessionsEqual(
  a: readonly WorkstreamMemberSession[],
  b: readonly WorkstreamMemberSession[]
): boolean {
  return (
    a.length === b.length &&
    a.every((session, index) => {
      const other = b[index]
      return (
        session.sessionId === other.sessionId &&
        session.paneKey === other.paneKey &&
        session.workspaceKey === other.workspaceKey &&
        session.hostId === other.hostId &&
        session.label === other.label &&
        session.agent === other.agent &&
        session.phase === other.phase
      )
    })
  )
}

const lastSessionsById = new Map<string, readonly WorkstreamMemberSession[]>()
const lastRollupById = new Map<string, WorkstreamRollup>()

const EMPTY_SESSIONS: readonly WorkstreamMemberSession[] = []

/** The sessions running in the workstream's member and home workspaces, for the panel's list. */
export function selectWorkstreamMemberSessions(
  state: WorkstreamSessionState,
  workstreamId: string
): readonly WorkstreamMemberSession[] {
  const workstream = workstreamsByIdOf(state)[workstreamId]
  if (!workstream) {
    lastSessionsById.delete(workstreamId)
    return EMPTY_SESSIONS
  }
  const next = computeMemberSessions(state, workstream)
  const previous = lastSessionsById.get(workstreamId)
  if (previous && sessionsEqual(previous, next)) {
    return previous
  }
  lastSessionsById.set(workstreamId, next)
  return next
}

const EMPTY_ROLLUP: WorkstreamRollup = { needsYou: 0, working: 0, done: 0 }

/** Counts of member worker sessions (never the orchestrator) needing you, working and done; an open ask always counts as needing you. */
export function selectWorkstreamRollup(
  state: WorkstreamSessionState,
  workstreamId: string
): WorkstreamRollup {
  const orchestratorSessionId = workstreamsByIdOf(state)[workstreamId]?.orchestrator.agentSessionId
  const sessions = selectWorkstreamMemberSessions(state, workstreamId).filter(
    (session) => session.sessionId !== orchestratorSessionId
  )
  if (sessions.length === 0) {
    lastRollupById.delete(workstreamId)
    return EMPTY_ROLLUP
  }
  const rollup = rollupWorkstream({
    memberSessions: sessions,
    openEscalationSessionIds: new Set(
      sessions.filter((session) => hasPendingAsk(state, session.paneKey)).map((s) => s.sessionId)
    )
  })
  const previous = lastRollupById.get(workstreamId)
  if (
    previous &&
    previous.needsYou === rollup.needsYou &&
    previous.working === rollup.working &&
    previous.done === rollup.done
  ) {
    return previous
  }
  lastRollupById.set(workstreamId, rollup)
  return rollup
}

export type WorkstreamLiaisonView = 'running' | 'starting' | 'restarting' | 'stopped' | 'disabled'

export const SETTLED_DECISIONS_SHOWN = 20

const NO_DECISIONS: readonly Decision[] = []
const NO_RULES: readonly StandingRule[] = []

const decisionsViewCache = new WeakMap<readonly Decision[], readonly Decision[]>()
const activeRulesCache = new WeakMap<readonly StandingRule[], readonly StandingRule[]>()

function settledAt(decision: Decision): string {
  return decision.settlement?.at ?? decision.updatedAt
}

/** Decisions waiting on you (oldest first), then the 20 most recently settled. Same array identity until the record's decisions change. */
export function selectWorkstreamDecisions(
  state: WorkstreamsSelectorState,
  workstreamId: string
): readonly Decision[] {
  const decisions = workstreamsByIdOf(state)[workstreamId]?.decisions
  if (!decisions || decisions.length === 0) {
    return NO_DECISIONS
  }
  const cached = decisionsViewCache.get(decisions)
  if (cached) {
    return cached
  }
  const waiting = decisions
    .filter((decision) => decision.state === 'waiting-on-you')
    .sort((a, b) => a.number - b.number)
  const settled = decisions
    .filter((decision) => decision.state === 'settled')
    .sort((a, b) => settledAt(b).localeCompare(settledAt(a)) || b.number - a.number)
    .slice(0, SETTLED_DECISIONS_SHOWN)
  const view = [...waiting, ...settled]
  decisionsViewCache.set(decisions, view)
  return view
}

export function selectWaitingDecisionCount(
  state: WorkstreamsSelectorState,
  workstreamId: string
): number {
  return (workstreamsByIdOf(state)[workstreamId]?.decisions ?? NO_DECISIONS).filter(
    (decision) => decision.state === 'waiting-on-you'
  ).length
}

/** Standing rules that have not been removed, in the order they were added. */
export function selectActiveRules(
  state: WorkstreamsSelectorState,
  workstreamId: string
): readonly StandingRule[] {
  const rules = workstreamsByIdOf(state)[workstreamId]?.rules
  if (!rules || rules.length === 0) {
    return NO_RULES
  }
  const cached = activeRulesCache.get(rules)
  if (cached) {
    return cached
  }
  const active = rules.filter((rule) => rule.removedAt === null)
  activeRulesCache.set(rules, active)
  return active
}

/** The liaison's lifecycle as the dashboard shows it; 'disabled' when the workstream has it switched off. */
export function selectLiaisonState(
  state: WorkstreamsSelectorState,
  workstreamId: string
): WorkstreamLiaisonView {
  const workstream = workstreamsByIdOf(state)[workstreamId]
  if (!workstream || workstream.settings.liaisonEnabled !== true) {
    return 'disabled'
  }
  return workstream.liaison?.state ?? 'starting'
}

function hostHasCapability(
  state: Partial<Pick<AppState, 'runtimeStatusByEnvironmentId'>>,
  hostId: string,
  capability: string
): boolean {
  const host = parseExecutionHostId(hostId)
  if (host?.kind === 'local') { return true }
  if (host?.kind !== 'runtime') { return false }
  return state.runtimeStatusByEnvironmentId?.get(host.environmentId)?.status?.capabilities?.includes(capability) === true
}

/** Whether the host that owns the workstream advertises the liaison; this machine always does. */
export function selectWorkstreamLiaisonCapable(
  state: Pick<AppState, 'runtimeStatusByEnvironmentId'>,
  hostId: string
): boolean {
  return hostHasCapability(state, hostId, WORKSTREAM_LIAISON_RUNTIME_CAPABILITY)
}

/** Whether the host that owns the workstream advertises workstream pipelines; this machine always does. */
export function selectWorkstreamPipelinesCapable(
  state: Partial<Pick<AppState, 'runtimeStatusByEnvironmentId'>>,
  hostId: string
): boolean {
  return hostHasCapability(state, hostId, WORKSTREAM_PIPELINES_RUNTIME_CAPABILITY)
}

export type WorkstreamStageSummary = {
  run: PipelineRun
  stage: PipelineStage
  state: StageRunState
  index: number
  total: number
}

/** One stage from the workstream's pipeline run by stage id (or current stage when omitted), or null. */
export function selectStageSummaryById(
  workstream: Workstream,
  stageId?: string | null
): WorkstreamStageSummary | null {
  const run = workstream.pipelineRun
  const targetId = stageId ?? run?.currentStageId
  if (!run || !targetId) { return null }
  const stages = run.definition.stages
  const index = stages.findIndex((candidate) => candidate.id === targetId)
  const stage = index !== -1 ? stages[index] : undefined
  const state = stage ? run.stages[stage.id] : undefined
  return stage && state ? { run, stage, state, index, total: stages.length } : null
}

/** The active stage in the workstream's pipeline run, or null when no pipeline or current stage exists. */
export function selectCurrentPipelineStage(workstream: Workstream): WorkstreamStageSummary | null {
  return workstream.pipelineRun?.currentStageId
    ? selectStageSummaryById(workstream, workstream.pipelineRun.currentStageId)
    : null
}

export type WorkstreamOwnerState = Partial<Pick<AppState, 'workstreamOwnerEnvironmentById'>>

/**
 * The host id that locates the workstream's home from this client. A paired host serializes its
 * own local host as the record's home, so the environment the record was hydrated from stands in.
 */
export function selectWorkstreamHomeHostId(
  state: WorkstreamOwnerState,
  workstream: Pick<Workstream, 'id' | 'home'>
): string {
  const environmentId = state.workstreamOwnerEnvironmentById?.[workstream.id]
  return environmentId ? toRuntimeExecutionHostId(environmentId) : workstream.home.hostId
}

/** Whether the workstream opens its dashboard instead of the orchestrator: an unarchived workstream on a host that advertises the liaison, whether or not the liaison is switched on. */
export function selectWorkstreamHasDashboard(
  state: WorkstreamsSelectorState &
    WorkstreamOwnerState &
    Pick<AppState, 'runtimeStatusByEnvironmentId'>,
  workstreamId: string
): boolean {
  const workstream = workstreamsByIdOf(state)[workstreamId]
  return (
    workstream !== undefined &&
    workstream.archivedAt === null &&
    selectWorkstreamLiaisonCapable(state, selectWorkstreamHomeHostId(state, workstream))
  )
}

/** The single status the workstream's dashboard row shows, in priority order. */
export type WorkstreamRowSignal =
  | { kind: 'needs-you'; count: number }
  | { kind: 'liaison-down' }
  | { kind: 'working' }
  | { kind: 'idle' }

const LIAISON_DOWN_SIGNAL: WorkstreamRowSignal = { kind: 'liaison-down' }
const WORKING_SIGNAL: WorkstreamRowSignal = { kind: 'working' }
const IDLE_SIGNAL: WorkstreamRowSignal = { kind: 'idle' }

const lastNeedsYouSignalById = new Map<string, WorkstreamRowSignal>()

function homeSessionIsWorking(state: WorkstreamSessionState, workstream: Workstream): boolean {
  const sessionIds = new Set<string>()
  for (const sessionId of [
    workstream.orchestrator.agentSessionId,
    workstream.liaison?.agentSessionId
  ]) {
    if (sessionId) {
      sessionIds.add(sessionId)
    }
  }
  if (sessionIds.size === 0) {
    return false
  }
  return computeMemberSessions(state, workstream, { extraSessionIds: sessionIds }).some(
    (session) => sessionIds.has(session.sessionId) && session.phase === 'working'
  )
}

/**
 * What the dashboard row shows: decisions and worker sessions waiting on you, then a liaison that
 * is on but stopped, then any session working, else nothing. Same object while the signal holds.
 */
export function selectWorkstreamRowSignal(
  state: WorkstreamSessionState,
  workstream: Workstream
): WorkstreamRowSignal {
  const rollup = selectWorkstreamRollup(state, workstream.id)
  const needsYou = rollup.needsYou + selectWaitingDecisionCount(state, workstream.id)
  if (needsYou > 0) {
    const previous = lastNeedsYouSignalById.get(workstream.id)
    if (previous?.kind === 'needs-you' && previous.count === needsYou) {
      return previous
    }
    const next: WorkstreamRowSignal = { kind: 'needs-you', count: needsYou }
    lastNeedsYouSignalById.set(workstream.id, next)
    return next
  }
  lastNeedsYouSignalById.delete(workstream.id)
  if (selectLiaisonState(state, workstream.id) === 'stopped') {
    return LIAISON_DOWN_SIGNAL
  }
  if (rollup.working > 0 || homeSessionIsWorking(state, workstream)) {
    return WORKING_SIGNAL
  }
  return IDLE_SIGNAL
}
