import {
  createElement,
  Fragment,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode
} from 'react'
import { useAppStore, type AppState } from '@/store'
import type { DockLayout, DockWorkspace } from '@/app-shell/app-rail/dock-layout'
import type { ExecutionHostId } from '../../../src/shared/execution-host'
import type { FolderWorkspace } from '../../../src/shared/folder-workspace-types'
import type { Repo } from '../../../src/shared/repo-types'
import type { Worktree } from '../../../src/shared/worktree/types'
import { folderWorkspaceKey } from '../../../src/shared/workspace-scope'
import type { StoryEnvironment } from '../environment'

export type WorkspaceScenario = 'git' | 'folder' | 'ssh' | 'empty'

export function workspaceScenario(environment: StoryEnvironment): WorkspaceScenario {
  if (environment.data === 'empty') {
    return 'empty'
  }
  if (environment.workspace === 'folder') {
    return 'folder'
  }
  return environment.connection === 'local' ? 'git' : 'ssh'
}

export function dockWorkspace(scenario: WorkspaceScenario): DockWorkspace {
  return {
    kind: scenario === 'empty' ? 'none' : scenario === 'folder' ? 'folder' : 'git',
    aggregate: scenario === 'folder',
    ssh: scenario === 'ssh'
  }
}

function checkout(
  repo: Repo,
  hostId: ExecutionHostId,
  displayName: string,
  main: boolean
): Worktree {
  const path = main ? repo.path : `${repo.path}-review-picker`
  return {
    id: `${repo.id}::${path}`,
    repoId: repo.id,
    hostId,
    path,
    displayName,
    head: '1234567890abcdef1234567890abcdef12345678',
    branch: main ? 'refs/heads/main' : 'refs/heads/review-picker',
    isBare: false,
    isMainWorktree: main,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    sortOrder: main ? 0 : 1,
    lastActivityAt: 0
  }
}

export function pickerState(scenario: WorkspaceScenario, content: StoryEnvironment['content']) {
  const host: ExecutionHostId = scenario === 'ssh' ? 'ssh:build-box' : 'local'
  const git = scenario === 'git' || scenario === 'ssh'
  const repo: Repo = {
    id: 'storybook-orchard',
    displayName: scenario === 'ssh' ? 'Orchard · build-box' : 'Orchard',
    path: content === 'longPaths' ? '/preview/projects/design/clients/orchard' : '/preview/orchard',
    badgeColor: '#7894c8',
    addedAt: 0,
    executionHostId: host,
    ...(scenario === 'ssh' ? { connectionId: 'build-box' } : {})
  }
  const workspaceName =
    content === 'longNames'
      ? 'Review the workspace picker and desktop navigation'
      : content === 'unicode'
        ? 'レビュー · workspace picker'
        : 'Review picker'
  const main = checkout(repo, host, 'Main checkout', true)
  const review = checkout(repo, host, workspaceName, false)
  const folder: FolderWorkspace = {
    id: 'storybook-research',
    projectGroupId: 'storybook-folders',
    name: 'Research folder',
    folderPath: '/preview/research',
    executionHostId: 'local',
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    createdAt: 0,
    updatedAt: 0
  }

  return {
    repos: git ? [repo] : [],
    worktreesByRepo: git ? { [repo.id]: [main, review] } : {},
    folderWorkspaces: scenario === 'folder' ? [folder] : [],
    projectGroups: [],
    activeRepoId: git ? repo.id : null,
    activeWorktreeId: git ? main.id : scenario === 'folder' ? folderWorkspaceKey(folder.id) : null,
    activeWorkspaceExecutionHostId: scenario === 'empty' ? null : host,
    runtimeEnvironments: []
  } satisfies Partial<AppState>
}

/** Mount host consumers only after their story-scoped state and bridge are installed. */
export function useStoryScope(install: () => () => void): boolean {
  const [setup] = useState(() => install)
  const [ready, setReady] = useState(false)
  useLayoutEffect(() => {
    const restore = setup()
    setReady(true)
    return restore
  }, [setup])
  return ready
}

function ScopeEffects({ setup }: { setup: () => () => void }) {
  useEffect(setup, [setup])
  return null
}

export function StoryScope({
  install,
  children
}: {
  install: () => () => void
  children: ReactNode
}) {
  const [ready, setReady] = useState(false)
  const [setup] = useState(() => () => {
    const restore = install()
    setReady(true)
    return restore
  })
  // The last sibling restores the bridge after its consumers' unmount effects.
  return createElement(
    Fragment,
    null,
    ready ? children : null,
    createElement(ScopeEffects, { setup })
  )
}

export function seedWindowState(patch: Partial<AppState>): () => void {
  const before = useAppStore.getState()
  const keys = Object.keys(patch)
  const previous = Object.fromEntries(Object.entries(before).filter(([key]) => keys.includes(key)))
  useAppStore.setState(patch)
  return () => useAppStore.setState(previous)
}

export function scopeWindowProperty(name: string, value: unknown): () => void {
  const previous = Object.getOwnPropertyDescriptor(window, name)
  Object.defineProperty(window, name, { configurable: true, value })
  return () => {
    if (previous) {
      Object.defineProperty(window, name, previous)
    } else {
      Reflect.deleteProperty(window, name)
    }
  }
}

export function scopeDockWidth(): () => void {
  const style = document.documentElement.style
  const name = '--workspace-sidebar-live-width'
  const value = style.getPropertyValue(name)
  const priority = style.getPropertyPriority(name)
  return () => {
    if (value) {
      style.setProperty(name, value, priority)
    } else {
      style.removeProperty(name)
    }
  }
}

export function scopeDockLayout(layout: DockLayout): () => void {
  const key = 'quirky:app-rail-layout'
  const storage = window.localStorage
  const previous = storage.getItem(key)
  const restoreWidth = scopeDockWidth()
  storage.setItem(key, JSON.stringify(layout))
  window.dispatchEvent(new StorageEvent('storage', { key, storageArea: storage }))
  return () => {
    if (previous === null) {
      storage.removeItem(key)
    } else {
      storage.setItem(key, previous)
    }
    window.dispatchEvent(new StorageEvent('storage', { key, storageArea: storage }))
    restoreWidth()
  }
}
