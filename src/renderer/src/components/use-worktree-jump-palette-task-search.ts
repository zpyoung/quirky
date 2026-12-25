import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { useShallow } from 'zustand/react/shallow'
import { createCmdJTaskSearchRequests } from './cmd-j/task-search-requests'
import {
  isCmdJTaskSearchQuery,
  mergeCmdJTaskSearchResults,
  type CmdJTaskSearchResult
} from './cmd-j/task-search-results'
import type { WorktreeJumpPaletteStoreState } from './use-worktree-jump-palette-store-state'
import type { WorktreeJumpPaletteLocalState } from './use-worktree-jump-palette-local-state'
import type { WorktreeJumpPaletteFilter } from './use-worktree-jump-palette-filter'
import { getRepoExecutionHostId } from '../../../shared/execution-host'
import { usePaletteSearchRequests } from './use-palette-search-requests'

type Input = Pick<WorktreeJumpPaletteStoreState, 'visible' | 'repos' | 'settings'> &
  Pick<WorktreeJumpPaletteLocalState, 'query' | 'filter'> &
  Pick<WorktreeJumpPaletteFilter, 'hostOptions' | 'filterModel' | 'defaultHostId'>

export function useWorktreeJumpPaletteTaskSearch({
  visible,
  query,
  repos,
  settings,
  filter,
  hostOptions,
  filterModel,
  defaultHostId
}: Input) {
  const connectionScope = useAppStore(
    useShallow((state) => ({
      jira: state.jiraConnectionRevisions,
      linear: state.linearStatus,
      linearContext: state.linearStatusContextKey
    }))
  )
  const hostLabels = useMemo(
    () => new Map(hostOptions.map((host) => [host.id, host.label])),
    [hostOptions]
  )
  const effectiveFilter = {
    ...filter,
    hostIds: [
      ...new Set(
        filter.hostIds.flatMap((id) => [id, ...(filterModel.equivalentHostIdsById?.get(id) ?? [])])
      )
    ]
  }
  const requestKey = JSON.stringify([
    query.trim(),
    effectiveFilter,
    defaultHostId,
    settings?.visibleTaskProviders,
    repos.map((repo) => [
      repo.id,
      repo.path,
      getRepoExecutionHostId(repo),
      repo.gitRemoteIdentity,
      repo.ghAccount,
      repo.issueSourcePreference,
      repo.kind
    ]),
    connectionScope
  ])
  const { results, loading, failures, retry } = usePaletteSearchRequests<CmdJTaskSearchResult[]>({
    visible,
    enabled: visible && isCmdJTaskSearchQuery(query),
    requestKey,
    buildRequests: (signal) =>
      createCmdJTaskSearchRequests({
        query: query.trim(),
        repos,
        settings,
        accountBackedTaskSourceHostId: defaultHostId,
        filter: effectiveFilter,
        hostLabels,
        signal
      })
        // Account sources go first so many repositories cannot hold their results behind a long queue.
        .sort(
          (a, b) =>
            Number(a.provider === 'github' || a.provider === 'gitlab') -
            Number(b.provider === 'github' || b.provider === 'gitlab')
        )
        .map(({ id, provider, hostLabel, run }) => ({
          id,
          label: `${provider} · ${hostLabel}`,
          run
        }))
  })
  const taskItems = useMemo(
    () =>
      mergeCmdJTaskSearchResults(results ?? []).map((result) => ({
        id: result.id,
        type: 'task' as const,
        result
      })),
    [results]
  )
  return {
    taskItems,
    taskSearchLoading: loading,
    taskSearchFailures: failures,
    retryTaskSearch: retry
  }
}
export type WorktreeJumpPaletteTaskSearch = ReturnType<typeof useWorktreeJumpPaletteTaskSearch>
