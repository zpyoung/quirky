import type { AppState } from '@/store/types'
import { getRemoteRuntimePtyEnvironmentId } from '@/runtime/runtime-terminal-stream'
import {
  DASHBOARD_MAX_LABEL_LENGTH,
  type DashboardCardHostKind,
  type DashboardCardWorkspaceKind
} from '../../../../shared/dashboard-snapshot'
import type { RepoIcon } from '../../../../shared/repo-icon'
import {
  getWorktreeExecutionHostId,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host'
import { folderWorkspaceToWorktree } from '../../../../shared/folder-workspace-worktree'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/constants'
import { floatingWorkspaceToWorktree } from '../../../../shared/floating-workspace-worktree'
import { getHostDisplayLabelOverrides } from '../../../../shared/host-setting-overrides'
import { isFolderRepo } from '../../../../shared/repo-kind'
import { parseAppSshPtyId } from '../../../../shared/ssh-pty-id'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { dashboardSessionWorktree } from './dashboard-session-workspaces'

export type ActiveDashboardWorkspace = {
  projectId: string
  projectName: string
  repo: AppState['repos'][number] | null
  repoIcon: RepoIcon | null
  worktree: AppState['worktreesByRepo'][string][number] & { parentWorktreeId?: string | null }
  workspaceKind: DashboardCardWorkspaceKind
  remoteHostKind: Extract<DashboardCardHostKind, 'ssh' | 'remote'> | null
  hostLabel?: string
  sessionOnly?: true
}

/** Inventory and floating-tab inputs, plus detected metadata for session-backed locators.
 *  The count-only workspace memo must cover these inputs and the supplied session ids. */
export type DashboardWorkspaceState = Pick<AppState, 'repos' | 'worktreesByRepo'> &
  Partial<
    Pick<
      AppState,
      | 'folderWorkspaces'
      | 'projectGroups'
      | 'tabsByWorktree'
      | 'unifiedTabsByWorktree'
      | 'runtimeEnvironments'
      | 'settings'
      | 'sshTargetLabels'
      | 'detectedWorktreesByRepo'
    >
  >

function buildHostLabelLookup(
  state: DashboardWorkspaceState
): ReadonlyMap<ExecutionHostId, string> {
  const labels = new Map<ExecutionHostId, string>()
  for (const [targetId, label] of state.sshTargetLabels ?? []) {
    labels.set(toSshExecutionHostId(targetId), label)
  }
  for (const environment of state.runtimeEnvironments ?? []) {
    labels.set(toRuntimeExecutionHostId(environment.id), environment.name)
  }
  for (const [hostId, label] of getHostDisplayLabelOverrides(state.settings)) {
    labels.set(hostId, label)
  }
  return labels
}

function remoteHostKind(
  connectionId: string | null | undefined,
  executionHostId: string | null | undefined
): ActiveDashboardWorkspace['remoteHostKind'] {
  if (connectionId || executionHostId?.startsWith('ssh:')) {
    return 'ssh'
  }
  return executionHostId && executionHostId !== 'local' ? 'remote' : null
}

export function collectActiveDashboardWorkspaces(
  state: DashboardWorkspaceState,
  includeMapMetadata = true,
  sessionWorkspaceIds: readonly string[] = []
): ActiveDashboardWorkspace[] {
  const workspaces: ActiveDashboardWorkspace[] = []
  const seenWorkspaceIds = new Set<string>()
  let hostLabels: ReadonlyMap<ExecutionHostId, string> | null = null
  const resolveHostLabel = (executionHostId: ExecutionHostId): string | undefined => {
    const parsed = includeMapMetadata ? parseExecutionHostId(executionHostId) : null
    if (parsed?.kind !== 'ssh' && parsed?.kind !== 'runtime') {
      return undefined
    }
    hostLabels ??= buildHostLabelLookup(state)
    const label =
      hostLabels.get(executionHostId) ??
      (parsed.kind === 'ssh' ? parsed.targetId : parsed.environmentId)
    return label.length > DASHBOARD_MAX_LABEL_LENGTH
      ? label.slice(0, DASHBOARD_MAX_LABEL_LENGTH)
      : label
  }

  const addRepoWorktree = (
    repo: AppState['repos'][number],
    worktree: ActiveDashboardWorkspace['worktree'],
    sessionOnly = false
  ): void => {
    seenWorkspaceIds.add(worktree.id)
    if (worktree.isArchived) {
      return
    }
    const executionHostId = includeMapMetadata
      ? getWorktreeExecutionHostId(worktree, repo)
      : undefined
    const workspaceHostLabel = executionHostId ? resolveHostLabel(executionHostId) : undefined
    workspaces.push({
      projectId: repo.id,
      projectName: repo.displayName,
      repo,
      repoIcon: repo.repoIcon ?? null,
      worktree,
      workspaceKind: includeMapMetadata && isFolderRepo(repo) ? 'folder' : 'worktree',
      remoteHostKind: remoteHostKind(undefined, executionHostId),
      ...(sessionOnly ? { sessionOnly: true as const } : {}),
      ...(workspaceHostLabel ? { hostLabel: workspaceHostLabel } : {})
    })
  }
  for (const repo of state.repos ?? []) {
    for (const worktree of state.worktreesByRepo?.[repo.id] ?? []) {
      addRepoWorktree(repo, worktree)
    }
  }
  for (const worktreeId of sessionWorkspaceIds) {
    if (seenWorkspaceIds.has(worktreeId)) {
      continue
    }
    const repoId = getRepoIdFromWorktreeId(worktreeId)
    const repos = (state.repos ?? []).filter((repo) => repo.id === repoId)
    if (repos.length !== 1) {
      continue
    }
    const repo = repos[0]
    const detected =
      state.detectedWorktreesByRepo?.[repoId]?.worktrees.filter(
        (worktree) => worktree.id === worktreeId
      ) ?? []
    const hosts = new Set(detected.map((worktree) => getWorktreeExecutionHostId(worktree, repo)))
    if (hosts.size > 1) {
      continue
    }
    const worktree = detected[0] ?? dashboardSessionWorktree(repo, worktreeId)
    if (worktree) {
      addRepoWorktree(repo, worktree, true)
    }
  }

  const projectGroupsById = new Map(
    (state.projectGroups ?? []).map((projectGroup) => [projectGroup.id, projectGroup])
  )
  for (const folderWorkspace of state.folderWorkspaces ?? []) {
    const worktree = folderWorkspaceToWorktree(folderWorkspace)
    if (folderWorkspace.isArchived || seenWorkspaceIds.has(worktree.id)) {
      continue
    }
    const projectGroup = projectGroupsById.get(folderWorkspace.projectGroupId)
    const workspaceHostLabel = includeMapMetadata
      ? resolveHostLabel(getWorktreeExecutionHostId(worktree, undefined))
      : undefined
    workspaces.push({
      projectId: `folder-workspace:${folderWorkspace.projectGroupId}`,
      projectName: projectGroup?.name ?? folderWorkspace.name,
      repo: null,
      repoIcon: null,
      worktree,
      workspaceKind: 'folder',
      remoteHostKind: includeMapMetadata
        ? remoteHostKind(
            folderWorkspace.connectionId ?? projectGroup?.connectionId,
            worktree.hostId ?? projectGroup?.executionHostId
          )
        : null,
      ...(workspaceHostLabel ? { hostLabel: workspaceHostLabel } : {})
    })
  }
  if (
    !seenWorkspaceIds.has(FLOATING_TERMINAL_WORKTREE_ID) &&
    (state.tabsByWorktree?.[FLOATING_TERMINAL_WORKTREE_ID] !== undefined ||
      state.unifiedTabsByWorktree?.[FLOATING_TERMINAL_WORKTREE_ID] !== undefined)
  ) {
    const worktree = floatingWorkspaceToWorktree('')
    workspaces.push({
      projectId: FLOATING_TERMINAL_WORKTREE_ID,
      projectName: worktree.displayName,
      repo: null,
      repoIcon: null,
      worktree,
      workspaceKind: 'folder',
      remoteHostKind: null
    })
  }
  return workspaces
}

export function dashboardCardHostKind(
  workspace: ActiveDashboardWorkspace,
  ptyId: string | null
): DashboardCardHostKind {
  if (workspace.remoteHostKind) {
    return workspace.remoteHostKind
  }
  if (ptyId && parseAppSshPtyId(ptyId)) {
    return 'ssh'
  }
  if (ptyId && getRemoteRuntimePtyEnvironmentId(ptyId)) {
    return 'remote'
  }
  return 'local'
}

export function dashboardCardMapWorkspaceMetadata(
  workspace: ActiveDashboardWorkspace,
  ptyId: string | null
): {
  hostKind: DashboardCardHostKind
  executionHostId: ExecutionHostId
  workspaceKind: DashboardCardWorkspaceKind
  hostLabel?: string
} {
  return {
    hostKind: dashboardCardHostKind(workspace, ptyId),
    executionHostId: getWorktreeExecutionHostId(workspace.worktree, workspace.repo ?? undefined),
    workspaceKind: workspace.workspaceKind,
    ...(workspace.hostLabel ? { hostLabel: workspace.hostLabel } : {})
  }
}
