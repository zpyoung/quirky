import { useMemo } from 'react'
import { Workflow } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { activateAndRevealWorkspace } from '@/lib/worktree-activation'
import { useAppStore } from '@/store'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../../shared/execution-host'
import type { Repo } from '../../../../shared/repo-types'
import type { WorkstreamHome } from '../../../../shared/fork-workstreams/workstream-types'
import { parseWorkspaceKey, worktreeWorkspaceKey } from '../../../../shared/workspace-scope'
import { selectWorkstreamIdForWorkspace } from '../../fork-workstreams/workstream-selectors'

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

/** Brings a workstream's home workspace to the front; false when the home is not open on this client. */
export function focusWorkstreamHome(home: WorkstreamHome): boolean {
  const scope = parseWorkspaceKey(home.workspaceKey)
  if (!scope) {
    return false
  }
  const executionHostId = normalizeExecutionHostId(home.hostId) ?? undefined
  const workspaceId = scope.type === 'folder' ? home.workspaceKey : scope.worktreeId
  return activateAndRevealWorkspace(workspaceId, { executionHostId }) !== false
}

/** Strip above the workspace body whose chip leads from a member workspace back to its workstream home. */
export function WorkstreamBreadcrumb(): React.JSX.Element | null {
  const workstreamsById = useAppStore((s) => s.workstreamsById)
  const activeWorkspaceKey = useAppStore((s) => s.activeWorkspaceKey)
  const activeWorktreeId = useAppStore((s) => s.activeWorktreeId)
  const activeHostId = useAppStore((s) => s.activeWorkspaceExecutionHostId)
  const repos = useAppStore((s) => s.repos)

  const workspaceKey =
    activeWorkspaceKey ?? (activeWorktreeId ? worktreeWorkspaceKey(activeWorktreeId) : null)
  const hostId = activeHostId ?? LOCAL_EXECUTION_HOST_ID

  const target = useMemo(() => {
    if (!workspaceKey) {
      return null
    }
    const workstreamId = selectWorkstreamIdForWorkspace({ workstreamsById }, hostId, workspaceKey)
    const workstream = workstreamId ? workstreamsById[workstreamId] : undefined
    if (!workstream || workstream.home.workspaceKey === workspaceKey) {
      return null
    }
    const member = workstream.members.find(
      (candidate) => candidate.workspaceKey === workspaceKey && candidate.hostId === hostId
    )
    return {
      home: workstream.home,
      name: workstream.name,
      repoLabel: workstreamRepoLabel(member?.repoIdentity ?? null, repos)
    }
  }, [hostId, repos, workspaceKey, workstreamsById])

  if (!target) {
    return null
  }
  return (
    <div className="flex h-8 shrink-0 items-center border-b border-border px-2">
      <button
        type="button"
        className="inline-flex h-6 min-w-0 max-w-[280px] shrink-0 cursor-pointer items-center gap-1.5 self-center rounded-md border border-primary/30 bg-primary/10 px-2 text-xs font-medium text-primary outline-none transition-colors [-webkit-app-region:no-drag] hover:bg-primary/15 focus-visible:ring-[3px] focus-visible:ring-ring/50"
        aria-label={translate(
          'components.fork-workstreams.dialogs.breadcrumb.open',
          'Open workstream {{name}}',
          { name: target.name }
        )}
        onClick={() => focusWorkstreamHome(target.home)}
      >
        <Workflow className="size-3 shrink-0" aria-hidden="true" />
        <span className="truncate">{target.name}</span>
        {target.repoLabel ? (
          <span className="shrink-0 font-normal text-primary/70">/ {target.repoLabel}</span>
        ) : null}
      </button>
    </div>
  )
}
