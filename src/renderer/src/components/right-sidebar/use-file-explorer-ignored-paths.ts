import { useEffect, useState } from 'react'
import { getConnectionId } from '@/lib/connection-context'
import { getRuntimeGitIgnoredPaths } from '@/runtime/runtime-git-status-client'
import { getWorktreeGitOwnerTarget } from './worktree-git-owner-target'

const EMPTY_IGNORED_PATHS: readonly string[] = []
export const FILE_EXPLORER_IGNORED_QUERY_DEBOUNCE_MS = 300

export type IgnoredPathResult = {
  activeWorktreeId: string
  paths: string[]
  worktreePath: string
}

const MAX_REMEMBERED_WORKTREES = 24
const lastIgnoredPathResults = new Map<string, IgnoredPathResult>()

function ignoredPathResultKey(activeWorktreeId: string, worktreePath: string): string {
  return `${activeWorktreeId}\0${worktreePath}`
}

function rememberIgnoredPathResult(result: IgnoredPathResult): void {
  const key = ignoredPathResultKey(result.activeWorktreeId, result.worktreePath)
  lastIgnoredPathResults.delete(key)
  lastIgnoredPathResults.set(key, result)
  if (lastIgnoredPathResults.size > MAX_REMEMBERED_WORKTREES) {
    const oldest = lastIgnoredPathResults.keys().next()
    if (!oldest.done) {
      lastIgnoredPathResults.delete(oldest.value)
    }
  }
}

export function getEffectiveFileExplorerIgnoredPaths({
  activeWorktreeId,
  canLoadIgnoredPaths,
  ignoredPathResult,
  worktreePath
}: {
  activeWorktreeId: string | null
  canLoadIgnoredPaths: boolean
  ignoredPathResult: IgnoredPathResult | null
  worktreePath: string | null
}): readonly string[] {
  if (!canLoadIgnoredPaths || !activeWorktreeId || !worktreePath) {
    return EMPTY_IGNORED_PATHS
  }
  // Same-host switches keep Files mounted, so fall back to this workspace's last answer until git replies.
  const result =
    ignoredPathResult?.activeWorktreeId === activeWorktreeId &&
    ignoredPathResult.worktreePath === worktreePath
      ? ignoredPathResult
      : lastIgnoredPathResults.get(ignoredPathResultKey(activeWorktreeId, worktreePath))
  // Retain same-worktree answers while expanded-folder queries refresh to prevent ignored-row flashes.
  return result?.paths ?? EMPTY_IGNORED_PATHS
}

export function useFileExplorerIgnoredPaths({
  activeWorktreeId,
  canLoadIgnoredPaths,
  relativePaths,
  shouldDebounceIgnoredQuery,
  worktreePath
}: {
  activeWorktreeId: string | null
  canLoadIgnoredPaths: boolean
  relativePaths: readonly string[]
  shouldDebounceIgnoredQuery: boolean
  worktreePath: string | null
}): readonly string[] {
  const [ignoredPathResult, setIgnoredPathResult] = useState<IgnoredPathResult | null>(() =>
    activeWorktreeId && worktreePath
      ? (lastIgnoredPathResults.get(ignoredPathResultKey(activeWorktreeId, worktreePath)) ?? null)
      : null
  )

  useEffect(() => {
    if (!canLoadIgnoredPaths || !activeWorktreeId || !worktreePath) {
      return
    }

    let canceled = false
    const refresh = (): void => {
      const connectionId = getConnectionId(activeWorktreeId) ?? undefined
      const target = getWorktreeGitOwnerTarget(activeWorktreeId)
      if (!target) {
        return
      }
      void getRuntimeGitIgnoredPaths(
        {
          target,
          worktreeId: activeWorktreeId,
          worktreePath,
          connectionId
        },
        [...relativePaths]
      )
        .then((paths) => ({ activeWorktreeId, paths, worktreePath }))
        .catch(() => ({ activeWorktreeId, paths: [], worktreePath }))
        .then((result) => {
          if (!canceled) {
            rememberIgnoredPathResult(result)
            setIgnoredPathResult(result)
          }
        })
    }

    // Why: every filter keystroke changes relativePaths. Waiting for a short
    // quiet window prevents obsolete queries from launching uncancellable Git
    // subprocess chains while the visible name projection stays immediate.
    const timer = shouldDebounceIgnoredQuery
      ? window.setTimeout(refresh, FILE_EXPLORER_IGNORED_QUERY_DEBOUNCE_MS)
      : null
    if (timer === null) {
      refresh()
    }

    return () => {
      canceled = true
      if (timer !== null) {
        window.clearTimeout(timer)
      }
    }
  }, [
    activeWorktreeId,
    canLoadIgnoredPaths,
    relativePaths,
    shouldDebounceIgnoredQuery,
    worktreePath
  ])

  return getEffectiveFileExplorerIgnoredPaths({
    activeWorktreeId,
    canLoadIgnoredPaths,
    ignoredPathResult,
    worktreePath
  })
}
