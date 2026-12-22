import { describe, expect, it } from 'vitest'
import {
  QuirkyRuntimeService,
  getGitHubPRCheckDetailsMock,
  getGitHubWorkItemByOwnerRepoMock,
  getGitHubWorkItemDetailsMock,
  getGitHubWorkItemMock,
  getIssueMock,
  listGitHubIssuesMock,
  removeGitHubPRReviewersMock,
  requestGitHubPRReviewersMock
} from '../quirky-runtime-test-mocks.spec'
import { TEST_REPO_ID, TEST_REPO_PATH, store } from '../quirky-runtime-test-fixtures.spec'

describe('QuirkyRuntimeService', () => {
  describe('checkRepoHooks status', () => {
    const remoteStore = {
      ...store,
      getRepos: () => [
        {
          id: TEST_REPO_ID,
          path: '/remote/repo',
          displayName: 'repo',
          badgeColor: 'blue',
          addedAt: 1,
          connectionId: 'ssh-1'
        }
      ]
    }

    it('reports an error when the SSH filesystem provider is unavailable', async () => {
      const runtime = new QuirkyRuntimeService(remoteStore as never)

      await expect(runtime.checkRepoHooks('id:repo-1')).resolves.toEqual({
        status: 'error',
        hasHooks: false,
        hooks: null,
        mayNeedUpdate: false
      })
    })

    it('reports an SSH quirky.yaml as an error without reading any filesystem', async () => {
      const runtime = new QuirkyRuntimeService(remoteStore as never)

      await expect(runtime.checkRepoHooks('id:repo-1')).resolves.toMatchObject({
        status: 'error',
        hasHooks: false
      })
    })

    it('reports ok for a local repo hook check', async () => {
      const runtime = new QuirkyRuntimeService(store as never)

      await expect(runtime.checkRepoHooks('id:repo-1')).resolves.toMatchObject({ status: 'ok' })
    })
  })

  it('reports SSH issue commands as unreadable and refuses writes without touching any filesystem', async () => {
    const remoteStore = {
      ...store,
      getRepos: () => [
        {
          id: TEST_REPO_ID,
          path: '/remote/repo',
          displayName: 'repo',
          badgeColor: 'blue',
          addedAt: 1,
          connectionId: 'ssh-1'
        }
      ]
    }
    const runtime = new QuirkyRuntimeService(remoteStore as never)

    await expect(runtime.readRepoIssueCommand('id:repo-1')).resolves.toMatchObject({
      status: 'error',
      localContent: null,
      sharedContent: null,
      effectiveContent: null,
      localFilePath: '/remote/repo/.quirky/issue-command',
      source: 'none'
    })
    await expect(runtime.writeRepoIssueCommand('id:repo-1', '   ')).rejects.toThrow(
      'Remote filesystem unavailable'
    )
  })

  it('allows host integration slug helpers for SSH repos through provider-aware GitHub clients', async () => {
    const prRepo = { owner: 'acme', repo: 'quirky', host: 'github.acme.test' }
    getIssueMock.mockResolvedValueOnce({ number: 12, title: 'Remote issue' })
    listGitHubIssuesMock.mockResolvedValueOnce({
      items: [{ number: 7, title: 'Remote issue list item' }]
    })
    const remoteStore = {
      ...store,
      getRepos: () => [
        {
          id: TEST_REPO_ID,
          path: '/remote/repo',
          displayName: 'repo',
          badgeColor: 'blue',
          addedAt: 1,
          connectionId: 'ssh-1'
        }
      ]
    }
    const runtime = new QuirkyRuntimeService(remoteStore as never)

    await expect(runtime.getRepoSlug('id:repo-1')).resolves.toBeNull()
    await expect(runtime.getRepoIssue('id:repo-1', 12)).resolves.toEqual({
      number: 12,
      title: 'Remote issue'
    })
    await expect(runtime.listRepoIssues('id:repo-1', 10)).resolves.toEqual([
      { number: 7, title: 'Remote issue list item' }
    ])
    await expect(runtime.requestRepoPRReviewers('id:repo-1', 7, ['alex'], prRepo)).resolves.toEqual(
      {
        ok: true
      }
    )
    await expect(runtime.removeRepoPRReviewers('id:repo-1', 7, ['alex'], prRepo)).resolves.toEqual({
      ok: true
    })
    expect(getIssueMock).toHaveBeenCalledWith('/remote/repo', 12, 'ssh-1')
    expect(listGitHubIssuesMock).toHaveBeenCalledWith('/remote/repo', 10, undefined, 'ssh-1')
    expect(requestGitHubPRReviewersMock).toHaveBeenCalledWith(
      '/remote/repo',
      7,
      ['alex'],
      'ssh-1',
      prRepo
    )
    expect(removeGitHubPRReviewersMock).toHaveBeenCalledWith(
      '/remote/repo',
      7,
      ['alex'],
      'ssh-1',
      prRepo
    )
  })

  it('pins explicit origin preference on runtime open-by-number work item lookups', async () => {
    const originRepo = {
      id: TEST_REPO_ID,
      path: TEST_REPO_PATH,
      displayName: 'repo',
      badgeColor: 'blue',
      addedAt: 1,
      issueSourcePreference: 'origin' as const
    }
    const runtime = new QuirkyRuntimeService({
      ...store,
      getRepos: () => [originRepo],
      getRepo: (id: string) => (id === originRepo.id ? originRepo : undefined)
    } as never)
    const prRepo = { owner: 'acme', repo: 'quirky' }

    await runtime.getRepoWorkItem('id:repo-1', 42, 'pr')
    await runtime.getRepoWorkItemDetails('id:repo-1', 42, 'pr')
    await runtime.getRepoWorkItemByOwnerRepo('id:repo-1', prRepo, 42, 'pr')

    expect(getGitHubWorkItemMock).toHaveBeenCalledWith(TEST_REPO_PATH, 42, 'pr', null, {}, 'origin')
    expect(getGitHubWorkItemDetailsMock).toHaveBeenCalledWith(
      TEST_REPO_PATH,
      42,
      'pr',
      null,
      {},
      'origin'
    )
    // Why: explicit owner/repo already pins identity, so it stays preference-free.
    expect(getGitHubWorkItemByOwnerRepoMock).toHaveBeenCalledWith(
      TEST_REPO_PATH,
      prRepo,
      42,
      'pr',
      null
    )
  })

  it('forwards check-details cancellation without local Git overrides', async () => {
    const runtime = new QuirkyRuntimeService(store)
    const signal = new AbortController().signal

    await runtime.getRepoPRCheckDetails('id:repo-1', { checkRunId: 9 }, signal)

    expect(getGitHubPRCheckDetailsMock).toHaveBeenCalledWith(
      TEST_REPO_PATH,
      {
        checkRunId: 9,
        prRepo: null
      },
      null,
      {},
      signal
    )
  })
})
