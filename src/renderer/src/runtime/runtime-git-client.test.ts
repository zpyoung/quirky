import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  bulkDiscardRuntimeGitPaths,
  bulkStageRuntimeGitPaths
} from './runtime-git-working-tree-client'
import {
  cancelRuntimeGenerateCommitMessage,
  generateRuntimeCommitMessage,
  generateRuntimePullRequestFields
} from './runtime-git-generation-client'
import {
  commitRuntimeGit,
  fastForwardRuntimeGit,
  fetchRuntimeGit,
  pullRuntimeGit,
  pushRuntimeGit,
  rebaseRuntimeGitFromBase
} from './runtime-git-sync-client'
import { getRuntimeGitBranchCompare, getRuntimeGitDiff } from './runtime-git-diff-client'
import {
  getRuntimeGitHistory,
  getRuntimeGitIgnoredPaths,
  getRuntimeGitStatus,
  getRuntimeGitSubmoduleStatus,
  setRuntimeGitStatusUpstreamRefWatch
} from './runtime-git-status-client'
import {
  createCompatibleRuntimeStatusResponseIfNeeded,
  type RuntimeEnvironmentCallRequest
} from './runtime-compatibility-test-fixture'
import { localRuntimeApi } from './local-runtime-call.test-fixture'
import { clearRuntimeCompatibilityCacheForTests } from './runtime-rpc-client'
import { callScm } from './runtime-scm-client'
import { GIT_WRITE_RPC_TIMEOUT_MS } from '../../../shared/git-write-rpc-timeout'
import { requestSharedControl } from '../../../shared/remote-runtime-shared-control-requests'
import { resolveSharedControlPendingResponse } from '../../../shared/remote-runtime-shared-control-state'
import type { SharedControlPendingRequest } from '../../../shared/remote-runtime-shared-control-types'
import type { RuntimeRpcResponse } from '../../../shared/runtime-rpc-envelope'

const METHODS = [
  'git.status',
  'git.checkIgnored',
  'git.submoduleStatus',
  'git.diff',
  'git.branchCompare',
  'git.history',
  'git.bulkStage',
  'git.bulkDiscard',
  'git.commit',
  'git.fetch',
  'git.fastForward',
  'git.push',
  'git.rebaseFromBase',
  'git.generateCommitMessage',
  'git.generatePullRequestFields',
  'git.cancelGenerateCommitMessage'
]

const PAIRED = { kind: 'environment' as const, environmentId: 'env-1' }
const TARGETS = [
  { host: 'this machine', target: { kind: 'local' as const } },
  { host: 'a paired host', target: PAIRED }
]

/** What the owning host answers, whichever transport reached it. */
const answer = vi.fn<(method: string, params: unknown) => unknown>()
const pairedRequest =
  vi.fn<(request: RuntimeEnvironmentCallRequest & { timeoutMs?: number }) => void>()
const setStatusUpstreamRefWatch = vi.fn()
let runtime: ReturnType<typeof localRuntimeApi>

function contextFor(target: (typeof TARGETS)[number]['target']) {
  return { target, worktreeId: 'wt-1', worktreePath: '/repo' }
}

/** Sends paired calls through the real request deadline; `reply` runs once the host has the call. */
function stubPairedDeadlines(
  reply: (method: string, respond: (response: RuntimeRpcResponse<unknown>) => void) => void
): void {
  const pendingRequests = new Map<string, SharedControlPendingRequest<unknown>>()
  const call = ({
    method,
    params,
    timeoutMs = 15_000
  }: RuntimeEnvironmentCallRequest & { timeoutMs?: number }) =>
    requestSharedControl({
      pendingRequests,
      deviceToken: 'device-token',
      method,
      params,
      timeoutMs,
      ensureReady: async () => {},
      send: (requestId) =>
        reply(method, (response) =>
          resolveSharedControlPendingResponse(pendingRequests, requestId, response)
        )
    })
  vi.stubGlobal('window', { api: { runtimeEnvironments: { call } } })
}

afterEach(() => {
  vi.useRealTimers()
})

beforeEach(() => {
  clearRuntimeCompatibilityCacheForTests()
  answer.mockReset()
  pairedRequest.mockReset()
  setStatusUpstreamRefWatch.mockReset()
  runtime = localRuntimeApi(
    Object.fromEntries(
      METHODS.map((method) => [method, (params: unknown) => answer(method, params)])
    )
  )
  vi.stubGlobal('window', {
    api: {
      git: { setStatusUpstreamRefWatch },
      runtime,
      runtimeEnvironments: {
        call: async (args: RuntimeEnvironmentCallRequest) => {
          const status = createCompatibleRuntimeStatusResponseIfNeeded(args)
          if (status) {
            return status
          }
          pairedRequest(args)
          return {
            id: 'rpc-1',
            ok: true,
            result: await answer(args.method, args.params),
            _meta: { runtimeId: 'remote-runtime' }
          }
        }
      }
    }
  })
})

describe('runtime git client', () => {
  it.each(TARGETS)('preserves branch-compare admission for $host', async ({ target }) => {
    await getRuntimeGitBranchCompare(contextFor(target), 'origin/main', 'background')

    expect(answer.mock.calls).toEqual([
      [
        'git.branchCompare',
        { worktree: 'id:wt-1', baseRef: 'origin/main', admissionTier: 'background' }
      ]
    ])
  })

  it.each(TARGETS)('reads status, diffs and history from $host', async ({ target }) => {
    const context = contextFor(target)

    await getRuntimeGitStatus(context)
    await getRuntimeGitDiff(context, {
      filePath: 'src/a.ts',
      staged: false,
      compareAgainstHead: true
    })
    await getRuntimeGitHistory(context, { limit: 25, baseRef: 'origin/main' })

    expect(answer.mock.calls).toStrictEqual([
      ['git.status', { worktree: 'id:wt-1' }],
      [
        'git.diff',
        { worktree: 'id:wt-1', filePath: 'src/a.ts', staged: false, compareAgainstHead: true }
      ],
      ['git.history', { worktree: 'id:wt-1', limit: 25, baseRef: 'origin/main' }]
    ])
  })

  it('names a folder workspace by its full id and watches its backing folder', async () => {
    const workspaceId = '123e4567-e89b-12d3-a456-426614174000'
    const worktreeId = `folder-repo::/home/user::workspace:${workspaceId}`
    const context = {
      target: { kind: 'local' as const },
      worktreeId,
      worktreePath: `/home/user::workspace:${workspaceId}`
    }

    await getRuntimeGitStatus(context)
    await generateRuntimeCommitMessage(context)
    await generateRuntimePullRequestFields(context, {
      base: 'main',
      title: '',
      body: '',
      draft: false
    })
    await setRuntimeGitStatusUpstreamRefWatch(context, { executionHostId: 'local' })

    expect(answer.mock.calls.map(([, params]) => params)).toEqual(
      Array.from({ length: 3 }, () => expect.objectContaining({ worktree: `id:${worktreeId}` }))
    )
    expect(setStatusUpstreamRefWatch).toHaveBeenCalledWith(
      expect.objectContaining({ worktreeId, worktreePath: '/home/user' })
    )
  })

  it('names the workspace by path when the context has no worktree id', async () => {
    await getRuntimeGitStatus({
      target: { kind: 'local' },
      worktreeId: null,
      worktreePath: '/repo'
    })

    expect(answer).toHaveBeenCalledWith('git.status', { worktree: 'path:/repo' })
  })

  it.each(TARGETS)('asks $host for ignored files only when enabled', async ({ target }) => {
    await getRuntimeGitStatus(contextFor(target), { includeIgnored: true })
    await getRuntimeGitStatus(contextFor(target), { includeIgnored: false })

    expect(answer.mock.calls).toStrictEqual([
      ['git.status', { worktree: 'id:wt-1', includeIgnored: true }],
      ['git.status', { worktree: 'id:wt-1' }]
    ])
  })

  it.each(TARGETS)(
    'forwards a false line-stats request to $host and accepts stats from an older one',
    async ({ target }) => {
      const oldHostResult = {
        entries: [{ path: 'src/a.ts', status: 'modified', area: 'unstaged', added: 3, removed: 2 }],
        conflictOperation: 'unknown'
      }
      answer.mockReturnValue(oldHostResult)

      const result = await getRuntimeGitStatus(contextFor(target), { includeLineStats: false })

      expect(answer).toHaveBeenCalledWith('git.status', {
        worktree: 'id:wt-1',
        includeLineStats: false
      })
      expect(result).toEqual(oldHostResult)
    }
  )

  it.each(TARGETS)(
    'bypasses the upstream negative cache on $host only when enabled',
    async ({ target }) => {
      await getRuntimeGitStatus(contextFor(target), { bypassEffectiveUpstreamNegativeCache: true })
      await getRuntimeGitStatus(contextFor(target), { bypassEffectiveUpstreamNegativeCache: false })

      expect(answer.mock.calls).toStrictEqual([
        ['git.status', { worktree: 'id:wt-1', bypassEffectiveUpstreamNegativeCache: true }],
        ['git.status', { worktree: 'id:wt-1' }]
      ])
    }
  )

  it('cancels line-stat reuse work on this machine on abort', async () => {
    const controller = new AbortController()
    const status = Promise.withResolvers<unknown>()
    answer.mockReturnValue(status.promise)

    const request = getRuntimeGitStatus(contextFor({ kind: 'local' }), {
      reuseLineStats: true,
      signal: controller.signal
    })
    await vi.waitFor(() => expect(answer).toHaveBeenCalled())
    controller.abort()
    status.resolve({ entries: [], conflictOperation: 'unknown' })

    // Why: cancel is best-effort, so a status that still settles must not look fresh.
    await expect(request).rejects.toMatchObject({ name: 'AbortError' })
    expect(answer).toHaveBeenCalledWith('git.status', {
      worktree: 'id:wt-1',
      reuseLineStats: true
    })
    const callId = runtime.call.mock.calls[0]?.[0].callId
    expect(callId).toEqual(expect.any(String))
    expect(runtime.cancelCall).toHaveBeenCalledWith(callId)
  })

  it.each([{ signal: new AbortController().signal }, { signal: undefined }])(
    'keeps paired reuse refreshes on the pooled call transport (signal: $signal)',
    async ({ signal }) => {
      await getRuntimeGitStatus(contextFor(PAIRED), { reuseLineStats: true, signal })

      expect(answer).toHaveBeenCalledWith('git.status', {
        worktree: 'id:wt-1',
        reuseLineStats: true
      })
      expect(pairedRequest).toHaveBeenCalledOnce()
    }
  )

  it.each(TARGETS)('checks ignored paths on $host', async ({ target }) => {
    answer.mockReturnValue(['dist/bundle.js'])

    const result = await getRuntimeGitIgnoredPaths(contextFor(target), [
      'dist/bundle.js',
      'src/index.ts'
    ])

    expect(answer).toHaveBeenCalledWith('git.checkIgnored', {
      worktree: 'id:wt-1',
      paths: ['dist/bundle.js', 'src/index.ts']
    })
    expect(result).toEqual(['dist/bundle.js'])
  })

  it.each(TARGETS)('passes the submodule status area to $host', async ({ target }) => {
    await getRuntimeGitSubmoduleStatus(contextFor(target), 'vendor/lib', 'staged')

    expect(answer).toHaveBeenCalledWith('git.submoduleStatus', {
      worktree: 'id:wt-1',
      submodulePath: 'vendor/lib',
      area: 'staged'
    })
  })

  it.each(TARGETS)('runs bulk mutations and remote operations on $host', async ({ target }) => {
    const context = contextFor(target)
    const fork = { remoteName: 'fork', branchName: 'feature' }

    await bulkStageRuntimeGitPaths(context, ['a.ts', 'b.ts'])
    await bulkDiscardRuntimeGitPaths(context, ['c.ts', 'd.ts'])
    await commitRuntimeGit(context, 'feat: test')
    await cancelRuntimeGenerateCommitMessage(context)
    await pushRuntimeGit(context, { publish: true, pushTarget: fork })
    await fetchRuntimeGit(context, fork)
    await fastForwardRuntimeGit(context, fork)
    await rebaseRuntimeGitFromBase(context, 'origin/main')

    const worktree = 'id:wt-1'
    expect(answer.mock.calls).toEqual([
      ['git.bulkStage', { worktree, filePaths: ['a.ts', 'b.ts'] }],
      ['git.bulkDiscard', { worktree, filePaths: ['c.ts', 'd.ts'] }],
      ['git.commit', { worktree, message: 'feat: test' }],
      ['git.cancelGenerateCommitMessage', { worktree }],
      ['git.push', { worktree, publish: true, pushTarget: fork }],
      ['git.fetch', { worktree, pushTarget: fork }],
      ['git.fastForward', { worktree, pushTarget: fork }],
      ['git.rebaseFromBase', { worktree, baseRef: 'origin/main' }]
    ])
    expect(pairedRequest.mock.calls.map(([request]) => request.timeoutMs)).toEqual(
      target.kind === 'local'
        ? []
        : [
            15_000,
            15_000,
            GIT_WRITE_RPC_TIMEOUT_MS,
            5_000,
            GIT_WRITE_RPC_TIMEOUT_MS,
            GIT_WRITE_RPC_TIMEOUT_MS,
            GIT_WRITE_RPC_TIMEOUT_MS,
            GIT_WRITE_RPC_TIMEOUT_MS
          ]
    )
  })

  it.each([
    { name: 'commit', run: () => commitRuntimeGit(contextFor(PAIRED), 'feat: test') },
    { name: 'push', run: () => pushRuntimeGit(contextFor(PAIRED)) },
    { name: 'pull', run: () => pullRuntimeGit(contextFor(PAIRED)) },
    { name: 'fetch', run: () => fetchRuntimeGit(contextFor(PAIRED)) },
    { name: 'fast-forward', run: () => fastForwardRuntimeGit(contextFor(PAIRED)) },
    {
      name: 'rebase',
      run: () => rebaseRuntimeGitFromBase(contextFor(PAIRED), 'origin/main')
    },
    {
      name: 'folder workspace commit',
      run: () =>
        callScm(
          { owner: PAIRED, scope: { folderWorkspaceId: 'folder-1' } },
          { kind: 'commit', message: 'feat: test' }
        )
    }
  ])('waits for a $name that takes the paired host five minutes', async ({ run }) => {
    vi.useFakeTimers()
    const hostWorkMs = 5 * 60_000
    stubPairedDeadlines((method, respond) => {
      const status = createCompatibleRuntimeStatusResponseIfNeeded({ method })
      if (status) {
        respond(status)
        return
      }
      setTimeout(
        () =>
          respond({
            id: 'rpc-1',
            ok: true,
            result: { success: true },
            _meta: { runtimeId: 'remote-runtime' }
          }),
        hostWorkMs
      )
    })

    const outcome = run().then(
      () => 'finished',
      (error: unknown) => error
    )
    await vi.advanceTimersByTimeAsync(hostWorkMs)

    expect(await outcome).toBe('finished')
  })

  it('gives up on a commit within 30 seconds when the paired host never answers its probe', async () => {
    vi.useFakeTimers()
    const received: string[] = []
    stubPairedDeadlines((method) => received.push(method))

    const outcome = vi.fn<(error: unknown) => void>()
    void commitRuntimeGit(contextFor(PAIRED), 'feat: test').catch(outcome)
    await vi.advanceTimersByTimeAsync(30_000)

    expect(outcome).toHaveBeenCalledWith(expect.objectContaining({ code: 'runtime_timeout' }))
    expect(received).toEqual(['status.get'])
  })

  it('passes commit-message settings to a paired host', async () => {
    const commitMessageAi = {
      enabled: true,
      agentId: 'codex' as const,
      selectedModelByAgent: { codex: 'gpt-5.3-codex-spark' },
      selectedThinkingByModel: { 'gpt-5.3-codex-spark': 'medium' },
      customPrompt: 'Prefer concise subjects.',
      customAgentCommand: ''
    }
    const agentCmdOverrides = { codex: 'codex --profile work' }

    await generateRuntimeCommitMessage({
      ...contextFor(PAIRED),
      prefs: { defaultTuiAgent: 'codex', commitMessageAi, agentCmdOverrides }
    })

    expect(answer).toHaveBeenCalledWith('git.generateCommitMessage', {
      worktree: 'id:wt-1',
      defaultTuiAgent: 'codex',
      commitMessageAi,
      agentCmdOverrides,
      commitMessageDiscoveryHostKey: 'runtime:env-1'
    })
    expect(pairedRequest).toHaveBeenCalledWith(expect.objectContaining({ timeoutMs: 75_000 }))
  })

  it.each(TARGETS)('passes one-shot commit-message params to $host', async ({ target }) => {
    const sourceControlAiResolvedParams = {
      agentId: 'codex' as const,
      model: 'gpt-5.5',
      thinkingLevel: 'high',
      customPrompt: 'Use Conventional Commits.'
    }

    await generateRuntimeCommitMessage(contextFor(target), { sourceControlAiResolvedParams })

    expect(answer).toHaveBeenCalledWith(
      'git.generateCommitMessage',
      expect.objectContaining({ worktree: 'id:wt-1', sourceControlAiResolvedParams })
    )
  })
})
