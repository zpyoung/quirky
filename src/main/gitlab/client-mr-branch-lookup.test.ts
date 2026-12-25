import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as GlUtils from './gl-utils'
import { derivePipelineStatus, mapMRInfo } from './mappers'
import { gitlabMrCheckCases } from '../../shared/gitlab-mr-checks.test-fixture'
import { mapGitLabReview } from '../source-control/forge-review-mappers'
import {
  __resetHostedReviewBranchCacheForTests,
  withHostedReviewBranchCache
} from '../source-control/hosted-review-branch-cache'

const {
  glabExecFileAsyncMock,
  glabApiWithHeadersMock,
  getGlabKnownHostsMock,
  getProjectRefMock,
  resolveIssueSourceMock,
  acquireMock,
  releaseMock,
  gitExecFileAsyncMock
} = vi.hoisted(() => ({
  glabExecFileAsyncMock: vi.fn(),
  glabApiWithHeadersMock: vi.fn(),
  getGlabKnownHostsMock: vi.fn(),
  getProjectRefMock: vi.fn(),
  resolveIssueSourceMock: vi.fn(),
  acquireMock: vi.fn(),
  releaseMock: vi.fn(),
  gitExecFileAsyncMock: vi.fn()
}))

// Why: the #9171 default-branch guard resolves the repo default branch via
// git; keep those probes hermetic instead of spawning real git processes.
vi.mock('../git/runner', () => ({
  gitExecFileAsync: gitExecFileAsyncMock
}))

vi.mock('./gl-utils', async () => {
  const actual = await vi.importActual<typeof GlUtils>('./gl-utils')
  return {
    ...actual,
    glabExecFileAsync: glabExecFileAsyncMock,
    glabApiWithHeaders: glabApiWithHeadersMock,
    getGlabKnownHosts: getGlabKnownHostsMock,
    getProjectRef: getProjectRefMock,
    resolveIssueSource: resolveIssueSourceMock,
    acquire: acquireMock,
    release: releaseMock
  }
})

import {
  _resetProjectRefCache,
  getMergeRequest,
  getMergeRequestForBranch,
  getMergeRequestForBranchOrThrow
} from './client'
import { __resetTrackedUpstreamBranchCacheForTests } from '../github/client/lookup/tracked-upstream-cache'
import { resetGitLabMrMocks } from './client-mr-test-harness'

type MergeRequestDetail = Parameters<typeof mapMRInfo>[0]
type BranchMergeRequest = MergeRequestDetail & { source_project_id: number | null }

function mockBranchLookup(mr: MergeRequestDetail): void {
  glabExecFileAsyncMock
    .mockResolvedValueOnce({ stdout: JSON.stringify([mr]) })
    .mockResolvedValueOnce({ stdout: JSON.stringify(mr) })
}

/** Serves branch rows newest-updated first, honoring per_page as GitLab does, plus each MR's detail. */
function mockBranchMergeRequests(
  rows: BranchMergeRequest[],
  readForkProject?: () => Promise<{ stdout: string }>
): void {
  glabExecFileAsyncMock.mockImplementation(async (args: string[]) => {
    const url = new URL(args[1], 'https://gitlab.com/api/v4/')
    if (url.searchParams.has('source_branch')) {
      const perPage = Number(url.searchParams.get('per_page'))
      return { stdout: JSON.stringify(rows.slice(0, perPage)) }
    }
    if (readForkProject && url.pathname.endsWith('/projects/me%2Fp')) {
      return readForkProject()
    }
    const detail = rows.find((mr) => url.pathname.endsWith(`/merge_requests/${mr.iid}`))
    if (!detail) {
      throw new Error(`unexpected glab call: ${args.join(' ')}`)
    }
    return { stdout: JSON.stringify(detail) }
  })
}

describe('gitlab client — MR operations', () => {
  afterEach(() => {
    vi.useRealTimers()
    __resetHostedReviewBranchCacheForTests()
  })

  beforeEach(() => {
    resetGitLabMrMocks({
      glabExecFileAsyncMock,
      glabApiWithHeadersMock,
      getGlabKnownHostsMock,
      getProjectRefMock,
      resolveIssueSourceMock,
      acquireMock,
      releaseMock,
      gitExecFileAsyncMock
    })
  })

  it('getMergeRequestForBranchOrThrow surfaces a glab failure instead of null (finding 4)', async () => {
    getProjectRefMock.mockResolvedValue({ host: 'gitlab.com', path: 'g/p' })
    glabExecFileAsyncMock.mockRejectedValue(new Error('glab: connection refused'))

    // The swallowing variant collapses a real failure into a false "no MR".
    await expect(getMergeRequestForBranch('/repo', 'feature/x')).resolves.toBeNull()
    // The throwing variant makes the failure visible so eligibility records
    // `unavailable` rather than a false "No merge request found".
    await expect(getMergeRequestForBranchOrThrow('/repo', 'feature/x')).rejects.toThrow(
      /connection refused/
    )
  })

  it.each(gitlabMrCheckCases)('maps $name to the shared consumer review', ({ raw, review }) => {
    expect(mapGitLabReview(mapMRInfo(raw, derivePipelineStatus(raw.head_pipeline)))).toStrictEqual(
      review
    )
  })

  describe('getMergeRequest', () => {
    it('fetches the MR with rolled-up pipeline status', async () => {
      getProjectRefMock.mockResolvedValueOnce({ host: 'gitlab.com', path: 'g/p' })
      glabExecFileAsyncMock.mockResolvedValueOnce({
        stdout: JSON.stringify({
          iid: 10,
          title: 'Add feature',
          state: 'opened',
          web_url: 'https://gitlab.com/g/p/-/merge_requests/10',
          updated_at: '2026-05-05T00:00:00Z',
          sha: 'deadbeef',
          head_pipeline: { status: 'success' },
          detailed_merge_status: 'mergeable'
        })
      })
      const mr = await getMergeRequest('/repo', 10)
      expect(mr).toMatchObject({
        number: 10,
        title: 'Add feature',
        state: 'opened',
        url: 'https://gitlab.com/g/p/-/merge_requests/10',
        pipelineStatus: 'success',
        mergeable: 'MERGEABLE',
        headSha: 'deadbeef',
        projectRef: { host: 'gitlab.com', path: 'g/p' }
      })
      expect(glabExecFileAsyncMock).toHaveBeenCalledWith(
        ['api', 'projects/g%2Fp/merge_requests/10'],
        { cwd: '/repo' }
      )
    })

    it('falls back to `glab mr view` when project ref is unresolved', async () => {
      getProjectRefMock.mockResolvedValueOnce(null)
      glabExecFileAsyncMock.mockResolvedValueOnce({
        stdout: JSON.stringify({ iid: 5, title: 't', state: 'opened' })
      })
      await getMergeRequest('/repo', 5)
      expect(glabExecFileAsyncMock).toHaveBeenCalledWith(['mr', 'view', '5', '--output', 'json'], {
        cwd: '/repo'
      })
    })

    it('returns null when glab errors', async () => {
      getProjectRefMock.mockResolvedValueOnce({ host: 'gitlab.com', path: 'g/p' })
      glabExecFileAsyncMock.mockRejectedValueOnce(new Error('not found'))
      await expect(getMergeRequest('/repo', 99)).resolves.toBeNull()
    })

    it('treats neutral pipeline (no head_pipeline) as neutral status', async () => {
      getProjectRefMock.mockResolvedValueOnce({ host: 'gitlab.com', path: 'g/p' })
      glabExecFileAsyncMock.mockResolvedValueOnce({
        stdout: JSON.stringify({
          iid: 1,
          title: 't',
          state: 'opened',
          head_pipeline: null
        })
      })
      const mr = await getMergeRequest('/repo', 1)
      expect(mr?.pipelineStatus).toBe('neutral')
    })
  })

  describe('getMergeRequestForBranch', () => {
    it('settles mergeable manual pipelines consistently for by-number, linked and discovered MRs', async () => {
      getProjectRefMock.mockResolvedValue({ host: 'gitlab.com', path: 'g/p' })
      const detail = {
        iid: 7,
        title: 'Manual release',
        state: 'opened',
        head_pipeline: { status: 'manual' },
        detailed_merge_status: 'mergeable'
      }
      glabExecFileAsyncMock.mockImplementation(async (args: string[]) => ({
        stdout: JSON.stringify(args[1].includes('source_branch=') ? [{ iid: 7 }] : detail)
      }))
      const reviews = await Promise.all([
        getMergeRequest('/repo', 7),
        getMergeRequestForBranch('/repo', 'feature/manual', 7),
        getMergeRequestForBranch('/repo', 'feature/manual')
      ])
      expect(reviews.every((mr) => mr?.pipelineStatus === 'neutral')).toBe(true)
      expect(reviews.every((mr) => mr?.mergeable === 'MERGEABLE')).toBe(true)
      expect(glabExecFileAsyncMock).toHaveBeenCalledTimes(4)
    })

    it('finds the most recently updated MR for a branch across states', async () => {
      getProjectRefMock.mockResolvedValueOnce({ host: 'gitlab.com', path: 'g/p' })
      mockBranchLookup({
        iid: 7,
        title: 'WIP',
        state: 'merged',
        sha: 'abc',
        head_pipeline: { status: 'success' }
      })

      const mr = await getMergeRequestForBranch('/repo', 'feature/foo')
      expect(mr?.number).toBe(7)
      expect(mr?.state).toBe('merged')
      expect(mr?.pipelineStatus).toBe('success')
      expect(glabExecFileAsyncMock).toHaveBeenCalledWith(
        [
          'api',
          'projects/g%2Fp/merge_requests?source_branch=feature%2Ffoo&order_by=updated_at&sort=desc&per_page=50&with_merge_status_recheck=true'
        ],
        { cwd: '/repo' }
      )
    })

    it.each(['closed', 'merged'])(
      'prefers an open MR over a more recently updated %s MR on the same branch',
      async (state) => {
        getProjectRefMock.mockResolvedValueOnce({ host: 'gitlab.com', path: 'g/p' })
        mockBranchMergeRequests([
          { iid: 1, title: 'Superseded', state, source_project_id: 1 },
          {
            iid: 2,
            title: 'Replacement',
            state: 'opened',
            source_project_id: 1,
            head_pipeline: { status: 'running' }
          }
        ])

        await expect(getMergeRequestForBranch('/repo', 'release/next')).resolves.toMatchObject({
          number: 2,
          state: 'opened',
          pipelineStatus: 'pending'
        })
      }
    )

    it('uses the most recently updated MR when none on the branch is open', async () => {
      getProjectRefMock.mockResolvedValueOnce({ host: 'gitlab.com', path: 'g/p' })
      mockBranchMergeRequests([
        { iid: 1, title: 'Closed last', state: 'closed', source_project_id: 1 },
        { iid: 2, title: 'Merged earlier', state: 'merged', source_project_id: 1 }
      ])

      await expect(getMergeRequestForBranch('/repo', 'release/next')).resolves.toMatchObject({
        number: 1,
        state: 'closed'
      })
    })

    it.each([
      { newestSource: 1, openSource: 2 },
      { newestSource: 1, openSource: null },
      { newestSource: null, openSource: null }
    ])(
      'keeps the newest MR over an open one from another fork: %j',
      async ({ newestSource, openSource }) => {
        getProjectRefMock.mockResolvedValue({ host: 'gitlab.com', path: 'g/p' })
        mockBranchMergeRequests([
          { iid: 50, title: 'Just merged', state: 'merged', source_project_id: newestSource },
          { iid: 30, title: 'Fork MR', state: 'opened', source_project_id: openSource }
        ])

        await expect(getMergeRequestForBranch('/repo', 'patch-1')).resolves.toMatchObject({
          number: 50,
          state: 'merged'
        })
        await expect(getMergeRequestForBranch('/repo', 'main')).resolves.toBeNull()
      }
    )

    // Why: GitLab does not proactively recompute merge status on list endpoints, so without the
    // recheck request the row can sit at `unchecked` forever and the sidebar merge button — which
    // gates on MERGEABLE — never becomes available.
    it('asks GitLab to recheck merge status on the branch lookup', async () => {
      getProjectRefMock.mockResolvedValueOnce({ host: 'gitlab.com', path: 'g/p' })
      glabExecFileAsyncMock.mockResolvedValueOnce({ stdout: '[]' })

      await getMergeRequestForBranch('/repo', 'feature/recheck')
      const callArgs = glabExecFileAsyncMock.mock.calls[0][0] as string[]
      expect(callArgs[1]).toContain('with_merge_status_recheck=true')
    })

    it('uses legacy pipeline payloads when branch MR lists omit head_pipeline', async () => {
      getProjectRefMock.mockResolvedValueOnce({ host: 'gitlab.com', path: 'g/p' })
      mockBranchLookup({
        iid: 8,
        title: 'Legacy pipeline branch',
        state: 'opened',
        sha: 'def',
        pipeline: { status: 'failed' }
      })

      const mr = await getMergeRequestForBranch('/repo', 'feature/legacy-pipeline')
      expect(mr?.number).toBe(8)
      expect(mr?.pipelineStatus).toBe('failure')
    })

    it.each([{}, { head_pipeline: null }, { head_pipeline: { status: 'success' } }])(
      'reads the failed head pipeline from detail instead of the branch list: %j',
      async (pipelineFields) => {
        const detail = {
          iid: 5049,
          title: 'Pipeline regression',
          state: 'opened',
          sha: 'abc',
          head_pipeline: { status: 'failed' }
        }
        getProjectRefMock.mockResolvedValue({ host: 'gitlab.com', path: 'g/p' })
        glabExecFileAsyncMock
          .mockResolvedValueOnce({
            stdout: JSON.stringify([{ ...detail, head_pipeline: undefined, ...pipelineFields }])
          })
          .mockResolvedValueOnce({ stdout: JSON.stringify(detail) })
          .mockResolvedValueOnce({ stdout: JSON.stringify(detail) })

        const discovered = await getMergeRequestForBranch('/repo', 'feature/pipeline')
        const linked = await getMergeRequestForBranch('/repo', 'feature/pipeline', 5049)
        expect(discovered).toEqual(linked)
        expect(discovered).toMatchObject({ number: 5049, pipelineStatus: 'failure' })
        expect(glabExecFileAsyncMock).toHaveBeenCalledTimes(3)
        expect(glabExecFileAsyncMock.mock.calls[1]).toEqual(glabExecFileAsyncMock.mock.calls[2])
      }
    )

    it('preserves detail failures for strict callers instead of returning a neutral list row', async () => {
      getProjectRefMock.mockResolvedValue({ host: 'gitlab.com', path: 'g/p' })
      for (const lookup of [getMergeRequestForBranch, getMergeRequestForBranchOrThrow]) {
        glabExecFileAsyncMock
          .mockResolvedValueOnce({
            stdout: JSON.stringify([{ iid: 6, title: 'Flaky', state: 'opened' }])
          })
          .mockRejectedValueOnce(new Error('glab: 502'))
        const result = lookup('/repo', 'flaky')
        await (lookup === getMergeRequestForBranchOrThrow
          ? expect(result).rejects.toThrow('glab: 502')
          : expect(result).resolves.toBeNull())
      }
      glabExecFileAsyncMock.mockRejectedValueOnce(new Error('glab: 502'))
      await expect(getMergeRequestForBranchOrThrow('/repo', 'flaky', 6)).rejects.toThrow(
        'glab: 502'
      )
      expect(glabExecFileAsyncMock.mock.calls[4]).toEqual(glabExecFileAsyncMock.mock.calls[3])
      expect(glabExecFileAsyncMock).toHaveBeenCalledTimes(5)
      expect(releaseMock).toHaveBeenCalledTimes(3)
    })

    it.each([10, 100])(
      'caches list and detail together while polling %i branch rows',
      async (rows) => {
        vi.useFakeTimers()
        getProjectRefMock.mockResolvedValue({ host: 'gitlab.com', path: 'g/p' })
        const detail = {
          iid: 7,
          title: 'CI failure',
          state: 'opened',
          head_pipeline: { status: 'failed' }
        }
        glabExecFileAsyncMock.mockImplementation(async (args: string[]) => ({
          stdout: JSON.stringify(args[1].includes('source_branch=') ? [{ iid: 7 }] : detail)
        }))
        const poll = () =>
          Promise.all(
            Array.from({ length: rows }, (_, row) => {
              const branch = `feature/${row}`
              return withHostedReviewBranchCache(
                { repoPath: '/repo', executionHostId: 'local', branch },
                { headOid: null },
                async () => {
                  const mr = await getMergeRequestForBranchOrThrow('/repo', branch)
                  return mr ? mapGitLabReview(mr) : null
                }
              )
            })
          )
        const results = await Promise.all([poll(), poll()])
        expect(results[0]).toHaveLength(rows)
        expect(results[0].every((review) => review?.status === 'failure')).toBe(true)
        await vi.advanceTimersByTimeAsync(59_999)
        await poll()
        expect(glabExecFileAsyncMock).toHaveBeenCalledTimes(2 * rows)
        await vi.advanceTimersByTimeAsync(1)
        await poll()
        expect(glabExecFileAsyncMock).toHaveBeenCalledTimes(4 * rows)
      }
    )

    it('strips refs/heads/ prefix from the branch arg', async () => {
      getProjectRefMock.mockResolvedValueOnce({ host: 'gitlab.com', path: 'g/p' })
      glabExecFileAsyncMock.mockResolvedValueOnce({ stdout: '[]' })

      await getMergeRequestForBranch('/repo', 'refs/heads/feature/bar')
      const callArgs = glabExecFileAsyncMock.mock.calls[0][0] as string[]
      expect(callArgs[1]).toContain('source_branch=feature%2Fbar')
    })

    it('returns null when no MR matches the branch', async () => {
      getProjectRefMock.mockResolvedValueOnce({ host: 'gitlab.com', path: 'g/p' })
      glabExecFileAsyncMock.mockResolvedValueOnce({ stdout: '[]' })
      await expect(getMergeRequestForBranch('/repo', 'feature')).resolves.toBeNull()
    })

    it('resolves a linked MR by iid without querying the branch', async () => {
      getProjectRefMock.mockResolvedValueOnce({ host: 'gitlab.com', path: 'g/p' })
      glabExecFileAsyncMock.mockResolvedValueOnce({
        stdout: JSON.stringify({
          iid: 9,
          title: 'Linked MR',
          state: 'opened',
          pipeline: { status: 'success' }
        })
      })

      const mr = await getMergeRequestForBranch('/repo', 'local-review-branch', 9)
      expect(mr?.number).toBe(9)
      expect(mr?.pipelineStatus).toBe('success')
      expect(glabExecFileAsyncMock).toHaveBeenCalledOnce()
      expect(glabExecFileAsyncMock).toHaveBeenCalledWith(
        ['api', 'projects/g%2Fp/merge_requests/9?with_merge_status_recheck=true'],
        { cwd: '/repo' }
      )
    })

    it('uses the explicitly linked MR when the branch still matches a different MR', async () => {
      getProjectRefMock.mockResolvedValueOnce({ host: 'gitlab.com', path: 'g/p' })
      glabExecFileAsyncMock.mockResolvedValueOnce({
        stdout: JSON.stringify({
          iid: 2,
          title: 'Replacement linked MR',
          state: 'opened',
          sha: 'head-2',
          head_pipeline: { status: 'pending' }
        })
      })

      const mr = await getMergeRequestForBranch('/repo', 'qa/real-mr', 2)

      expect(mr).toMatchObject({
        number: 2,
        title: 'Replacement linked MR',
        pipelineStatus: 'pending'
      })
      expect(glabExecFileAsyncMock).toHaveBeenCalledOnce()
      expect(glabExecFileAsyncMock).toHaveBeenCalledWith(
        ['api', 'projects/g%2Fp/merge_requests/2?with_merge_status_recheck=true'],
        { cwd: '/repo' }
      )
    })

    it('uses one exact lookup when the linked MR also matches the branch', async () => {
      getProjectRefMock.mockResolvedValueOnce({ host: 'gitlab.com', path: 'g/p' })
      glabExecFileAsyncMock.mockResolvedValueOnce({
        stdout: JSON.stringify({
          iid: 2,
          title: 'Already selected MR',
          state: 'opened',
          sha: 'head-2',
          head_pipeline: { status: 'success' }
        })
      })

      await expect(
        getMergeRequestForBranch('/repo', 'qa/replacement-mr', 2)
      ).resolves.toMatchObject({ number: 2 })
      expect(glabExecFileAsyncMock).toHaveBeenCalledOnce()
      expect(glabExecFileAsyncMock).toHaveBeenCalledWith(
        ['api', 'projects/g%2Fp/merge_requests/2?with_merge_status_recheck=true'],
        { cwd: '/repo' }
      )
    })

    it('preserves merged state when resolving a linked MR iid', async () => {
      getProjectRefMock.mockResolvedValueOnce({ host: 'gitlab.com', path: 'g/p' })
      glabExecFileAsyncMock.mockResolvedValueOnce({
        stdout: JSON.stringify({
          iid: 10,
          title: 'Merged linked MR',
          state: 'merged',
          pipeline: { status: 'success' }
        })
      })

      const mr = await getMergeRequestForBranch('/repo', 'local-review-branch', 10)

      expect(mr).toMatchObject({
        number: 10,
        state: 'merged',
        pipelineStatus: 'success'
      })
    })

    it('hides a stale closed MR whose source branch is the repo default branch (#9171)', async () => {
      getProjectRefMock.mockResolvedValueOnce({ host: 'gitlab.com', path: 'g/p' })
      mockBranchLookup({
        iid: 7,
        title: 'Accidental MR from main',
        state: 'closed',
        sha: 'stale-main-oid',
        head_pipeline: { status: 'success' }
      })

      await expect(getMergeRequestForBranch('/repo', 'main')).resolves.toBeNull()
    })

    it.each(['closed', 'merged'])('hides an implicit %s MR from a reused branch', async (state) => {
      const currentHeadOid = 'a'.repeat(40)
      const previousHeadOid = 'b'.repeat(40)
      getProjectRefMock.mockResolvedValue({ host: 'gitlab.com', path: 'g/p' })
      mockBranchLookup({ iid: 7, title: 'Old branch work', state, sha: previousHeadOid })
      glabExecFileAsyncMock.mockResolvedValueOnce({
        stdout: JSON.stringify([{ id: previousHeadOid }])
      })

      const result = await getMergeRequestForBranch('/repo', 'release/next', null, null, {
        currentHeadOid
      })

      expect(result).toBeNull()
    })

    it('keeps a merged MR if the current head is one of its commits', async () => {
      const currentHeadOid = 'a'.repeat(40)
      getProjectRefMock.mockResolvedValue({ host: 'gitlab.com', path: 'g/p' })
      mockBranchLookup({ iid: 7, title: 'Same review', state: 'merged', sha: 'b'.repeat(40) })
      glabExecFileAsyncMock.mockResolvedValueOnce({
        stdout: JSON.stringify([{ id: currentHeadOid }])
      })

      const result = await getMergeRequestForBranch('/repo', 'release/next', null, 'ssh-review', {
        currentHeadOid
      })

      expect(result).toMatchObject({ number: 7, state: 'merged' })
    })

    it('hides a stuck-locked MR whose source branch is the repo default branch (#9171)', async () => {
      getProjectRefMock.mockResolvedValueOnce({ host: 'gitlab.com', path: 'g/p' })
      mockBranchLookup({
        iid: 9,
        title: 'Wedged mid-merge MR from main',
        state: 'locked',
        sha: 'locked-main-oid',
        head_pipeline: { status: 'success' }
      })

      await expect(getMergeRequestForBranch('/repo', 'main')).resolves.toBeNull()
    })

    it('keeps an open MR whose source branch is the repo default branch', async () => {
      getProjectRefMock.mockResolvedValueOnce({ host: 'gitlab.com', path: 'g/p' })
      mockBranchLookup({
        iid: 8,
        title: 'main → release',
        state: 'opened',
        sha: 'abc',
        head_pipeline: { status: 'success' }
      })

      const mr = await getMergeRequestForBranch('/repo', 'main')
      expect(mr?.number).toBe(8)
      // Open results never consult git for the default branch (lazy resolution).
      expect(gitExecFileAsyncMock).not.toHaveBeenCalled()
    })

    it('keeps a closed MR on a feature branch (behavior preserved)', async () => {
      getProjectRefMock.mockResolvedValueOnce({ host: 'gitlab.com', path: 'g/p' })
      mockBranchLookup({
        iid: 9,
        title: 'Rejected work',
        state: 'closed',
        sha: 'def',
        head_pipeline: { status: 'failed' }
      })

      const mr = await getMergeRequestForBranch('/repo', 'feature/rejected')
      expect(mr?.number).toBe(9)
      expect(mr?.state).toBe('closed')
    })

    it('resolves a linked default-branch MR without consulting a branch shadow (#9171)', async () => {
      getProjectRefMock.mockResolvedValueOnce({ host: 'gitlab.com', path: 'g/p' })
      glabExecFileAsyncMock.mockResolvedValueOnce({
        stdout: JSON.stringify({
          iid: 42,
          title: 'Linked MR',
          state: 'merged',
          pipeline: { status: 'success' }
        })
      })

      const mr = await getMergeRequestForBranch('/repo', 'main', 42)

      expect(mr).toMatchObject({ number: 42, state: 'merged' })
      expect(glabExecFileAsyncMock).toHaveBeenCalledOnce()
      expect(glabExecFileAsyncMock).toHaveBeenCalledWith(
        ['api', 'projects/g%2Fp/merge_requests/42?with_merge_status_recheck=true'],
        { cwd: '/repo' }
      )
      expect(gitExecFileAsyncMock).not.toHaveBeenCalled()
    })

    it('keeps a linked non-open MR on the default branch', async () => {
      getProjectRefMock.mockResolvedValueOnce({ host: 'gitlab.com', path: 'g/p' })
      glabExecFileAsyncMock.mockResolvedValueOnce({
        stdout: JSON.stringify({
          iid: 7,
          title: 'Linked trunk MR',
          state: 'merged',
          sha: 'abc',
          head_pipeline: { status: 'success' }
        })
      })

      const mr = await getMergeRequestForBranch('/repo', 'main', 7)

      expect(mr).toMatchObject({ number: 7, state: 'merged' })
      expect(glabExecFileAsyncMock).toHaveBeenCalledOnce()
    })

    describe('when a fork uses the same branch name', () => {
      const PROJECT_ID = 1
      const STRANGER_FORK_ID = 2
      const OWN_FORK_ID = 3

      function mergeRequest(iid: number, sourceProjectId: number | null, state = 'opened') {
        return {
          iid,
          title: `MR ${iid}`,
          state,
          source_project_id: sourceProjectId,
          target_project_id: PROJECT_ID
        }
      }

      function mockGitLab(
        rows: ReturnType<typeof mergeRequest>[],
        readForkProject = async () => ({ stdout: JSON.stringify({ id: OWN_FORK_ID }) })
      ): void {
        getProjectRefMock.mockResolvedValue({ host: 'gitlab.com', path: 'g/p' })
        mockBranchMergeRequests(rows, readForkProject)
      }

      function mockGitUpstream(branch: string, upstream: string): void {
        const remotes: Record<string, string> = {
          origin: 'git@gitlab.com:g/p.git',
          fork: 'git@gitlab.com:me/p.git'
        }
        gitExecFileAsyncMock.mockImplementation(async (args: string[]) => {
          if (args.includes('--format=%(refname)%00%(upstream)')) {
            return { stdout: `refs/heads/${branch}\0${upstream}\n`, stderr: '' }
          }
          if (args[0] === 'remote' && args[1] === 'get-url' && remotes[args[2]]) {
            return { stdout: `${remotes[args[2]]}\n`, stderr: '' }
          }
          throw new Error(`unexpected git call: ${args.join(' ')}`)
        })
      }

      beforeEach(() => {
        _resetProjectRefCache()
        __resetTrackedUpstreamBranchCacheForTests()
      })

      it.each([
        ['main', 'refs/remotes/origin/main'],
        ['patch-1', 'refs/remotes/origin/patch-1'],
        ['patch-1', ''],
        ['patch-1', 'refs/remotes/fork/patch-1'],
        ['patch-1', 'refs/remotes/fork/other']
      ])("ignores a stranger's open MR on %s with upstream '%s'", async (branch, upstream) => {
        mockGitLab([mergeRequest(7, STRANGER_FORK_ID), mergeRequest(6, null)])
        mockGitUpstream(branch, upstream)

        await expect(getMergeRequestForBranchOrThrow('/repo', branch)).resolves.toBeNull()
      })

      it("finds the project's own MR behind newer fork MRs", async () => {
        mockGitLab([
          ...Array.from({ length: 12 }, (_, index) => mergeRequest(20 + index, STRANGER_FORK_ID)),
          mergeRequest(5, PROJECT_ID)
        ])
        mockGitUpstream('patch-1', 'refs/remotes/origin/patch-1')

        await expect(getMergeRequestForBranch('/repo', 'patch-1')).resolves.toMatchObject({
          number: 5
        })
      })

      it('finds the MR of the fork the branch tracks', async () => {
        mockGitLab([
          mergeRequest(9, STRANGER_FORK_ID),
          mergeRequest(8, PROJECT_ID),
          mergeRequest(7, OWN_FORK_ID)
        ])
        mockGitUpstream('patch-1', 'refs/remotes/fork/patch-1')

        await expect(getMergeRequestForBranch('/repo', 'patch-1')).resolves.toMatchObject({
          number: 7
        })
      })

      it.each([
        { owner: 'project', upstream: 'refs/remotes/origin/patch-1', sourceId: PROJECT_ID },
        { owner: 'tracked fork', upstream: 'refs/remotes/fork/patch-1', sourceId: OWN_FORK_ID }
      ])(
        "prefers the $owner's open MR over its newer closed one and a stranger's open MR",
        async ({ upstream, sourceId }) => {
          mockGitLab([
            mergeRequest(9, STRANGER_FORK_ID),
            mergeRequest(8, sourceId, 'closed'),
            mergeRequest(7, sourceId)
          ])
          mockGitUpstream('patch-1', upstream)

          await expect(getMergeRequestForBranch('/repo', 'patch-1')).resolves.toMatchObject({
            number: 7,
            state: 'opened'
          })
        }
      )

      it("falls back to the project's closed MR, not a stranger's open one", async () => {
        mockGitLab([mergeRequest(9, STRANGER_FORK_ID), mergeRequest(8, PROJECT_ID, 'closed')])
        mockGitUpstream('patch-1', 'refs/remotes/origin/patch-1')

        await expect(getMergeRequestForBranch('/repo', 'patch-1')).resolves.toMatchObject({
          number: 8,
          state: 'closed'
        })
      })

      it('separates a deleted fork from a failed fork lookup', async () => {
        mockGitUpstream('patch-1', 'refs/remotes/fork/patch-1')

        mockGitLab([mergeRequest(9, STRANGER_FORK_ID)], async () => {
          throw new Error('glab: 404 Project Not Found (HTTP 404)')
        })
        await expect(getMergeRequestForBranchOrThrow('/repo', 'patch-1')).resolves.toBeNull()

        mockGitLab([mergeRequest(9, STRANGER_FORK_ID)], async () => {
          throw new Error('glab: 502 Bad Gateway (HTTP 502)')
        })
        await expect(getMergeRequestForBranchOrThrow('/repo', 'patch-1')).rejects.toThrow('502')
      })

      it('resolves an explicitly linked fork MR', async () => {
        mockGitLab([mergeRequest(7, STRANGER_FORK_ID)])

        await expect(getMergeRequestForBranch('/repo', 'patch-1', 7)).resolves.toMatchObject({
          number: 7
        })
      })
    })

    it('returns null for an empty / detached-HEAD branch arg', async () => {
      // Why: during a rebase the branch is empty — mirror github/getPRForBranch's
      // early return without calling glab.
      await expect(getMergeRequestForBranch('/repo', '')).resolves.toBeNull()
      expect(glabExecFileAsyncMock).not.toHaveBeenCalled()
    })

    it('returns null when project ref cannot be resolved', async () => {
      getProjectRefMock.mockResolvedValueOnce(null)
      await expect(getMergeRequestForBranch('/repo', 'feature')).resolves.toBeNull()
      expect(glabExecFileAsyncMock).not.toHaveBeenCalled()
    })
  })
})
