import { useMemo } from 'react'
import { Workflow } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host'
import type { Repo } from '../../../../shared/repo-types'
import type { Workstream } from '../../../../shared/fork-workstreams/workstream-types'
import { isStructuredTab } from '../../../../shared/structured-agent-session-tab'
import { worktreeWorkspaceKey } from '../../../../shared/workspace-scope'
import {
  selectWorkstreamHasDashboard,
  selectWorkstreamHomeHostId,
  selectWorkstreamIdForWorkspace
} from '../../fork-workstreams/workstream-selectors'
import { openWorkstreamHome } from './workstream-home-navigation'
import { workspaceIdFromKey } from './workstream-sidebar-rows'

const LOCAL_REPO_IDENTITY = /^repo:(.+)@[^@]*$/

/**
 * Short repo name for a member's stable repo identity (`host/owner/repo`, or `repo:<id>@<host>`
 * when the repo has no remote). Null when nothing readable can be derived.
 */
export function workstreamRepoLabel(
  identity: string | null,
  repos: readonly Pick<Repo, 'id' | 'displayName'>[]
): string | null {
  if (!identity) {
    return null
  }
  const local = LOCAL_REPO_IDENTITY.exec(identity)
  if (local) {
    return repos.find((repo) => repo.id === local[1])?.displayName ?? null
  }
  return identity.replace(/\/+$/, '').split('/').pop() || null
}

type BreadcrumbTarget = {
  workstream: Workstream
  trailing: string | null
}

/**
 * Paired hosts serialize their own local host in each record's claims; this re-addresses those
 * claims to the environment the record came from, so they match the host the client selects.
 */
function claimsOnOwningHosts(
  workstreamsById: Record<string, Workstream>,
  ownerEnvironmentById: Record<string, string> | undefined
): Record<string, Workstream> {
  if (!ownerEnvironmentById || Object.keys(ownerEnvironmentById).length === 0) {
    return workstreamsById
  }
  return Object.fromEntries(
    Object.entries(workstreamsById).map(([id, workstream]) => {
      if (!ownerEnvironmentById[id]) {
        return [id, workstream]
      }
      const ownerHostId = selectWorkstreamHomeHostId(
        { workstreamOwnerEnvironmentById: ownerEnvironmentById },
        workstream
      )
      return [
        id,
        {
          ...workstream,
          home: { ...workstream.home, hostId: ownerHostId },
          members: workstream.members.map((member) =>
            member.hostId === LOCAL_EXECUTION_HOST_ID ? { ...member, hostId: ownerHostId } : member
          )
        }
      ]
    })
  )
}

/** Strip above the workspace body whose chip leads from a member workspace, or the orchestrator's chat, back to its workstream. */
export function WorkstreamBreadcrumb(): React.JSX.Element | null {
  const rawWorkstreamsById = useAppStore((s) => s.workstreamsById)
  const ownerEnvironmentById = useAppStore((s) => s.workstreamOwnerEnvironmentById)
  const activeWorkspaceKey = useAppStore((s) => s.activeWorkspaceKey)
  const activeWorktreeId = useAppStore((s) => s.activeWorktreeId)
  const activeHostId = useAppStore((s) => s.activeWorkspaceExecutionHostId)
  const repos = useAppStore((s) => s.repos)
  const unifiedTabsByWorktree = useAppStore((s) => s.unifiedTabsByWorktree)
  const groupsByWorktree = useAppStore((s) => s.groupsByWorktree)
  const activeGroupIdByWorktree = useAppStore((s) => s.activeGroupIdByWorktree)

  const workspaceKey =
    activeWorkspaceKey ?? (activeWorktreeId ? worktreeWorkspaceKey(activeWorktreeId) : null)
  const hostId = activeHostId ?? LOCAL_EXECUTION_HOST_ID
  const workstreamsById = useMemo(
    () => claimsOnOwningHosts(rawWorkstreamsById, ownerEnvironmentById),
    [rawWorkstreamsById, ownerEnvironmentById]
  )

  const workstream = useMemo(() => {
    if (!workspaceKey) {
      return null
    }
    const workstreamId = selectWorkstreamIdForWorkspace({ workstreamsById }, hostId, workspaceKey)
    return workstreamId ? (workstreamsById[workstreamId] ?? null) : null
  }, [hostId, workspaceKey, workstreamsById])

  const orchestratorFocused = useMemo(() => {
    const sessionId = workstream?.orchestrator.agentSessionId
    if (!workstream || !sessionId || workstream.home.workspaceKey !== workspaceKey) {
      return false
    }
    const homeId = workspaceIdFromKey(workstream.home.workspaceKey)
    const groupId = activeGroupIdByWorktree[homeId]
    const activeTabId = (groupsByWorktree[homeId] ?? []).find(
      (group) => group.id === groupId
    )?.activeTabId
    const tab = (unifiedTabsByWorktree[homeId] ?? []).find(
      (candidate) => candidate.id === activeTabId
    )
    return tab !== undefined && isStructuredTab(tab) && tab.entityId === sessionId
  }, [activeGroupIdByWorktree, groupsByWorktree, unifiedTabsByWorktree, workspaceKey, workstream])

  const hasDashboard = useAppStore((s) =>
    workstream ? selectWorkstreamHasDashboard(s, workstream.id) : false
  )

  const target = useMemo((): BreadcrumbTarget | null => {
    if (!workstream) {
      return null
    }
    if (workstream.home.workspaceKey === workspaceKey) {
      return orchestratorFocused && hasDashboard
        ? {
            workstream,
            trailing: translate(
              'components.fork-workstreams.workstreams.orchestrator',
              'Orchestrator'
            )
          }
        : null
    }
    const member = workstream.members.find(
      (candidate) => candidate.workspaceKey === workspaceKey && candidate.hostId === hostId
    )
    return { workstream, trailing: workstreamRepoLabel(member?.repoIdentity ?? null, repos) }
  }, [hasDashboard, hostId, orchestratorFocused, repos, workspaceKey, workstream])

  if (!target) {
    return null
  }
  const { name } = target.workstream
  return (
    <div className="flex h-8 shrink-0 items-center border-b border-border px-2">
      <button
        type="button"
        className="inline-flex h-6 min-w-0 max-w-[280px] shrink-0 cursor-pointer items-center gap-1.5 self-center rounded-md border border-primary/30 bg-primary/10 px-2 text-xs font-medium text-primary outline-none transition-colors [-webkit-app-region:no-drag] hover:bg-primary/15 focus-visible:ring-[3px] focus-visible:ring-ring/50"
        aria-label={translate(
          'components.fork-workstreams.dialogs.breadcrumb.open',
          'Open workstream {{name}}',
          { name }
        )}
        onClick={() => openWorkstreamHome(target.workstream)}
      >
        <Workflow className="size-3 shrink-0" aria-hidden="true" />
        <span className="truncate">{name}</span>
        {target.trailing ? (
          <span className="shrink-0 font-normal text-primary/70">/ {target.trailing}</span>
        ) : null}
      </button>
    </div>
  )
}
