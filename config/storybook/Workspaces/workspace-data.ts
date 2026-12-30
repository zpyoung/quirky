import { useEffect, useState } from 'react'
import { useAppStore, type AppState } from '@/store'
import type { NestedRepoScanResult } from '../../../src/shared/project-group-types'
import type { Repo } from '../../../src/shared/repo-types'
import type { SshTarget } from '../../../src/shared/ssh-types'

export const gitProject: Repo = {
  id: 'storybook-atlas',
  path: '/projects/atlas',
  displayName: 'Atlas',
  badgeColor: '#5a84d8',
  addedAt: 1,
  kind: 'git',
  worktreeBaseRef: 'origin/main'
}

export const folderProject: Repo = {
  id: 'storybook-field-notes',
  path: '/projects/field-notes',
  displayName: 'Field Notes',
  badgeColor: '#54a58d',
  addedAt: 2,
  kind: 'folder'
}

export const buildHost: SshTarget = {
  id: 'storybook-build-host',
  label: 'Build host',
  host: 'build.example.invalid',
  port: 22,
  username: 'developer'
}

export const nestedScan: NestedRepoScanResult = {
  selectedPath: '/projects/platform',
  selectedPathKind: 'non_git_folder',
  repos: [
    { path: '/projects/platform/api', displayName: 'API', depth: 1 },
    { path: '/projects/platform/web', displayName: 'Web', depth: 1 }
  ],
  truncated: false,
  timedOut: false,
  stopped: false,
  durationMs: 36,
  maxDepth: 4,
  maxRepos: 100,
  timeoutMs: 2000
}

export function useWorkspaceFixture(install: () => () => void): boolean {
  const [ready, setReady] = useState(false)
  // Install before revealing the nested view, and restore after its DOM is removed.
  useEffect(() => {
    const restore = install()
    setReady(true)
    return restore
  }, [install])
  return ready
}

export function seedWorkspaceStore<K extends keyof AppState>(
  keys: readonly K[],
  patch: Partial<AppState>
): () => void {
  const state = useAppStore.getState()
  const previous: Partial<AppState> = {}
  for (const key of keys) {
    previous[key] = state[key]
  }
  useAppStore.setState(patch)
  return () => useAppStore.setState(previous)
}

export function seedWorkspaceBridge(bridge: {
  runtime?: Pick<Window['api']['runtime'], 'call'>
  ephemeralVm?: Pick<
    Window['api']['ephemeralVm'],
    'provision' | 'onProvisionEvent' | 'cancelProvision'
  >
  runtimeEnvironments?: Pick<Window['api']['runtimeEnvironments'], 'call' | 'getStatus'>
}): () => void {
  const previousApi = Object.getOwnPropertyDescriptor(window, 'api')
  const existingApi = window.api
  const api: Partial<Window['api']> = existingApi ?? {}
  const namespaces = ['runtime', 'ephemeralVm', 'runtimeEnvironments'] as const
  const restores: (() => void)[] = []
  for (const key of namespaces) {
    const patch = bridge[key]
    if (!patch) {
      continue
    }
    const previous = Object.getOwnPropertyDescriptor(api, key)
    const namespace = { ...api[key], ...patch }
    Object.defineProperty(api, key, { configurable: true, value: namespace })
    restores.push(() => {
      if (previous) {
        Object.defineProperty(api, key, previous)
      } else {
        Reflect.deleteProperty(api, key)
      }
    })
  }
  if (!existingApi) {
    Object.defineProperty(window, 'api', { configurable: true, value: api })
  }
  return () => {
    for (const restore of restores) {
      restore()
    }
    if (!existingApi && window.api === api) {
      if (previousApi) {
        Object.defineProperty(window, 'api', previousApi)
      } else {
        Reflect.deleteProperty(window, 'api')
      }
    }
  }
}
