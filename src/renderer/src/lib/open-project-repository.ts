import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { getRepoExecutionHostId } from '../../../shared/execution-host'
import type { Repo } from '../../../shared/repo-types'
import type { Worktree } from '../../../shared/worktree/types'
import { getWorktreeHostIdentity } from '../../../shared/worktree/host-qualified-identity'
import { getWorktreeVisitTimestamp } from '../../../shared/worktree/visit-recency'
import { browserLinkUrlIdentity } from './browser-link-destination'
import { beginLinkOpenRequest } from './link-open-request'
import { isTwinWorkspace } from './resolve-owner'
import { openWorkspaceBrowserTabForLink } from './workspace-browser-tab-open'
import { isExecutionHostAliasForWorktree } from './worktree-execution-host-alias'

function projectBrowserUnavailable(): Error {
  return new Error(
    translate(
      'projectRepository.browserUnavailable',
      'Workspace browser unavailable. Reconnect and try again.'
    )
  )
}

export class ProjectWorkspaceUnavailableError extends Error {
  constructor() {
    super('Project workspace unavailable.')
  }
}

export async function openProjectRepository(repo: Repo, url: string): Promise<void> {
  const state = useAppStore.getState()
  const hostId = getRepoExecutionHostId(repo)
  const project = state.repos.find(
    (row) => row.id === repo.id && getRepoExecutionHostId(row) === hostId
  )
  const unselected = { ...state, activeWorkspaceExecutionHostId: null }
  let active: Worktree | undefined
  let recent: Worktree | undefined
  let lastVisit = -Infinity
  let main: Worktree | undefined
  if (project && project.kind !== 'folder') {
    for (const row of state.worktreesByRepo[project.id] ?? []) {
      if (
        row.repoId !== project.id ||
        row.isArchived ||
        row.isBare ||
        !isExecutionHostAliasForWorktree(hostId, row)
      ) {
        continue
      }
      const selectedHost = state.activeWorkspaceExecutionHostId
      const isTwin = isTwinWorkspace(unselected, row.id)
      if (state.activeWorktreeId === row.id && (selectedHost ? selectedHost === hostId : !isTwin)) {
        active = row
        break
      }
      const visitOwner = { id: row.id, hostId }
      // Legacy bare-id visits cannot tell us which copy was used.
      const visit =
        isTwin && state.lastVisitedAtByWorktreeId[getWorktreeHostIdentity(visitOwner)] === undefined
          ? undefined
          : getWorktreeVisitTimestamp(state.lastVisitedAtByWorktreeId, visitOwner)
      if (visit !== undefined && visit > lastVisit) {
        recent = row
        lastVisit = visit
      }
      if (row.isMainWorktree) {
        main ??= row
      }
    }
  }
  const target = active ?? recent ?? main
  if (!target) {
    throw new ProjectWorkspaceUnavailableError()
  }
  const identity = browserLinkUrlIdentity(url)
  const homepage = identity && new URL(identity)
  if (!homepage || homepage.search || homepage.hash) {
    throw projectBrowserUnavailable()
  }
  const outcome = await openWorkspaceBrowserTabForLink({
    workspaceId: target.id,
    projectRepositoryHostId: hostId,
    url: homepage.href,
    intent: { kind: 'url' },
    linkContext: { linkIntent: null, isCurrentRequest: beginLinkOpenRequest() }
  })
  if (outcome.status !== 'opened' && outcome.status !== 'superseded') {
    throw projectBrowserUnavailable()
  }
}
