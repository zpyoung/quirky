import type { MRListState } from '../../../src/shared/gitlab-types'
import type { RpcClient } from '../transport/rpc-client'
import { GITHUB_REPO_CONCURRENCY, GITLAB_PER_PAGE } from './mobile-tasks-options'
import { mapWithConcurrency } from './mobile-tasks-legacy-foundation'
import { createGitLabTask, taskTime } from './mobile-tasks-item-mapping'
import type { GitLabWorkItem, RepoSummary } from './mobile-tasks-provider-detail-types'
import { gitlabWorkItemSearchRead } from './mobile-task-source-search-operations'
import type { TaskItem } from './mobile-tasks-project-workspace-types'

type Cursor = { repo: RepoSummary; page: number }
type Row = Extract<TaskItem, { provider: 'gitlab' }>
type RepoPageRead = { items: Row[]; cursor: Cursor | null } | { error: string; cursor: Cursor }
export type MobileGitLabTaskPage = {
  items: Row[]
  next: Cursor[]
  failed: string[]
}

export async function fetchMobileGitLabTaskPages(
  client: RpcClient,
  cursors: Cursor[],
  state: MRListState,
  query: string | undefined,
  isCurrent: () => boolean
): Promise<MobileGitLabTaskPage> {
  const results = await mapWithConcurrency(
    cursors,
    GITHUB_REPO_CONCURRENCY,
    async (cursor): Promise<RepoPageRead | null> => {
      if (!isCurrent()) {
        return null
      }
      const { repo, page } = cursor
      try {
        const reply = await gitlabWorkItemSearchRead.request(client, {
          repo: `id:${repo.id}`,
          state,
          page,
          perPage: GITLAB_PER_PAGE,
          query
        })
        // SAFETY: the reply schema requires each field the row builder reads without a guard.
        const envelope = gitlabWorkItemSearchRead.interpret(reply) as {
          items: Array<Omit<GitLabWorkItem, 'repoId' | 'repoName'>>
          totalPages?: number
          error?: { type?: string; message: string }
        }
        if (envelope.error?.type && envelope.error.type !== 'not_found') {
          return { cursor, error: envelope.error.message ?? 'Failed to load GitLab tasks' }
        }
        return {
          items: envelope.items.map((item) => createGitLabTask(repo, item)),
          cursor: (envelope.totalPages ?? 0) > page ? { repo, page: page + 1 } : null
        }
      } catch (error) {
        return {
          cursor,
          error: error instanceof Error ? error.message : 'Failed to load GitLab tasks'
        }
      }
    }
  )
  const items: Row[] = []
  const next: Cursor[] = []
  const failed: string[] = []
  for (const result of results) {
    if (!result) {
      continue
    }
    if ('error' in result) {
      failed.push(result.error)
      if (result.cursor.page > 1) {
        next.push(result.cursor)
      }
    } else {
      items.push(...result.items)
      if (result.cursor) {
        next.push(result.cursor)
      }
    }
  }
  return { items, next, failed }
}

export function mergeMobileGitLabTaskPages(previous: readonly Row[], page: Row[]): Row[] {
  if (previous.length > 0) {
    const byKey = new Map(previous.map((row) => [row.key, row]))
    for (const row of page) {
      byKey.set(row.key, row)
    }
    page = [...byKey.values()]
  }
  return page.sort((a, b) => taskTime(b.updatedAt) - taskTime(a.updatedAt))
}
