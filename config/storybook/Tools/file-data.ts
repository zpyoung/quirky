import { useEffect, useState } from 'react'
import { useAppStore, type AppState } from '@/store'
import type { DirEntry } from '../../../src/shared/filesystem-entry-types'
import type { Worktree } from '../../../src/shared/worktree/types'
import { folderWorkspaceKey } from '../../../src/shared/workspace-scope'

export type ToolApi = {
  [Key in keyof Window['api']]?: Partial<Window['api'][Key]>
}

let pendingApiRestore: (() => void) | undefined

export function installToolApi(api: ToolApi): () => void {
  pendingApiRestore?.()
  const previous = Object.getOwnPropertyDescriptor(window, 'api')
  const fixture = { ...window.api }
  for (const key of Object.keys(api) as (keyof ToolApi)[]) {
    Object.assign(fixture, { [key]: { ...fixture[key], ...api[key] } })
  }
  Object.defineProperty(window, 'api', { configurable: true, value: fixture })
  return () => {
    // Descendant passive cleanups still use the fixture (for example, to cancel an active scan).
    const restore = () => {
      if (pendingApiRestore !== restore) {
        return
      }
      pendingApiRestore = undefined
      if (window.api !== fixture) {
        return
      }
      if (previous) {
        Object.defineProperty(window, 'api', previous)
      } else {
        Reflect.deleteProperty(window, 'api')
      }
    }
    pendingApiRestore = restore
    queueMicrotask(restore)
  }
}

export function installToolState<Key extends keyof AppState>(
  state: Pick<AppState, Key>
): () => void {
  const previous = useAppStore.getState()
  useAppStore.setState(state)
  return () => {
    const restore = { ...state }
    for (const key in restore) {
      restore[key] = previous[key]
    }
    useAppStore.setState(restore)
  }
}

export function useToolFixture(setup: () => () => void): boolean {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const restore = setup()
    setReady(true)
    return restore
  }, [setup])
  return ready
}

export const workspacePath = '/storybook/atlas'
const repoId = 'story-atlas'
const common = {
  comment: '',
  isArchived: false,
  isPinned: false,
  isUnread: false,
  lastActivityAt: 0,
  sortOrder: 0
}

export function explorerWorkspace(
  kind: 'worktree' | 'folder' | 'none',
  sparse: boolean,
  path = workspacePath
) {
  const worktreeId = `${repoId}::${path}`
  const folderId = 'story-atlas-folder'
  const activeWorktreeId =
    kind === 'none' ? null : kind === 'folder' ? folderWorkspaceKey(folderId) : worktreeId
  const worktree: Worktree = {
    ...common,
    id: worktreeId,
    repoId,
    hostId: 'local',
    displayName: 'Atlas',
    path,
    branch: 'refs/heads/main',
    head: '0123456789abcdef0123456789abcdef01234567',
    isBare: false,
    isMainWorktree: true,
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    ...(sparse ? { isSparse: true, sparseDirectories: ['src', 'docs'] } : {})
  }
  return {
    activeWorktreeId,
    activeWorkspaceExecutionHostId: activeWorktreeId ? 'local' : null,
    activeRepoId: kind === 'worktree' ? repoId : null,
    repos:
      kind === 'worktree'
        ? [
            {
              id: repoId,
              path,
              displayName: 'Atlas',
              badgeColor: '#4263eb',
              addedAt: 0,
              kind: 'git'
            }
          ]
        : [],
    worktreesByRepo: kind === 'worktree' ? { [repoId]: [worktree] } : {},
    folderWorkspaces:
      kind === 'folder'
        ? [
            {
              ...common,
              id: folderId,
              projectGroupId: 'story-folders',
              name: 'Atlas notes',
              folderPath: path,
              executionHostId: 'local',
              linkedTask: null,
              createdAt: 0,
              updatedAt: 0
            }
          ]
        : [],
    expandedDirs: {},
    explorerDisplayRootByWorktree: {},
    showDotfilesByWorktree: {},
    fileSearchStateByWorktree: {}
  } satisfies Partial<AppState>
}

export function fileEntry(name: string, isDirectory = false): DirEntry {
  return { name, isDirectory, isSymlink: false }
}
