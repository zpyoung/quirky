import { createElement, useEffect, useState } from 'react'
import type { GhAuthDiagnostic } from '../../../src/shared/github/auth-types'
import type { Repo } from '../../../src/shared/repo-types'
import type {
  GitHubWorkItem,
  GitHubWorkItemDetails,
  ListWorkItemsResult
} from '../../../src/shared/github/work-item-types'
import type { RuntimeClientTarget } from '../../../src/shared/runtime-client-target'
import { useAppStore, type AppState } from '@/store'
import { workItemDetailsCache } from '@/components/github/work-item-detail/details-cache'

export const localTarget: RuntimeClientTarget = { kind: 'local' }
export const avatar =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
export const updatedAt = '2026-12-18T12:00:00Z'
export const repository = { owner: 'northstar', repo: 'atlas' }
export const repoUrl = 'https://github.com/northstar/atlas'
const fixturePath = '/storybook/northstar/atlas'

export function storyRepo(id: string): Repo {
  return {
    id: `storybook-github-${id}`,
    path: `${fixturePath}/${id}`,
    displayName: 'Atlas',
    badgeColor: 'blue',
    addedAt: 0,
    kind: 'git',
    gitRemoteIdentity: {
      canonicalKey: 'github.com/northstar/atlas',
      remoteName: 'origin',
      remoteUrl: repoUrl
    }
  }
}

export function issue(
  repoId: string,
  number = 42,
  title = 'Keep filter selections on reload'
): GitHubWorkItem {
  return {
    id: `atlas-issue-${number}`,
    repoId,
    type: 'issue',
    number,
    title,
    state: 'open',
    url: `${repoUrl}/issues/${number}`,
    labels: [],
    updatedAt,
    author: null
  }
}

export function pullRequest(
  repoId: string,
  number = 87,
  title = 'Remember the active project view'
): GitHubWorkItem {
  return {
    ...issue(repoId, number, title),
    id: `atlas-pr-${number}`,
    type: 'pr',
    url: `${repoUrl}/pull/${number}`,
    branchName: 'remember-project-view',
    baseRefName: 'main',
    headSha: 'b'.repeat(40),
    prRepo: repository,
    additions: 18,
    deletions: 4,
    changedFiles: 1,
    reviewDecision: 'REVIEW_REQUIRED'
  }
}

export function workItems(items: GitHubWorkItem[]): ListWorkItemsResult<GitHubWorkItem> {
  return {
    items,
    sources: {
      issues: repository,
      prs: repository,
      originCandidate: repository,
      upstreamCandidate: null
    }
  }
}

export function issueDetails(
  item: GitHubWorkItem,
  body = 'The selected filters should still be active after reopening Tasks.'
): GitHubWorkItemDetails {
  return { item, body, comments: [] }
}

type RuntimeCall = Window['api']['runtime']['call']
type FixtureHandler = (params: Record<string, unknown>) => unknown

function requestParams(params: unknown): Record<string, unknown> {
  if (params && typeof params === 'object') {
    return Object.fromEntries(Object.entries(params))
  }
  return {}
}

export function mountGitHubFixture(
  handlers: Record<string, FixtureHandler>,
  state: Partial<AppState> = {}
): () => void {
  const previousApi = Object.getOwnPropertyDescriptor(window, 'api')
  const previousState = useAppStore.getState()
  const repoIds = new Set(state.repos?.map(({ id }) => id))
  const call: RuntimeCall = async ({ method, params }) => {
    const handler = handlers[method]
    if (!handler) {
      return {
        id: method,
        ok: false,
        error: { code: 'fixture_unhandled', message: `No story response for ${method}` }
      }
    }
    return {
      id: method,
      ok: true,
      result: await handler(requestParams(params)),
      _meta: { runtimeId: 'storybook-github' }
    }
  }
  const previous = window.api
  const api = {
    ...previous,
    runtime: { ...previous?.runtime, call },
    gh: {
      ...previous?.gh,
      viewer: async () => null,
      diagnoseAuth: async (args?: { host?: string }): Promise<GhAuthDiagnostic> => {
        const host = args?.host ?? 'github.com'
        const account = {
          host,
          user: 'northstar',
          active: true,
          envToken: null,
          source: 'keyring' as const,
          scopes: ['project']
        }
        return {
          ghAvailable: true,
          activeAccount: account,
          accounts: [account],
          envTokenInProcess: null,
          missingScopes: [],
          requiredScopes: ['project'],
          hasKeyringFallback: true,
          requiredHost: args?.host ?? null,
          requiredHostAuthenticated: args?.host ? true : null
        }
      }
    },
    ui: {
      ...previous?.ui,
      set: async () => undefined,
      setRichMarkdownContextMenuTarget: () => undefined,
      writeClipboardText: async () => undefined
    },
    shell: { ...previous?.shell, openUrl: async () => undefined }
  }
  Object.defineProperty(window, 'api', { configurable: true, value: api })
  useAppStore.setState(state)
  return () => {
    for (const key of workItemDetailsCache.keys()) {
      if (repoIds.has(key.split('\0', 1)[0])) {
        workItemDetailsCache.delete(key)
      }
    }
    // SAFETY: keys are from the supplied Partial<AppState> and are read from the prior store snapshot.
    const restore = Object.fromEntries(
      Object.keys(state).map((key) => [key, previousState[key as keyof AppState]])
    )
    useAppStore.setState(restore)
    if (window.api === api) {
      if (previousApi) {
        Object.defineProperty(window, 'api', previousApi)
      } else {
        Reflect.deleteProperty(window, 'api')
      }
    }
  }
}

function FixtureLifetime({ mount }: { mount: () => () => void }) {
  useEffect(mount, [mount])
  return null
}

export function useGitHubFixture(setup: () => () => void) {
  const [ready, setReady] = useState(false)
  const [mount] = useState(() => () => {
    const teardown = setup()
    setReady(true)
    return teardown
  })
  // Render this after the consumers so their unmount effects run before restoration.
  return { ready, lifetime: createElement(FixtureLifetime, { mount }) }
}
