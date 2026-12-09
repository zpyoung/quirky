import type { Dispatch, SetStateAction } from 'react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  useRuntimeFileListForWorktree,
  type RuntimeFileListState
} from '@/components/quick-open-file-list'
import {
  getFileExplorerNameFilterTokens,
  isFileExplorerNameFilterQueryTooLarge,
  type FileExplorerNameFilterProjectionSource
} from './file-explorer-name-filter-projection'
import { normalizeRelativePath } from '@/lib/path'
import {
  createFileNameFilterMatcher,
  prepareFileNameFilterPaths
} from '../../../../shared/file-name-filter-tokens'

type UseFileExplorerNameFilterResult = {
  nameFilterQuery: string
  setNameFilterQuery: Dispatch<SetStateAction<string>>
  nameFilterCollapsedPaths: Set<string>
  setNameFilterCollapsedPaths: Dispatch<SetStateAction<Set<string>>>
  hasNameFilter: boolean
  hasNameFilterQuery: boolean
  nameFilterFiles: RuntimeFileListState
  nameFilterSource: FileExplorerNameFilterProjectionSource | null
  handleClearNameFilter: () => void
}

/** Files-view name-filter query state and the projection source derived from it. */
export function useFileExplorerNameFilter({
  isFilesViewActive,
  activeWorktreeId,
  worktreePath
}: {
  isFilesViewActive: boolean
  activeWorktreeId: string | null
  worktreePath: string | null
}): UseFileExplorerNameFilterResult {
  const [nameFilterQuery, setNameFilterQuery] = useState('')
  const [nameFilterCollapsedPaths, setNameFilterCollapsedPaths] = useState<Set<string>>(
    () => new Set()
  )
  const hasNameFilterQuery = nameFilterQuery.trim().length > 0
  const nameFilterQueryTooLarge = useMemo(
    () => isFileExplorerNameFilterQueryTooLarge(nameFilterQuery),
    [nameFilterQuery]
  )
  const hasNameFilter = isFilesViewActive && hasNameFilterQuery
  useEffect(() => {
    if (!hasNameFilter) {
      setNameFilterCollapsedPaths((current) => (current.size > 0 ? new Set() : current))
    }
  }, [hasNameFilter])
  const nameFilterFiles = useRuntimeFileListForWorktree({
    enabled: hasNameFilter && !nameFilterQueryTooLarge,
    worktreeId: activeWorktreeId,
    query: nameFilterQuery,
    hostFilterWhenCapped: true
  })
  const searchablePaths = useMemo(
    () =>
      prepareFileNameFilterPaths(
        nameFilterFiles.files.map((path) => normalizeRelativePath(path, worktreePath))
      ),
    [nameFilterFiles.files, worktreePath]
  )
  const matchingPaths = useMemo(() => {
    const tokens = getFileExplorerNameFilterTokens(nameFilterQuery)
    if (tokens.length === 0) {
      return []
    }
    const { matches } = createFileNameFilterMatcher(tokens)
    return searchablePaths
      .filter(({ lowerPath, composedPath }) => matches(lowerPath, composedPath))
      .map(({ path }) => path)
  }, [nameFilterQuery, searchablePaths])
  const nameFilterSource = useMemo(
    () =>
      hasNameFilter
        ? {
            query: nameFilterQuery,
            operationOwner: nameFilterFiles.operationOwner,
            relativePaths: nameFilterQueryTooLarge
              ? []
              : nameFilterFiles.loading
                ? null
                : matchingPaths
          }
        : null,
    [
      hasNameFilter,
      matchingPaths,
      nameFilterFiles.loading,
      nameFilterFiles.operationOwner,
      nameFilterQuery,
      nameFilterQueryTooLarge
    ]
  )
  const handleClearNameFilter = useCallback(() => {
    setNameFilterQuery('')
  }, [setNameFilterQuery])

  return {
    nameFilterQuery,
    setNameFilterQuery,
    nameFilterCollapsedPaths,
    setNameFilterCollapsedPaths,
    hasNameFilter,
    hasNameFilterQuery,
    nameFilterFiles,
    nameFilterSource,
    handleClearNameFilter
  }
}
