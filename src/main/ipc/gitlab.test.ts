import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Store } from '../persistence'
import type { Repo } from '../../shared/repo-types'
import { toSshExecutionHostId } from '../../shared/execution-host'

const ORIGINAL_PLATFORM = process.platform

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', {
    configurable: true,
    value: platform
  })
}

const {
  ipcHandlers,
  listMergeRequestsMock,
  getIssueMock,
  listIssuesMock,
  createIssueMock,
  updateIssueMock,
  addIssueCommentMock,
  closeMRMock,
  reopenMRMock,
  mergeMRMock,
  updateMRMock,
  updateMRReviewersMock,
  addMRCommentMock,
  addMRInlineCommentMock,
  resolveMRDiscussionMock,
  getJobTraceMock,
  retryJobMock,
  listLabelsMock,
  listAssignableUsersMock,
  listTodosMock,
  listWorkItemsMock,
  getWorkItemDetailsMock,
  getWorkItemByProjectRefMock,
  getMergeRequestMock,
  getMergeRequestForBranchMock,
  getProjectSlugMock
} = vi.hoisted(() => ({
  ipcHandlers: new Map<string, (...args: unknown[]) => unknown>(),
  listMergeRequestsMock: vi.fn(),
  getIssueMock: vi.fn(),
  listIssuesMock: vi.fn(),
  createIssueMock: vi.fn(),
  updateIssueMock: vi.fn(),
  addIssueCommentMock: vi.fn(),
  closeMRMock: vi.fn(),
  reopenMRMock: vi.fn(),
  mergeMRMock: vi.fn(),
  updateMRMock: vi.fn(),
  updateMRReviewersMock: vi.fn(),
  addMRCommentMock: vi.fn(),
  addMRInlineCommentMock: vi.fn(),
  resolveMRDiscussionMock: vi.fn(),
  getJobTraceMock: vi.fn(),
  retryJobMock: vi.fn(),
  listLabelsMock: vi.fn(),
  listAssignableUsersMock: vi.fn(),
  listTodosMock: vi.fn(),
  listWorkItemsMock: vi.fn(),
  getWorkItemDetailsMock: vi.fn(),
  getWorkItemByProjectRefMock: vi.fn(),
  getMergeRequestMock: vi.fn(),
  getMergeRequestForBranchMock: vi.fn(),
  getProjectSlugMock: vi.fn()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      ipcHandlers.set(channel, handler)
    })
  }
}))

vi.mock('../gitlab/client', () => ({
  addIssueComment: addIssueCommentMock,
  addMRInlineComment: addMRInlineCommentMock,
  addMRComment: addMRCommentMock,
  closeMR: closeMRMock,
  createIssue: createIssueMock,
  diagnoseAuth: vi.fn(),
  getAuthenticatedViewer: vi.fn(),
  getJobTrace: getJobTraceMock,
  getIssue: getIssueMock,
  getMergeRequest: getMergeRequestMock,
  getMergeRequestForBranch: getMergeRequestForBranchMock,
  getProjectSlug: getProjectSlugMock,
  getRateLimit: vi.fn(),
  getWorkItemByProjectRef: getWorkItemByProjectRefMock,
  listAssignableUsers: listAssignableUsersMock,
  listIssues: listIssuesMock,
  listLabels: listLabelsMock,
  listMergeRequests: listMergeRequestsMock,
  listTodos: listTodosMock,
  listWorkItems: listWorkItemsMock,
  mergeMR: mergeMRMock,
  reopenMR: reopenMRMock,
  resolveMRDiscussion: resolveMRDiscussionMock,
  retryJob: retryJobMock,
  updateIssue: updateIssueMock,
  updateMR: updateMRMock,
  updateMRReviewers: updateMRReviewersMock
}))

vi.mock('../gitlab/work-item-details', () => ({
  getWorkItemDetails: getWorkItemDetailsMock
}))

vi.mock('../gitlab/gitlab-project-recents', () => ({
  recordGitLabProjectRecent: vi.fn()
}))

import { registerGitLabHandlers } from './gitlab'

function repo(overrides: Partial<Repo> = {}): Repo {
  return {
    id: 'repo-local',
    path: '/local/quirky',
    displayName: 'Quirky',
    badgeColor: '#737373',
    addedAt: 1,
    ...overrides
  }
}

function storeWithRepos(
  repos: Repo[],
  projects: ReturnType<Store['getProjects']> = []
): Pick<Store, 'getRepos' | 'getRepo' | 'getProjects' | 'getSettings'> {
  return {
    getRepos: () => repos,
    getRepo: (id: string) => repos.find((candidate) => candidate.id === id),
    getProjects: () => projects,
    getSettings: () => ({}) as ReturnType<Store['getSettings']>
  }
}

describe('GitLab IPC handlers', () => {
  beforeEach(() => {
    setPlatform(ORIGINAL_PLATFORM)
    ipcHandlers.clear()
    for (const mock of [
      listMergeRequestsMock,
      getIssueMock,
      listIssuesMock,
      createIssueMock,
      updateIssueMock,
      addIssueCommentMock,
      closeMRMock,
      reopenMRMock,
      mergeMRMock,
      updateMRMock,
      updateMRReviewersMock,
      addMRCommentMock,
      addMRInlineCommentMock,
      resolveMRDiscussionMock,
      getJobTraceMock,
      retryJobMock,
      listLabelsMock,
      listAssignableUsersMock,
      listTodosMock,
      listWorkItemsMock,
      getWorkItemDetailsMock,
      getWorkItemByProjectRefMock,
      getMergeRequestMock,
      getMergeRequestForBranchMock,
      getProjectSlugMock
    ]) {
      mock.mockReset()
    }
  })

  it('resolves repoId and source host context before listing work items', async () => {
    const remoteRepo = repo({
      id: 'repo-ssh',
      path: '/ssh/quirky',
      connectionId: 'builder',
      executionHostId: toSshExecutionHostId('builder')
    })
    listWorkItemsMock.mockResolvedValueOnce({ items: [] })
    registerGitLabHandlers(storeWithRepos([repo(), remoteRepo]) as Store)

    const handler = ipcHandlers.get('gitlab:listWorkItems')
    await expect(
      handler?.(null, {
        repoPath: '/does/not/matter',
        repoId: 'repo-ssh',
        sourceContext: {
          kind: 'task-source',
          provider: 'gitlab',
          projectId: 'gitlab:stablyai/orca',
          hostId: toSshExecutionHostId('builder'),
          repoId: 'repo-ssh'
        }
      })
    ).resolves.toEqual({ items: [] })

    expect(listWorkItemsMock).toHaveBeenCalledWith(
      '/ssh/quirky',
      'opened',
      1,
      20,
      undefined,
      undefined,
      'builder'
    )
  })

  it('forwards the typed search query into listMRs and listWorkItems', async () => {
    listMergeRequestsMock.mockResolvedValueOnce({ items: [] })
    listWorkItemsMock.mockResolvedValueOnce({ items: [] })
    registerGitLabHandlers(storeWithRepos([repo()]) as Store)

    await ipcHandlers.get('gitlab:listMRs')?.(null, {
      repoPath: '/local/quirky',
      state: 'opened',
      page: 1,
      perPage: 20,
      query: '  fix login  '
    })
    await ipcHandlers.get('gitlab:listWorkItems')?.(null, {
      repoPath: '/local/quirky',
      state: 'opened',
      page: 1,
      perPage: 20,
      query: 'fix login'
    })

    // Why (#6263): the trimmed query must land in the 6th positional arg —
    // previously the slot was hardcoded to `undefined`, so search never worked.
    expect(listMergeRequestsMock).toHaveBeenCalledWith(
      '/local/quirky',
      'opened',
      1,
      20,
      undefined,
      'fix login',
      null,
      {},
      { involvement: undefined }
    )
    expect(listWorkItemsMock).toHaveBeenCalledWith(
      '/local/quirky',
      'opened',
      1,
      20,
      undefined,
      'fix login',
      null
    )
  })

  it('drops blank or whitespace-only search queries to undefined', async () => {
    listMergeRequestsMock.mockResolvedValueOnce({ items: [] })
    registerGitLabHandlers(storeWithRepos([repo()]) as Store)

    await ipcHandlers.get('gitlab:listMRs')?.(null, {
      repoPath: '/local/quirky',
      query: '   '
    })

    expect(listMergeRequestsMock).toHaveBeenCalledWith(
      '/local/quirky',
      'opened',
      1,
      20,
      undefined,
      undefined,
      null,
      {},
      { involvement: undefined }
    )
  })

  it('rejects source context for a different host', async () => {
    registerGitLabHandlers(
      storeWithRepos([repo({ id: 'repo-local', path: '/local/quirky' })]) as Store
    )

    const handler = ipcHandlers.get('gitlab:listWorkItems')
    await expect(
      handler?.(null, {
        repoPath: '/local/quirky',
        repoId: 'repo-local',
        sourceContext: {
          kind: 'task-source',
          provider: 'gitlab',
          projectId: 'gitlab:stablyai/orca',
          hostId: toSshExecutionHostId('builder'),
          repoId: 'repo-local'
        }
      })
    ).rejects.toThrow('source host does not match')
  })

  it('resolves pasted URL lookups by repoId and source host context', async () => {
    const remoteRepo = repo({
      id: 'repo-ssh',
      path: '/ssh/quirky',
      connectionId: 'builder',
      executionHostId: toSshExecutionHostId('builder')
    })
    getWorkItemByProjectRefMock.mockResolvedValueOnce({
      type: 'issue',
      number: 42,
      title: 'Remote issue'
    })
    registerGitLabHandlers(storeWithRepos([repo(), remoteRepo]) as Store)

    const handler = ipcHandlers.get('gitlab:workItemByPath')
    await expect(
      handler?.(null, {
        repoPath: '/local/quirky',
        repoId: 'repo-ssh',
        sourceContext: {
          kind: 'task-source',
          provider: 'gitlab',
          projectId: 'gitlab:stablyai/orca',
          hostId: toSshExecutionHostId('builder'),
          repoId: 'repo-ssh'
        },
        host: 'gitlab.com',
        path: 'stablyai/orca',
        iid: 42,
        type: 'issue'
      })
    ).resolves.toMatchObject({ number: 42 })

    expect(getWorkItemByProjectRefMock).toHaveBeenCalledWith(
      '/ssh/quirky',
      { host: 'gitlab.com', path: 'stablyai/orca' },
      42,
      'issue',
      'builder'
    )
  })

  // Regression for #7732: raw CI traces routinely exceed the 1 MB runtime transport
  // frame cap, so the Checks panel opts into a main-side excerpt.
  it('bounds the job trace in main when the caller asks for a log excerpt', async () => {
    const noisyTrace = [
      'section_start:1699000000:build\r\u001b[0K$ pnpm build',
      ...Array.from({ length: 400 }, (_, index) => `line ${index}`),
      '\u001b[0;31mERROR: Job failed: exit code 1\u001b[0m'
    ].join('\n')
    getJobTraceMock.mockResolvedValue({ ok: true, trace: noisyTrace })
    registerGitLabHandlers(storeWithRepos([repo()]) as Store)

    const raw = (await ipcHandlers.get('gitlab:jobTrace')?.(null, {
      repoPath: '/local/quirky',
      jobId: 99
    })) as { ok: true; trace: string }
    const excerpt = (await ipcHandlers.get('gitlab:jobTrace')?.(null, {
      repoPath: '/local/quirky',
      jobId: 99,
      logExcerpt: true
    })) as { ok: true; trace: string }

    expect(raw.trace).toBe(noisyTrace)
    expect(excerpt.trace).toContain('ERROR: Job failed: exit code 1')
    expect(excerpt.trace).not.toContain('section_start')
    expect(excerpt.trace).not.toContain('line 0\n')
    expect(excerpt.trace.length).toBeLessThan(noisyTrace.length)
  })
})
