import { useEffect, useLayoutEffect, useState } from 'react'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { Repo } from '../../../src/shared/repo-types'
import type { Worktree } from '../../../src/shared/worktree/types'
import type { GitHubWorkItem } from '../../../src/shared/github/work-item-types'
import { createGlobalSettingsFixture } from '../../../src/shared/global-settings-test-fixture'
import type { RuntimeRpcResponse } from '../../../src/shared/runtime-rpc-envelope'
import type { StoryEnvironment } from '../environment'

export type PaletteBridge = {
  runtime?: Partial<Window['api']['runtime']>
  fs?: Partial<Window['api']['fs']>
}

type PaletteFixture = { state: Partial<AppState>; bridge?: PaletteBridge }

export function usePaletteFixture(createFixture: () => Pick<PaletteFixture, 'state'>): boolean {
  const [ready, setReady] = useState(false)
  const [{ state }] = useState(createFixture)
  useLayoutEffect(() => {
    const previous = useAppStore.getState()
    const restore: Partial<AppState> = {}
    for (const key in state) {
      Object.assign(restore, { [key]: Reflect.get(previous, key) })
    }
    useAppStore.setState(state)
    setReady(true)
    return () => useAppStore.setState(restore)
  }, [state])
  return ready
}

export function PaletteBridgeSetup({
  bridge,
  onReady
}: {
  bridge: PaletteBridge
  onReady: (ready: boolean) => void
}): null {
  useEffect(() => {
    const descriptor = Object.getOwnPropertyDescriptor(window, 'api')
    const previous = window.api
    const api = {
      ...previous,
      ...(bridge.runtime && { runtime: { ...previous?.runtime, ...bridge.runtime } }),
      ...(bridge.fs && { fs: { ...previous?.fs, ...bridge.fs } })
    }
    Object.defineProperty(window, 'api', { configurable: true, value: api })
    onReady(true)
    return () => {
      if (window.api === api) {
        if (descriptor) {
          Object.defineProperty(window, 'api', descriptor)
        } else {
          Reflect.deleteProperty(window, 'api')
        }
      }
    }
  }, [bridge, onReady])
  return null
}

const repo: Repo = {
  id: 'storybook-atlas',
  path: '/stories/atlas',
  displayName: 'Atlas',
  badgeColor: '#708fee',
  addedAt: 0,
  gitRemoteIdentity: {
    canonicalKey: 'github.com/example/atlas',
    remoteName: 'origin',
    remoteUrl: 'https://github.com/example/atlas.git'
  }
}
const remoteRepo: Repo = {
  ...repo,
  id: 'storybook-atlas-builder',
  path: '/stories/builder/atlas',
  displayName: 'Atlas Builder',
  connectionId: 'storybook-builder'
}

function workspace(name: string, slug: string): Worktree {
  const path = `${repo.path}/${slug}`
  return {
    id: `${repo.id}::${path}`,
    repoId: repo.id,
    path,
    hostId: 'local',
    head: 'abc123',
    branch: `refs/heads/${slug}`,
    isBare: false,
    isMainWorktree: false,
    displayName: name,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0
  }
}

function baseState(): Partial<AppState> {
  return {
    activeModal: 'none',
    modalData: {},
    activeView: 'terminal',
    activeRepoId: null,
    activeWorktreeId: null,
    activeWorkspaceExecutionHostId: null,
    repos: [],
    worktreesByRepo: {},
    folderWorkspaces: [],
    tabsByWorktree: {},
    unifiedTabsByWorktree: {},
    ptyIdsByTabId: {},
    groupsByWorktree: {},
    activeGroupIdByWorktree: {},
    filterRepoIds: [],
    visibleWorkspaceHostIds: null,
    workspaceHostScope: 'all',
    showSleepingWorkspaces: true,
    settings: createGlobalSettingsFixture({ visibleTaskProviders: ['github'] }),
    // These lifecycle notifications normally persist preferences and prefetch host data.
    recordFeatureInteraction: async () => {},
    prefetchWorktreeCreateBase: async () => {}
  }
}

export type JumpScene = 'recents' | 'empty' | 'loading' | 'remote' | 'commands'

export function jumpFixture(scene: JumpScene, environment: StoryEnvironment): PaletteFixture {
  const state = baseState()
  if (scene === 'empty' || scene === 'commands') {
    return { state }
  }
  if (scene === 'loading') {
    return { state: { ...state, repos: [repo] } }
  }

  const review = workspace('Atlas review', 'review')
  const docs = workspace(
    environment.content === 'longNames'
      ? 'Atlas docs and the cross-platform release engineering handbook'
      : environment.content === 'unicode'
        ? 'Atlas docs · 日本語'
        : 'Atlas docs',
    'docs'
  )
  const group = `group-${review.id}`
  const tab = 'storybook-atlas-build-tab'
  const terminal = 'storybook-atlas-build'
  const title = 'Atlas build output'
  const otherWorkspaces =
    environment.data === 'overloaded'
      ? Array.from({ length: 12 }, (_, index) =>
          workspace(`Atlas experiment ${index + 1}`, `experiment-${index + 1}`)
        )
      : []
  const issue: GitHubWorkItem = {
    id: 'storybook-atlas-42',
    repoId: repo.id,
    type: 'issue',
    number: 42,
    title: 'Atlas: fix stale build output',
    state: 'open',
    url: 'https://github.com/example/atlas/issues/42',
    labels: ['build'],
    updatedAt: '2026-12-28T10:00:00.000Z',
    author: null
  }
  let failedRemote = false
  return {
    state: {
      ...state,
      repos: scene === 'remote' ? [repo, remoteRepo] : [repo],
      sshTargetLabels: scene === 'remote' ? new Map([['storybook-builder', 'Builder']]) : new Map(),
      worktreesByRepo: { [repo.id]: [review, docs, ...otherWorkspaces] },
      tabsByWorktree: {
        [review.id]: [
          {
            id: terminal,
            ptyId: null,
            worktreeId: review.id,
            title,
            customTitle: title,
            color: null,
            sortOrder: 0,
            createdAt: 0
          }
        ]
      },
      unifiedTabsByWorktree: {
        [review.id]: [
          {
            id: tab,
            entityId: terminal,
            groupId: group,
            worktreeId: review.id,
            contentType: 'terminal',
            label: title,
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 0
          }
        ]
      },
      groupsByWorktree: {
        [review.id]: [
          {
            id: group,
            worktreeId: review.id,
            activeTabId: tab,
            tabOrder: [tab],
            recentTabIds: [tab]
          }
        ]
      },
      activeGroupIdByWorktree: { [review.id]: group },
      async fetchWorkItems(repoId, _path, _limit, query) {
        if (scene !== 'remote' || !query.toLowerCase().endsWith('atlas')) {
          return []
        }
        if (repoId === remoteRepo.id) {
          if (!failedRemote) {
            failedRemote = true
            throw new Error('Builder did not respond')
          }
          return [
            {
              ...issue,
              id: 'storybook-builder-73',
              number: 73,
              repoId,
              title: 'Atlas: update builder image',
              url: 'https://github.com/example/atlas/issues/73'
            }
          ]
        }
        return [issue]
      }
    }
  }
}

const quickOpenPaths = ['src/alpha.ts', 'src/beta.ts', 'docs/overview.md']
export const quickOpenLoadError = 'Could not read the Atlas file list.'
export type FileScene =
  | 'files'
  | 'loading'
  | 'unavailable'
  | 'selection'
  | 'search'
  | 'no-match'
  | 'open-failed'

export function quickOpenFixture(
  scene: FileScene,
  environment: StoryEnvironment,
  onOpen: (path: string) => void
): PaletteFixture & { bridge: PaletteBridge } {
  const active = workspace('Atlas review', `quick-open-${scene}`)
  const paths = [...quickOpenPaths]
  if (environment.data === 'overloaded') {
    paths.push(...Array.from({ length: 24 }, (_, index) => `fixtures/example-${index + 1}.json`))
  }
  if (environment.content === 'longPaths') {
    paths.push(
      'packages/release/test/fixtures/integration/builds/multiple-targets/publish-report.ts'
    )
  } else if (environment.content === 'unicode') {
    paths.push('docs/日本語/使い方.md')
  }
  let rejectedOpen = false
  const pendingCalls = new Map<string, (response: RuntimeRpcResponse<unknown>) => void>()
  const response = (result: string[]): RuntimeRpcResponse<unknown> => ({
    ok: true,
    id: 'storybook-quick-open',
    _meta: { runtimeId: 'storybook' },
    result
  })
  return {
    state: {
      ...baseState(),
      activeModal: 'quick-open',
      activeRepoId: repo.id,
      activeWorktreeId: active.id,
      activeWorkspaceExecutionHostId: 'local',
      repos: [repo],
      worktreesByRepo: { [repo.id]: [active] },
      openFile(file) {
        onOpen(file.relativePath)
        return file.filePath
      }
    },
    bridge: {
      runtime: {
        async call({ method, callId }) {
          if (method !== 'files.listAll') {
            throw new Error(`Unexpected Quick Open method: ${method}`)
          }
          if (scene === 'loading') {
            if (!callId) {
              throw new Error('Expected a cancellable Quick Open listing')
            }
            const { promise, resolve } = Promise.withResolvers<RuntimeRpcResponse<unknown>>()
            pendingCalls.set(callId, resolve)
            return promise
          }
          if (scene === 'unavailable') {
            return {
              ok: false,
              id: 'storybook-quick-open',
              error: { code: 'unavailable', message: quickOpenLoadError }
            }
          }
          return response(paths)
        },
        cancelCall(callId) {
          const resolve = pendingCalls.get(callId)
          if (resolve) {
            pendingCalls.delete(callId)
            resolve(response([]))
          }
        }
      },
      fs: {
        async stat() {
          if (scene === 'open-failed' && !rejectedOpen) {
            rejectedOpen = true
            throw new Error('Permission denied opening this file.')
          }
          return { size: 240, isDirectory: false, mtime: 0 }
        }
      }
    }
  }
}
