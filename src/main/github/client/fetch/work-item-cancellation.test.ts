import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as RepositoryModule from '../../github-api-repository'

const { ghExecFileAsyncMock, resolveCandidatesMock } = vi.hoisted(() => ({
  ghExecFileAsyncMock: vi.fn(),
  resolveCandidatesMock: vi.fn()
}))

vi.mock('../../../git/runner', () => ({
  ghExecFileAsync: ghExecFileAsyncMock,
  gitExecFileAsync: vi.fn()
}))

vi.mock('../../github-api-repository', async (importOriginal) => ({
  ...(await importOriginal<typeof RepositoryModule>()),
  resolveGitHubApiRepositoryCandidates: resolveCandidatesMock
}))

import { acquire, release } from '../../gh-utils'
import { getWorkItemByOwnerRepo } from './get-work-item'

const REPOSITORY = { owner: 'zpyoung', repo: 'workday-pando', host: 'github.com' }

beforeEach(() => {
  ghExecFileAsyncMock.mockReset()
  resolveCandidatesMock.mockResolvedValue({ candidates: [REPOSITORY], headRepo: REPOSITORY })
})

describe('cleanup pull request cancellation', () => {
  it('does not leave a timed-out lookup waiting for GitHub admission', async () => {
    for (let index = 0; index < 4; index += 1) {
      await acquire()
    }
    try {
      const controller = new AbortController()
      const pending = getWorkItemByOwnerRepo(
        '/pando',
        REPOSITORY,
        36,
        'pr',
        null,
        {},
        controller.signal
      )
      await Promise.resolve()
      controller.abort(new Error('cleanup deadline'))
      await expect(pending).rejects.toThrow('GitHub operation aborted')
      expect(ghExecFileAsyncMock).not.toHaveBeenCalled()
    } finally {
      for (let index = 0; index < 4; index += 1) {
        release()
      }
    }
  })

  it('aborts the active PR request without launching a REST fallback', async () => {
    const started = Promise.withResolvers<void>()
    const controller = new AbortController()
    ghExecFileAsyncMock.mockImplementation((_args: string[], options: { signal: AbortSignal }) => {
      expect(options.signal).toBe(controller.signal)
      started.resolve()
      return new Promise((_, reject) => {
        options.signal.addEventListener('abort', () => reject(options.signal.reason), {
          once: true
        })
      })
    })
    const pending = getWorkItemByOwnerRepo(
      '/pando',
      REPOSITORY,
      36,
      'pr',
      null,
      {},
      controller.signal
    )
    await started.promise
    controller.abort(new Error('cleanup cancelled'))
    await expect(pending).resolves.toBeNull()
    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(1)
  })
})
