import type { ScmClient } from '@/runtime/runtime-scm-client'
import { clearRuntimeCompatibilityCache } from '@/runtime/runtime-rpc-client'
import type { BehaviorReviewState } from '../../../src/shared/behavior-review/behavior-review'
import { toRuntimeExecutionHostId } from '../../../src/shared/execution-host'
import type { GitDiffResult } from '../../../src/shared/git-diff-compare-types'
import type { GitHistoryItem } from '../../../src/shared/git-history-types'
import type { GitLabMRFile, GitLabWorkItemDetails } from '../../../src/shared/gitlab-types'
import type { GitHubPRFile } from '../../../src/shared/github/pull-request-types'
import type { RuntimeRpcSuccess } from '../../../src/shared/runtime-rpc-envelope'
import { RUNTIME_PROTOCOL_VERSION } from '../../../src/shared/protocol-version'
import {
  GitReviewBehaviorParams,
  GitReviewSourceParams,
  type GitReviewBehaviorResult
} from '../../../src/shared/rpc-contract/review-behavior-params'
import { REVIEW_BEHAVIOR_RUNTIME_CAPABILITY } from '../../../src/shared/source-control-runtime-capabilities'
import type { TaskSourceContext } from '../../../src/shared/task-source-context'
import { repositoryPath } from './source-data'

export const behaviorFile = 'src/retry.ts'
export const baseSha = 'a'.repeat(40)
export const headSha = 'b'.repeat(40)
const baseLine = 'export const retryLimit = 3'
const headLine = 'export const retryLimit = Infinity'

export const mergeFiles: GitLabMRFile[] = [
  {
    path: behaviorFile,
    additions: 1,
    deletions: 1,
    status: 'modified',
    isBinary: false,
    diff: `@@ -12 +12 @@\n-${baseLine}\n+${headLine}`
  }
]

export const mergeDetails: GitLabWorkItemDetails = {
  item: {
    id: 'mr-42',
    type: 'mr',
    number: 42,
    title: 'Keep retrying on reconnect',
    state: 'opened',
    url: 'https://gitlab.example.invalid/signal/desktop/-/merge_requests/42',
    labels: [],
    updatedAt: '2026-12-01T12:00:00Z',
    author: 'casey'
  },
  body: 'Compare retry behavior after reconnect.',
  comments: [],
  baseSha,
  headSha
}

export const pullFiles: GitHubPRFile[] = [
  {
    path: 'assets/retry-trace.bin',
    additions: 0,
    deletions: 0,
    status: 'modified',
    isBinary: true
  }
]

const captured = { generation: 'retry-comparison', complete: true, capturedAt: 0 }
const ready: Extract<BehaviorReviewState, { state: 'ready' }> = {
  state: 'ready',
  summary: 'The retry limit was removed.',
  review: {
    basis: 'pinned-trees',
    before: captured,
    after: captured,
    partial: false,
    omitted: 0,
    notCompared: 0,
    changes: [
      {
        id: 'retry-limit',
        kind: 'retry_limit_changed',
        materiality: 'high',
        capability: { path: behaviorFile, symbol: 'retryLimit' },
        triggers: [{ path: 'src/connect.ts', symbol: 'reconnect' }],
        before: {
          limit: { value: 3 },
          conditions: [],
          passages: [{ side: 'before', path: behaviorFile, line: 12, endLine: 12 }]
        },
        after: {
          limit: null,
          conditions: [],
          passages: [{ side: 'after', path: behaviorFile, line: 12, endLine: 12 }]
        },
        outcomes: [],
        risks: [{ claim: 'sustained_polling' }],
        unknowns: [{ reason: 'callers_not_followed' }],
        tests: [{ path: 'src/retry.test.ts', symbol: null }]
      }
    ]
  }
}

export type HostedProvider = 'github' | 'gitlab'
export type AnalysisScenario =
  | 'details'
  | 'empty'
  | 'progress'
  | 'failed'
  | 'not-granted'
  | 'disabled'

export function hostedSource(
  provider: HostedProvider,
  scenario: AnalysisScenario
): TaskSourceContext {
  const repoId = `storybook-behavior-${provider}-${scenario}`
  return {
    kind: 'task-source',
    provider,
    projectId: repoId,
    repoId,
    hostId: toRuntimeExecutionHostId(repoId)
  }
}

export function installHostedAnalysis(provider: HostedProvider, scenario: AnalysisScenario) {
  const { projectId: environmentId, repoId } = hostedSource(provider, scenario)
  const descriptor = Object.getOwnPropertyDescriptor(window, 'api')
  const api = window.api
  const response = (result: unknown): RuntimeRpcSuccess<unknown> => ({
    id: environmentId,
    ok: true,
    result,
    _meta: { runtimeId: environmentId }
  })
  const call: Window['api']['runtimeEnvironments']['call'] = async ({
    selector,
    method,
    params
  }) => {
    if (selector !== environmentId) {
      throw new Error(`Unexpected Storybook environment: ${selector}`)
    }
    if (method === 'status.get') {
      return response({
        runtimeId: environmentId,
        rendererGraphEpoch: 0,
        graphStatus: 'ready',
        authoritativeWindowId: null,
        liveTabCount: 0,
        liveLeafCount: 0,
        runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
        minCompatibleRuntimeClientVersion: RUNTIME_PROTOCOL_VERSION,
        capabilities: scenario === 'disabled' ? [] : [REVIEW_BEHAVIOR_RUNTIME_CAPABILITY]
      })
    }
    if (method === 'git.reviewBehavior') {
      const { member, provider: askedProvider, retry } = GitReviewBehaviorParams.parse(params)
      if (askedProvider !== provider || !('repoId' in member) || member.repoId !== repoId) {
        throw new Error('Unexpected hosted review repository')
      }
      const behavior: BehaviorReviewState =
        scenario === 'empty'
          ? { ...ready, review: { ...ready.review, changes: [] } }
          : scenario === 'progress'
            ? { state: 'building', phase: 'compare', done: 2, total: 5 }
            : scenario === 'not-granted'
              ? { state: 'unavailable', reason: 'not-granted' }
              : scenario === 'failed' && !retry
                ? { state: 'unavailable', reason: 'failed' }
                : ready
      const result: GitReviewBehaviorResult = {
        version: 1,
        moved: false,
        behavior,
        pinned: {
          provider,
          repoId: member.repoId,
          workspaceId: `${environmentId}:workspace`,
          mode: 'merge-base',
          base: { commit: baseSha, tree: 'c'.repeat(40) },
          head: { commit: headSha, tree: 'd'.repeat(40) }
        }
      }
      return response(result)
    }
    if (method === 'git.reviewSource') {
      const { side, path } = GitReviewSourceParams.parse(params)
      if (path === behaviorFile) {
        return response({
          ok: true,
          firstLine: 12,
          lines: [side === 'before' ? baseLine : headLine]
        })
      }
    }
    throw new Error(`Unexpected hosted review RPC: ${method}`)
  }
  const installed = { ...api, runtimeEnvironments: { ...api?.runtimeEnvironments, call } }
  Object.defineProperty(window, 'api', { configurable: true, value: installed })
  return () => {
    clearRuntimeCompatibilityCache(environmentId)
    if (window.api !== installed) {
      return
    }
    if (descriptor) {
      Object.defineProperty(window, 'api', descriptor)
    } else {
      Reflect.deleteProperty(window, 'api')
    }
  }
}

export const folderClient: ScmClient = {
  owner: { kind: 'local' },
  scope: { folderWorkspaceId: 'storybook-branch-folder', repositoryPath }
}

export const retryCommit: GitHistoryItem = {
  id: headSha,
  parentIds: [baseSha],
  displayId: headSha.slice(0, 7),
  author: 'Casey',
  timestamp: Date.UTC(2026, 11, 1, 12),
  subject: 'Keep retrying on reconnect',
  message: 'Remove the cap so the client can recover after a long outage.'
}

export const branchTextDiff: GitDiffResult = {
  kind: 'text',
  originalContent: `${baseLine}\n`,
  modifiedContent: `${headLine}\n`,
  originalIsBinary: false,
  modifiedIsBinary: false
}

export const branchBinaryDiff: GitDiffResult = {
  kind: 'binary',
  originalContent: '',
  modifiedContent: '',
  originalIsBinary: true,
  modifiedIsBinary: true
}

function retryDiagram(fill: string) {
  return btoa(
    `<svg xmlns="http://www.w3.org/2000/svg" width="220" height="140"><rect width="220" height="140" rx="16" fill="${fill}"/><path d="M82 76a30 30 0 1 1 54 16l-9 11m-1-16v17h17" stroke="#fff" stroke-width="6" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`
  )
}

export const branchImageDiff: GitDiffResult = {
  ...branchBinaryDiff,
  isImage: true,
  mimeType: 'image/svg+xml',
  originalContent: retryDiagram('#435590'),
  modifiedContent: retryDiagram('#276650')
}
