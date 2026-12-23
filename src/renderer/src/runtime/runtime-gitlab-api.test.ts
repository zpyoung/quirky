import { describe, expect, it, vi } from 'vitest'
import type { TaskSourceContext } from '../../../shared/task-source-context'
import { GITLAB_WEB_RPC_METHODS } from '@/web/preload-api/web-gitlab-routes'
import { createRuntimeGitLabApi, type GitLabApi } from './runtime-gitlab-api'

function recordingApi(supported = true) {
  const calls: { method: string; params: unknown }[] = []
  const api = createRuntimeGitLabApi({
    call: <Result>(method: string, params?: unknown): Promise<Result> => {
      calls.push({ method, params })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these cases assert the request, never the reply.
      return Promise.resolve({ ok: true, items: [] } as Result)
    },
    supportsCapability: vi.fn().mockResolvedValue(supported)
  })
  return { api, calls }
}

describe('createRuntimeGitLabApi', () => {
  it('routes every method through the expected RPC method', async () => {
    const { api, calls } = recordingApi()
    const repoPath = '/workspace/repo'

    const routeCases: {
      key: keyof typeof GITLAB_WEB_RPC_METHODS
      invoke: (gl: GitLabApi) => Promise<unknown>
      expectedMethod: string
      expectedParams: unknown
    }[] = [
      {
        key: 'diagnoseAuth',
        invoke: (gl) => gl.diagnoseAuth(),
        expectedMethod: 'gitlab.diagnoseAuth',
        expectedParams: undefined
      },
      {
        key: 'rateLimit',
        invoke: (gl) => gl.rateLimit({ force: true, host: 'gitlab.example.com' }),
        expectedMethod: 'gitlab.rateLimit',
        expectedParams: { force: true, host: 'gitlab.example.com' }
      },
      {
        key: 'listMRs',
        invoke: (gl) => gl.listMRs({ repoPath, state: 'opened', page: 1, perPage: 50 }),
        expectedMethod: 'gitlab.listMRs',
        expectedParams: { repoPath, repo: repoPath, state: 'opened', page: 1, perPage: 50 }
      },
      {
        key: 'listWorkItems',
        invoke: (gl) => gl.listWorkItems({ repoPath, state: 'closed', page: 2, perPage: 25 }),
        expectedMethod: 'gitlab.listWorkItems',
        expectedParams: { repoPath, repo: repoPath, state: 'closed', page: 2, perPage: 25 }
      },
      {
        key: 'listIssues',
        invoke: (gl) => gl.listIssues({ repoPath, state: 'all', assignee: '@me', limit: 30 }),
        expectedMethod: 'gitlab.listIssues',
        expectedParams: { repoPath, repo: repoPath, state: 'all', assignee: '@me', limit: 30 }
      },
      {
        key: 'createIssue',
        invoke: (gl) => gl.createIssue({ repoPath, title: 'Bug', body: 'Details' }),
        expectedMethod: 'gitlab.createIssue',
        expectedParams: { repoPath, repo: repoPath, title: 'Bug', body: 'Details' }
      },
      {
        key: 'updateIssue',
        invoke: (gl) => gl.updateIssue({ repoPath, number: 7, updates: { state: 'closed' } }),
        expectedMethod: 'gitlab.updateIssue',
        expectedParams: { repoPath, repo: repoPath, number: 7, updates: { state: 'closed' } }
      },
      {
        key: 'addIssueComment',
        invoke: (gl) => gl.addIssueComment({ repoPath, number: 7, body: 'Fixed' }),
        expectedMethod: 'gitlab.addIssueComment',
        expectedParams: { repoPath, repo: repoPath, number: 7, body: 'Fixed' }
      },
      {
        key: 'listLabels',
        invoke: (gl) => gl.listLabels({ repoPath }),
        expectedMethod: 'gitlab.listLabels',
        expectedParams: { repoPath, repo: repoPath }
      },
      {
        key: 'listAssignableUsers',
        invoke: (gl) => gl.listAssignableUsers({ repoPath }),
        expectedMethod: 'gitlab.listAssignableUsers',
        expectedParams: { repoPath, repo: repoPath }
      },
      {
        key: 'todos',
        invoke: (gl) => gl.todos({ repoPath }),
        expectedMethod: 'gitlab.todos',
        expectedParams: { repoPath, repo: repoPath }
      },
      {
        key: 'workItemDetails',
        invoke: (gl) => gl.workItemDetails({ repoPath, iid: 8, type: 'mr' }),
        expectedMethod: 'gitlab.workItemDetails',
        expectedParams: { repoPath, repo: repoPath, iid: 8, type: 'mr' }
      },
      {
        key: 'closeMR',
        invoke: (gl) => gl.closeMR({ repoPath, iid: 8 }),
        expectedMethod: 'gitlab.updateMRState',
        expectedParams: { repoPath, repo: repoPath, iid: 8, state: 'closed' }
      },
      {
        key: 'reopenMR',
        invoke: (gl) => gl.reopenMR({ repoPath, iid: 8 }),
        expectedMethod: 'gitlab.updateMRState',
        expectedParams: { repoPath, repo: repoPath, iid: 8, state: 'opened' }
      },
      {
        key: 'mergeMR',
        invoke: (gl) => gl.mergeMR({ repoPath, iid: 8, method: 'squash' }),
        expectedMethod: 'gitlab.mergeMR',
        expectedParams: { repoPath, repo: repoPath, iid: 8, method: 'squash' }
      },
      {
        key: 'updateMR',
        invoke: (gl) => gl.updateMR({ repoPath, iid: 8, updates: { title: 'New title' } }),
        expectedMethod: 'gitlab.updateMR',
        expectedParams: { repoPath, repo: repoPath, iid: 8, updates: { title: 'New title' } }
      },
      {
        key: 'updateMRReviewers',
        invoke: (gl) => gl.updateMRReviewers({ repoPath, iid: 8, reviewerIds: [1, 2] }),
        expectedMethod: 'gitlab.updateMRReviewers',
        expectedParams: { repoPath, repo: repoPath, iid: 8, reviewerIds: [1, 2] }
      },
      {
        key: 'addMRComment',
        invoke: (gl) => gl.addMRComment({ repoPath, iid: 8, body: 'Ship it' }),
        expectedMethod: 'gitlab.addMRComment',
        expectedParams: { repoPath, repo: repoPath, iid: 8, body: 'Ship it' }
      },
      {
        key: 'addMRInlineComment',
        invoke: (gl) =>
          gl.addMRInlineComment({
            repoPath,
            iid: 8,
            input: {
              body: 'Please fix',
              path: 'src/app.ts',
              line: 12,
              baseSha: 'base',
              startSha: 'start',
              headSha: 'head'
            }
          }),
        expectedMethod: 'gitlab.addMRInlineComment',
        expectedParams: {
          repoPath,
          repo: repoPath,
          iid: 8,
          input: {
            body: 'Please fix',
            path: 'src/app.ts',
            line: 12,
            baseSha: 'base',
            startSha: 'start',
            headSha: 'head'
          }
        }
      },
      {
        key: 'resolveMRDiscussion',
        invoke: (gl) =>
          gl.resolveMRDiscussion({
            repoPath,
            iid: 8,
            discussionId: 'discussion-1',
            resolved: true
          }),
        expectedMethod: 'gitlab.resolveMRDiscussion',
        expectedParams: {
          repoPath,
          repo: repoPath,
          iid: 8,
          discussionId: 'discussion-1',
          resolved: true
        }
      },
      {
        key: 'jobTrace',
        invoke: (gl) => gl.jobTrace({ repoPath, jobId: 99 }),
        expectedMethod: 'gitlab.jobTrace',
        expectedParams: { repoPath, repo: repoPath, jobId: 99 }
      },
      {
        key: 'retryJob',
        invoke: (gl) => gl.retryJob({ repoPath, jobId: 99 }),
        expectedMethod: 'gitlab.retryJob',
        expectedParams: { repoPath, repo: repoPath, jobId: 99 }
      },
      {
        key: 'workItemByPath',
        invoke: (gl) =>
          gl.workItemByPath({
            repoPath,
            host: 'gitlab.example.com',
            path: 'group/project',
            iid: 7,
            type: 'issue'
          }),
        expectedMethod: 'gitlab.workItemByPath',
        expectedParams: {
          repoPath,
          repo: repoPath,
          host: 'gitlab.example.com',
          path: 'group/project',
          iid: 7,
          type: 'issue'
        }
      }
    ]

    expect(routeCases.map((routeCase) => routeCase.key).sort()).toEqual(
      Object.keys(GITLAB_WEB_RPC_METHODS).sort()
    )

    for (const routeCase of routeCases) {
      await routeCase.invoke(api)
    }

    expect(calls).toEqual(
      routeCases.map((routeCase) => ({
        method: routeCase.expectedMethod,
        params: routeCase.expectedParams
      }))
    )
  })

  it('selects the repo by id when one is provided', async () => {
    const { api, calls } = recordingApi()
    const sourceContext: TaskSourceContext = {
      kind: 'task-source',
      provider: 'gitlab',
      projectId: 'gitlab:gitlab.example.com/group/project',
      hostId: 'runtime:web-env-1',
      repoId: 'repo-gitlab-runtime'
    }

    await api.listIssues({
      repoPath: '/workspace/repo',
      repoId: 'repo-gitlab-runtime',
      sourceContext,
      state: 'opened'
    })

    expect(calls).toEqual([
      {
        method: 'gitlab.listIssues',
        params: {
          repoPath: '/workspace/repo',
          repoId: 'repo-gitlab-runtime',
          sourceContext,
          repo: 'id:repo-gitlab-runtime',
          state: 'opened'
        }
      }
    ])
  })

  it('does not send the ready semantic field to an older paired host', async () => {
    const { api, calls } = recordingApi(false)

    await expect(
      api.updateMR({ repoPath: '/workspace/repo', iid: 8, updates: { readyForReview: true } })
    ).resolves.toMatchObject({ ok: false })
    expect(calls).toEqual([])
  })

  it('drops a head sha the merge schema would reject', async () => {
    const { api, calls } = recordingApi()

    await api.mergeMR({ repoPath: '/workspace/repo', iid: 8, expectedHeadSha: 'abc123' })

    expect(calls[0]?.params).toMatchObject({ expectedHeadSha: undefined })
  })
})
