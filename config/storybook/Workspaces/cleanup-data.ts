import { useEffect, useState } from 'react'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { Repo } from '../../../src/shared/repo-types'
import type { Worktree } from '../../../src/shared/worktree/types'
import {
  applyWorkspaceCleanupPolicy,
  type WorkspaceCleanupScanResult
} from '../../../src/shared/workspace-cleanup'
import type {
  WorkspaceSpaceAnalysis,
  WorkspaceSpaceWorktree
} from '../../../src/shared/workspace-space-types'
import type { StoryEnvironment } from '../environment'

export const scannedAt = 1_798_502_400_000
export const repo: Repo = {
  id: 'studio',
  path: '/fixture/studio',
  displayName: 'Studio',
  badgeColor: '#6276ac',
  addedAt: scannedAt
}

export function storyWorkspaceName(environment: StoryEnvironment): string {
  switch (environment.content) {
    case 'longNames':
      return 'Refresh preview cards and reproduce the layout regression on narrow displays'
    case 'unicode':
      return 'Refresh preview cards — 画面レビュー'
    default:
      return 'Refresh preview cards'
  }
}

export function workspace(
  slug: string,
  displayName: string,
  overrides: Partial<Worktree> = {}
): Worktree {
  const path = `${repo.path}/${slug}`
  return {
    id: `${repo.id}::${path}`,
    repoId: repo.id,
    displayName,
    path,
    branch: `refs/heads/${slug}`,
    head: '0123456789abcdef',
    instanceId: `studio-${slug}`,
    isMainWorktree: false,
    isBare: false,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    sortOrder: 0,
    lastActivityAt: scannedAt - 86_400_000,
    ...overrides
  }
}

export function cleanupCandidate(row: Worktree, dirty = false) {
  return applyWorkspaceCleanupPolicy({
    worktreeId: row.id,
    repoId: repo.id,
    repoName: repo.displayName,
    displayName: row.displayName,
    branch: row.branch,
    path: row.path,
    connectionId: null,
    lastActivityAt: row.lastActivityAt,
    reasons: dirty ? [] : ['idle-clean'],
    blockers: row.isMainWorktree ? ['main-worktree'] : dirty ? ['dirty-files'] : [],
    localContext: {
      terminalTabCount: 0,
      cleanEditorTabCount: 0,
      browserTabCount: 0,
      diffCommentCount: 0,
      newestDiffCommentAt: null,
      retainedDoneAgentCount: 0
    },
    git: {
      clean: !dirty,
      upstreamAhead: 0,
      upstreamBehind: 0,
      checkedAt: scannedAt,
      dirtyFileCount: dirty ? 2 : 0
    },
    fingerprint: row.id
  })
}

export function cleanupScan(
  rows: WorkspaceCleanupScanResult['candidates']
): WorkspaceCleanupScanResult {
  return { scannedAt, candidates: rows, errors: [] }
}

export function spaceAnalysis(rows: Worktree[], denied: boolean): WorkspaceSpaceAnalysis {
  const worktrees = rows.map((row, index): WorkspaceSpaceWorktree => {
    const inaccessible = denied && index === 0
    const sizeBytes = inaccessible ? 0 : (index + 1) * 419_430_400
    return {
      worktreeId: row.id,
      repoId: row.repoId,
      repoDisplayName: repo.displayName,
      repoPath: repo.path,
      displayName: row.displayName,
      path: row.path,
      branch: row.branch,
      isMainWorktree: row.isMainWorktree,
      isRemote: false,
      isSparse: false,
      canDelete: !row.isMainWorktree && !inaccessible,
      lastActivityAt: row.lastActivityAt,
      status: inaccessible ? 'permission-denied' : 'ok',
      error: inaccessible ? 'Permission denied while reading workspace storage.' : null,
      scannedAt,
      sizeBytes,
      reclaimableBytes: row.isMainWorktree ? 0 : sizeBytes,
      skippedEntryCount: 0,
      omittedTopLevelItemCount: 0,
      omittedTopLevelSizeBytes: 0,
      topLevelItems: inaccessible
        ? []
        : [{ name: 'build-cache', path: `${row.path}/build-cache`, kind: 'directory', sizeBytes }]
    }
  })
  const summary = {
    worktreeCount: worktrees.length,
    scannedWorktreeCount: worktrees.filter((row) => row.status === 'ok').length,
    unavailableWorktreeCount: worktrees.filter((row) => row.status !== 'ok').length,
    totalSizeBytes: worktrees.reduce((total, row) => total + row.sizeBytes, 0),
    reclaimableBytes: worktrees.reduce((total, row) => total + row.reclaimableBytes, 0)
  }
  return {
    ...summary,
    scannedAt,
    worktrees,
    repos: rows.length
      ? [
          {
            ...summary,
            repoId: repo.id,
            displayName: repo.displayName,
            path: repo.path,
            isRemote: false,
            error: null
          }
        ]
      : []
  }
}

/** Install only fixture endpoints, and restore the preview's own bridge on unmount. */
export function installWorkspaceStoryApi(patch: (api: Window['api']) => object): () => void {
  const original = Object.getOwnPropertyDescriptor(window, 'api')
  const api = window.api
  Object.defineProperty(window, 'api', { configurable: true, value: { ...api, ...patch(api) } })
  return () => {
    if (original) {
      Object.defineProperty(window, 'api', original)
    } else {
      Reflect.deleteProperty(window, 'api')
    }
  }
}

/** Gate consumers on fixture setup and restore the bridge after their DOM unmounts. */
export function useWorkspaceStorySeed(
  create: () => Partial<AppState>,
  beforeMount?: () => () => void
): boolean {
  const [fixture] = useState(() => ({ create, beforeMount }))
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const patch = fixture.create()
    const previous = useAppStore.getState()
    const restore = Object.fromEntries(
      Object.keys(patch).map((key) => [key, Reflect.get(previous, key)])
    )
    const dispose = fixture.beforeMount?.()
    useAppStore.setState(patch)
    setReady(true)
    return () => {
      useAppStore.setState(restore)
      dispose?.()
    }
  }, [fixture])
  return ready
}
