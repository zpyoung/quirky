import { beforeEach, describe, expect, it, vi } from 'vitest'

const { ghExecFileAsyncMock, getRestPRByNumberMock } = vi.hoisted(() => ({
  ghExecFileAsyncMock: vi.fn(),
  getRestPRByNumberMock: vi.fn()
}))

vi.mock('../../gh-utils', () => ({
  ghExecFileAsync: ghExecFileAsyncMock,
  acquire: vi.fn(),
  release: vi.fn()
}))
vi.mock('../../github-api-repository', () => ({
  resolveGitHubRepoExecution: async () => ({
    ownerRepo: { owner: 'team', repo: 'quirky' },
    ghOptions: {}
  })
}))
vi.mock('../lookup/pr-number-lookup', () => ({
  getRestPRByNumber: getRestPRByNumberMock,
  getPRByNumber: async () => null
}))
vi.mock('../../pr-mutation-review-invalidation', () => ({
  invalidateReviewLookupsAfterPRMutation: vi.fn()
}))

import { mergePR } from './merge-pr'

const REVIEWED_HEAD = '1111111111111111111111111111111111111111'
const PUSHED_HEAD = '2222222222222222222222222222222222222222'

describe('mergePR exact-head fence', () => {
  beforeEach(() => {
    ghExecFileAsyncMock.mockReset()
    ghExecFileAsyncMock.mockResolvedValue({ stdout: '', stderr: '' })
    getRestPRByNumberMock.mockReset()
  })

  it('refuses without merging when the PR head moved past the reviewed head', async () => {
    getRestPRByNumberMock.mockResolvedValue({ headRefOid: PUSHED_HEAD })

    const result = await mergePR('/repo', 7, 'squash', null, null, REVIEWED_HEAD)

    expect(result.ok).toBe(false)
    expect(ghExecFileAsyncMock).not.toHaveBeenCalled()
  })

  it.each([
    [
      REVIEWED_HEAD,
      [
        'pr',
        'merge',
        '7',
        '--squash',
        '--repo',
        'team/quirky',
        '--match-head-commit',
        REVIEWED_HEAD
      ]
    ],
    [null, ['pr', 'merge', '7', '--squash', '--repo', 'team/quirky']]
  ])('merges with expected head %s', async (expectedHeadSha, argv) => {
    getRestPRByNumberMock.mockResolvedValue({ headRefOid: REVIEWED_HEAD })

    await expect(mergePR('/repo', 7, 'squash', null, null, expectedHeadSha)).resolves.toEqual({
      ok: true
    })
    expect(ghExecFileAsyncMock).toHaveBeenCalledWith(argv, expect.anything())
  })
})
