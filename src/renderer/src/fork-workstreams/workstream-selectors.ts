import type { WorkspaceKey } from '../../../shared/folder-workspace-types'
import type { ProjectGroup } from '../../../shared/project-group-types'
import { isTerminalAskStatus } from '../../../shared/fork-ask-question-tool/ask-answer-envelope'
import { formatAgentTypeLabel } from '../../../shared/agent-type-label'
import {
  rollupWorkstream,
  type RollupSessionPhase
} from '../../../shared/fork-workstreams/workstream-rollup'
import { buildWorkstreamDiversion } from '../../../shared/fork-workstreams/workstream-sidebar-diversion'
import type {
  Workstream,
  WorkstreamRollup
} from '../../../shared/fork-workstreams/workstream-types'
import { isStructuredTab } from '../../../shared/structured-agent-session-tab'
import { structuredAgentSessionPaneKey } from '../../../shared/structured-agent-session-projection'
import { parseWorkspaceKey } from '../../../shared/workspace-scope'
import type { DashboardBucket } from '../../../shared/dashboard-snapshot'
import {
  dashboardRowBucketProjection,
  readAgentRowTurnRecords
} from '@/components/dashboard/dashboard-row-bucket'
import {
  createWorktreeAgentRowsCache,
  selectWorktreeAgentRowsCached
} from '@/components/dashboard/worktree-agent-rows-cache'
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
  Pick<
    AppState,
    | 'agentStatusByPaneKey'
    | 'migrationUnsupportedByPtyId'
    | 'retainedAgentsByPaneKey'
    | 'acknowledgedAgentsByPaneKey'
    | 'runtimeAgentOrchestrationByPaneKey'
    | 'tabsByWorktree'
    | 'terminalLayoutsByTabId'
    | 'ptyIdsByTabId'
    | 'runtimePaneTitlesByTabId'
    | 'pendingAsksByPaneKey'
    | 'agentStatusEpoch'
  > &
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

function computeMemberSessions(
  state: WorkstreamSessionState,
  workstream: Workstream
): WorkstreamMemberSession[] {
  const turnRecords = readAgentRowTurnRecords(state)
  const now = Date.now()
  const sessions: WorkstreamMemberSession[] = []
  const orchestratorSessionId = workstream.orchestrator.agentSessionId
  for (const { workspaceKey, hostId } of workspacesOf(workstream)) {
    // earlier orchestrator sessions stay in the home folder after a restart; only the current one belongs
    const isHome =
      workspaceKey === workstream.home.workspaceKey && hostId === workstream.home.hostId
    const belongs = (sessionId: string): boolean => !isHome || sessionId === orchestratorSessionId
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
