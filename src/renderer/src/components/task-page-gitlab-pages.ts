import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/lib/ipc-error'
import { gitLabApiFor } from '@/runtime/gitlab-owner-api'
import { getRepoExecutionHostId } from '../../../shared/execution-host'
import type { GitLabMRInvolvement, GitLabWorkItem, MRListState } from '../../../shared/gitlab-types'
import { mapSettledWithConcurrency } from '../../../shared/map-with-concurrency'
import type { Repo } from '../../../shared/repo-types'
import type { GitLabDialogRepoSelector } from './gitlab-item-dialog/gitlab-item-dialog-types'
import { getTaskPageRepoSourceContext } from './task-page-source-context'

// Keep headroom under the foreground RPC limit for other callers on the same host.
export const GITLAB_TASK_FETCH_CONCURRENCY = 6

export type GitLabTaskPage = { repo: Repo; page: number }
export type GitLabTaskListFilter =
  | { view: 'issues'; assignedToMe: boolean }
  | { view: 'mrs'; state: MRListState; involvement: GitLabMRInvolvement | null }

type GitLabTaskPageReply = {
  items: GitLabWorkItem[]
  totalPages?: number
  error?: { type?: string; message: string }
}

export function gitLabTaskRepoSelector(repo: Repo): GitLabDialogRepoSelector {
  return {
    repoPath: repo.path,
    repoId: repo.id,
    sourceContext: getTaskPageRepoSourceContext(repo, 'gitlab'),
    repoOwnerExecutionHostId: getRepoExecutionHostId(repo)
  }
}

export async function fetchGitLabTaskPages(
  pages: readonly GitLabTaskPage[],
  filter: GitLabTaskListFilter,
  isCurrent: () => boolean
): Promise<{ items: GitLabWorkItem[]; next: GitLabTaskPage[]; errors: string[] }> {
  const results = await mapSettledWithConcurrency(
    pages,
    GITLAB_TASK_FETCH_CONCURRENCY,
    async ({ repo, page }) => {
      if (!isCurrent()) {
        return null
      }
      const selector = gitLabTaskRepoSelector(repo)
      const api = gitLabApiFor(selector)
      const result: GitLabTaskPageReply =
        filter.view === 'issues'
          ? await api.listIssues({
              ...selector,
              state: 'opened',
              assignee: filter.assignedToMe ? '@me' : undefined,
              limit: 50
            })
          : await api.listMRs({
              ...selector,
              state: filter.state,
              ...(filter.involvement ? { involvement: filter.involvement } : {}),
              page,
              perPage: 50
            })
      return result
    }
  )
  const items: GitLabWorkItem[] = []
  const next: GitLabTaskPage[] = []
  const errors: string[] = []
  for (const [index, result] of results.entries()) {
    const cursor = pages[index]
    if (result.status === 'rejected') {
      errors.push(
        readIpcErrorDetail(result.reason) ??
          translate(
            'auto.components.TaskPage.gitlabLoadFailed',
            'Could not load GitLab work items. Refresh to try again.'
          )
      )
      if (cursor.page > 1) {
        next.push(cursor)
      }
      continue
    }
    const response = result.value
    if (!response) {
      continue
    }
    const { repo, page } = cursor
    const repoHostId = getRepoExecutionHostId(repo)
    for (const item of response.items) {
      items.push({ ...item, repoId: repo.id, repoHostId })
    }
    if (response.error) {
      // A mixed selection can contain repositories that don't have a GitLab project.
      if (response.error.type !== 'not_found') {
        errors.push(response.error.message)
        if (page > 1) {
          next.push(cursor)
        }
      }
    } else if (
      filter.view === 'mrs' &&
      response.totalPages !== undefined &&
      response.totalPages > page
    ) {
      next.push({ repo, page: page + 1 })
    }
  }
  return { items, next, errors }
}

export function mergeGitLabTaskPages(
  previous: GitLabWorkItem[],
  page: GitLabWorkItem[]
): GitLabWorkItem[] {
  if (previous.length > 0) {
    const unique = new Map<string, GitLabWorkItem>()
    for (const rows of [previous, page]) {
      for (const row of rows) {
        unique.set(`${row.repoHostId}\0${row.repoId}\0${row.id}`, row)
      }
    }
    page = [...unique.values()]
  }
  return page.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
}
