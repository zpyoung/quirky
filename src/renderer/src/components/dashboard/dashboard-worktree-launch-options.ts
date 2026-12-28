import type { AppState } from '@/store/types'
import { parseExecutionHostId, type ExecutionHostId } from '../../../../shared/execution-host'
import {
  DASHBOARD_MAX_LAUNCH_WORKTREES,
  type DashboardCard,
  type DashboardWorkspace
} from '../../../../shared/dashboard-snapshot'
import { isTuiAgent } from '../../../../shared/tui-agent-config'
import {
  filterEnabledTuiAgents,
  TUI_AGENT_AUTO_PICK_ORDER
} from '../../../../shared/tui-agent-selection'
import type { TuiAgent } from '../../../../shared/tui-agent'
import { isFloatingWorkspaceId } from '../../../../shared/floating-workspace-worktree'
import { parseWorkspaceKey } from '../../../../shared/workspace-scope'
import { getRuntimeAgentInventoryKey } from '@/store/slices/runtime-agent-inventory-key'
import { PI_BOLT_AGENT_ID } from '../../../../shared/plugins/pi-bolt-agent-id'
import {
  buildAgentLaunchRouteInput,
  workspaceKindForWorktreeId
} from '@/lib/agent-launch-route-input'
import { chatProviderAgents } from '@/lib/chat-provider-agents'
import { structuredAgentLaunchSupport } from '@/lib/agent-launch-routing'
import { readPluginAgentStatus } from '@/lib/plugin-agent-host-status'
import type { DashboardCardTerminalInputState } from './dashboard-card-terminal-input'

export type DashboardLaunchDetectionState = Pick<
  AppState,
  | 'detectedAgentIds'
  | 'folderWorkspaces'
  | 'projectGroups'
  | 'remoteDetectedAgentIds'
  | 'runtimeDetectedAgentIds'
>

type DashboardLaunchOptionState = Pick<AppState, 'repos' | 'settings' | 'worktreesByRepo'> &
  Partial<DashboardLaunchDetectionState>

type DashboardPiBoltActiveHostState = {
  activeWorktreeId?: string | null
  activeWorkspaceExecutionHostId?: ExecutionHostId | null
}

type DashboardPiBoltLaunchOptionState = DashboardLaunchOptionState & {
  [K in keyof DashboardCardTerminalInputState]?: DashboardCardTerminalInputState[K]
} & DashboardPiBoltActiveHostState

type DashboardLaunchCatalog = {
  foldersById: Map<string, AppState['folderWorkspaces'][number]>
  groupsById: Map<string, AppState['projectGroups'][number]>
  reposById: Map<string, AppState['repos'][number]>
  worktreesByRepoAndId: Map<string, Map<string, AppState['worktreesByRepo'][string][number]>>
}

function buildDashboardLaunchCatalog(state: DashboardLaunchOptionState): DashboardLaunchCatalog {
  return {
    foldersById: new Map((state.folderWorkspaces ?? []).map((folder) => [folder.id, folder])),
    groupsById: new Map((state.projectGroups ?? []).map((group) => [group.id, group])),
    reposById: new Map((state.repos ?? []).map((repo) => [repo.id, repo])),
    worktreesByRepoAndId: new Map(
      Object.entries(state.worktreesByRepo ?? {}).map(([repoId, worktrees]) => [
        repoId,
        new Map(worktrees.map((worktree) => [worktree.id, worktree]))
      ])
    )
  }
}

// Why the host-default fallback: a card can render before any launch surface probed its workspace.
function runtimeAgentsForWorkspace(
  state: DashboardLaunchOptionState,
  environmentId: string,
  worktreeId: string
): readonly TuiAgent[] {
  const agents = state.runtimeDetectedAgentIds
  return (
    agents?.[getRuntimeAgentInventoryKey(environmentId, worktreeId)] ??
    agents?.[environmentId] ??
    []
  )
}

function detectedAgentsForWorktree(
  state: DashboardLaunchOptionState,
  worktreeId: string,
  repoId: string,
  catalog: DashboardLaunchCatalog
): readonly TuiAgent[] {
  const workspaceScope = parseWorkspaceKey(worktreeId)
  if (workspaceScope?.type === 'folder') {
    const folder = catalog.foldersById.get(workspaceScope.folderWorkspaceId)
    const group = folder ? catalog.groupsById.get(folder.projectGroupId) : undefined
    const host = parseExecutionHostId(group?.executionHostId)
    if (host?.kind === 'runtime') {
      return runtimeAgentsForWorkspace(state, host.environmentId, worktreeId)
    }
    const connectionId = folder?.connectionId ?? group?.connectionId
    return connectionId ? (state.remoteDetectedAgentIds?.[connectionId] ?? []) : []
  }

  const worktree = catalog.worktreesByRepoAndId.get(repoId)?.get(worktreeId)
  const repo = catalog.reposById.get(worktree?.repoId ?? repoId)
  const host = parseExecutionHostId(worktree?.hostId ?? repo?.executionHostId)
  if (host?.kind === 'runtime') {
    return runtimeAgentsForWorkspace(state, host.environmentId, worktreeId)
  }
  const connectionId = host?.kind === 'ssh' ? host.targetId : repo?.connectionId
  return connectionId
    ? (state.remoteDetectedAgentIds?.[connectionId] ?? [])
    : (state.detectedAgentIds ?? [])
}

/** Host-detected choices plus providers already proven to run in the workspace. */
export function buildDashboardWorktreeLaunchOptions(
  state: DashboardLaunchOptionState,
  cards: readonly DashboardCard[],
  workspaces: readonly DashboardWorkspace[] = []
): Record<string, TuiAgent[]> {
  const catalog = buildDashboardLaunchCatalog(state)
  const cardsByWorktreeId = new Map<string, DashboardCard[]>()
  const repoIdByWorktreeId = dashboardLaunchRepoIds(cards, workspaces)
  for (const card of cards) {
    const existing = cardsByWorktreeId.get(card.worktreeId)
    if (existing) {
      existing.push(card)
    } else {
      cardsByWorktreeId.set(card.worktreeId, [card])
    }
  }

  const result: Record<string, TuiAgent[]> = {}
  for (const { worktreeId, repoId } of dashboardLaunchWorktreeEntries(repoIdByWorktreeId)) {
    const worktreeCards = cardsByWorktreeId.get(worktreeId) ?? []
    const available = new Set<TuiAgent>(
      detectedAgentsForWorktree(state, worktreeId, repoId, catalog)
    )
    for (const card of worktreeCards) {
      if (isTuiAgent(card.agentType)) {
        available.add(card.agentType)
      }
    }
    const enabled = filterEnabledTuiAgents(
      TUI_AGENT_AUTO_PICK_ORDER.filter((agent) => available.has(agent)),
      state.settings?.disabledTuiAgents
    )
    const preferred = state.settings?.defaultTuiAgent
    result[worktreeId] =
      preferred && preferred !== 'blank' && enabled.includes(preferred)
        ? [preferred, ...enabled.filter((agent) => agent !== preferred)]
        : enabled
  }
  return result
}

function dashboardLaunchRepoIds(
  cards: readonly DashboardCard[],
  workspaces: readonly DashboardWorkspace[]
) {
  const repoIdByWorktreeId = new Map(
    workspaces.map((workspace) => [workspace.worktreeId, workspace.repoId])
  )
  for (const card of cards) {
    repoIdByWorktreeId.set(card.worktreeId, card.repoId)
  }
  return repoIdByWorktreeId
}

function dashboardLaunchWorktreeEntries(repoIdByWorktreeId: {
  entries(): Iterable<[string, string]>
}) {
  const entries: { worktreeId: string; repoId: string }[] = []
  for (const [worktreeId, repoId] of repoIdByWorktreeId.entries()) {
    if (isFloatingWorkspaceId(worktreeId)) {
      continue
    }
    // Past the validator's bound the snapshot itself would be rejected, so the
    // launcher goes quiet for the tail rather than taking the board down.
    if (entries.length >= DASHBOARD_MAX_LAUNCH_WORKTREES) {
      break
    }
    entries.push({ worktreeId, repoId })
  }
  return entries
}

const EMPTY_RUNTIME_STATUSES: AppState['runtimeStatusByEnvironmentId'] = new Map()

function isPiBoltLaunchableOnWorktree(
  state: DashboardPiBoltLaunchOptionState,
  worktreeId: string,
  launchableByHost: Record<string, boolean>
): boolean {
  if (state.settings?.chatPluginEnabled === false) {
    return false
  }
  if (state.settings?.nativeChatProviders?.[PI_BOLT_AGENT_ID] === false) {
    return false
  }
  const routeStore = {
    repos: state.repos ?? [],
    worktreesByRepo: state.worktreesByRepo ?? {},
    folderWorkspaces: state.folderWorkspaces ?? [],
    projectGroups: state.projectGroups ?? [],
    settings: state.settings ?? null,
    runtimeStatusByEnvironmentId: state.runtimeStatusByEnvironmentId,
    detectedWorktreesByRepo: state.detectedWorktreesByRepo,
    restoredRuntimeHostIdByWorkspaceSessionKey: state.restoredRuntimeHostIdByWorkspaceSessionKey,
    runtimeEnvironments: state.runtimeEnvironments,
    runtimeEnvironmentCatalogHydrated: state.runtimeEnvironmentCatalogHydrated,
    removedRuntimeEnvironmentIds: state.removedRuntimeEnvironmentIds,
    activeWorktreeId: state.activeWorktreeId,
    activeWorkspaceExecutionHostId: state.activeWorkspaceExecutionHostId
  }
  const workspace = { kind: workspaceKindForWorktreeId(worktreeId), worktreeId }
  const { executionHostId } = buildAgentLaunchRouteInput(routeStore, {
    agent: 'claude',
    workspace
  })
  let hostLaunchable = launchableByHost[executionHostId]
  if (hostLaunchable === undefined) {
    hostLaunchable =
      chatProviderAgents(executionHostId, routeStore.runtimeStatusByEnvironmentId).includes(
        PI_BOLT_AGENT_ID
      ) &&
      readPluginAgentStatus(
        {
          runtimeStatusByEnvironmentId:
            routeStore.runtimeStatusByEnvironmentId ?? EMPTY_RUNTIME_STATUSES
        },
        executionHostId,
        PI_BOLT_AGENT_ID
      ) === null
    launchableByHost[executionHostId] = hostLaunchable
  }
  if (!hostLaunchable) {
    return false
  }
  return structuredAgentLaunchSupport(
    buildAgentLaunchRouteInput(routeStore, { agent: PI_BOLT_AGENT_ID, workspace })
  ).supported
}

/** Workspaces whose execution host can run Quirky's Pi-Bolt plugin as a chat. */
export function buildDashboardPiBoltLaunchOptions(
  state: DashboardPiBoltLaunchOptionState,
  cards: readonly DashboardCard[],
  workspaces: readonly DashboardWorkspace[] = []
): Record<string, true> {
  const launchableByHost: Record<string, boolean> = {}
  const result: Record<string, true> = {}
  for (const { worktreeId } of dashboardLaunchWorktreeEntries(
    dashboardLaunchRepoIds(cards, workspaces)
  )) {
    if (isPiBoltLaunchableOnWorktree(state, worktreeId, launchableByHost)) {
      result[worktreeId] = true
    }
  }
  return result
}
