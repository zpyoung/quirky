import { beforeEach, describe, expect, it, vi } from 'vitest'

const { exec } = vi.hoisted(() => ({ exec: vi.fn() }))
vi.mock('../../gh-utils', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ghExecFileAsync: exec
}))
vi.mock('../../rate-limit', () => ({
  noteRepositoryRateLimitSpend: vi.fn(),
  repositoryRateLimitGuard: () => ({ blocked: false })
}))

import { detectRepositoryMergeMetadata } from './repository-merge-metadata'
import { _resetMergeQueueCacheForTests } from './repository-merge-metadata-cache'
import { hydrateWorkItemRepositoryMergeMetadata } from './hydrate-work-item-merge-metadata'
import { mapPullRequestWorkItem } from '../map/work-item'

const repository = { owner: 'acme', repo: 'widgets', host: 'github.com' }
const repositorySettings = {
  viewerDefaultMergeMethod: 'MERGE',
  mergeCommitAllowed: true,
  rebaseMergeAllowed: false,
  squashMergeAllowed: true,
  autoMergeAllowed: false,
  mergeQueue: null
}

describe('detectRepositoryMergeMetadata', () => {
  beforeEach(() => {
    exec.mockReset()
    _resetMergeQueueCacheForTests()
  })

  it('holds Pando #38 for #37 even when the parent is not in the Tasks results', async () => {
    const pando = { owner: 'zpyoung', repo: 'workday-pando' }
    exec.mockResolvedValueOnce({
      stdout: JSON.stringify({
        data: {
          repository: {
            ...repositorySettings,
            defaultBranchRef: { name: 'main' },
            pullRequests: {
              nodes: [
                {
                  number: 37,
                  headRefName: 'wrk4-19-show-how-much-disk-space',
                  isCrossRepository: false
                },
                { number: 38, headRefName: 'docs/list-by-size', isCrossRepository: false },
                { number: 39, headRefName: 'main', isCrossRepository: true }
              ]
            }
          }
        }
      })
    })
    const child = mapPullRequestWorkItem(
      {
        number: 38,
        title: 'docs(list): give listing by size its own README section',
        state: 'OPEN',
        headRefName: 'docs/list-by-size',
        baseRefName: 'wrk4-19-show-how-much-disk-space',
        statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'SUCCESS' }]
      },
      pando
    )
    const [hydrated] = await hydrateWorkItemRepositoryMergeMetadata([child], pando, {})
    expect(hydrated.mergeDependency).toEqual({
      number: 37,
      headRefName: 'wrk4-19-show-how-much-disk-space'
    })
    expect(exec).toHaveBeenCalledTimes(1)
    expect(exec.mock.calls[0][0].join(' ')).toContain('pullRequests(first: 100, states: OPEN')

    const [retargeted] = await hydrateWorkItemRepositoryMergeMetadata(
      [{ ...child, baseRefName: 'main' }],
      pando,
      {}
    )
    expect(retargeted.mergeDependency).toBeUndefined()
  })

  it.each(['main', undefined])(
    'keeps PRs into main mergeable despite a promotion PR (default: %s)',
    async (defaultBranchName) => {
      exec.mockResolvedValueOnce({
        stdout: JSON.stringify({
          data: {
            repository: {
              ...repositorySettings,
              defaultBranchRef: defaultBranchName ? { name: defaultBranchName } : null,
              pullRequests: {
                nodes: [{ number: 40, headRefName: 'main', isCrossRepository: false }]
              }
            }
          }
        })
      })
      const item = mapPullRequestWorkItem(
        {
          number: 38,
          state: 'OPEN',
          baseRefName: 'main',
          headRefName: 'docs/list-by-size',
          statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'SUCCESS' }]
        },
        repository
      )
      const [hydrated] = await hydrateWorkItemRepositoryMergeMetadata([item], repository, {})
      expect(hydrated.mergeDependency).toBeUndefined()
      expect(hydrated.checksSummary?.state).toBe('success')
    }
  )

  it('limits merge methods to what the base branch pull request rule allows', async () => {
    exec.mockResolvedValueOnce({
      stdout: JSON.stringify({
        data: {
          repository: {
            ...repositorySettings,
            ref: {
              rules: {
                nodes: [
                  { type: 'DELETION', parameters: null },
                  { type: 'PULL_REQUEST', parameters: { allowedMergeMethods: ['SQUASH'] } }
                ]
              }
            }
          }
        }
      })
    })

    const metadata = await detectRepositoryMergeMetadata(repository, 'dev', {})

    expect(metadata.mergeMethodSettings).toEqual({
      defaultMethod: 'squash',
      allowedMethods: { squash: true, merge: false, rebase: false }
    })
  })

  it('keeps merge queue detection on hosts without ruleset merge methods', async () => {
    // Fakes an older GHES schema, in the error shape gh prints for an unknown field.
    exec.mockImplementation(async (args: string[]) => {
      if (args.some((arg) => arg.includes('allowedMergeMethods'))) {
        throw Object.assign(new Error('gh exited 1'), {
          stdout: JSON.stringify({
            errors: [
              {
                message: "Field 'allowedMergeMethods' doesn't exist on type 'PullRequestParameters'"
              }
            ]
          })
        })
      }
      return {
        stdout: JSON.stringify({
          data: {
            repository: {
              ...repositorySettings,
              ref: { rules: { nodes: [{ type: 'MERGE_QUEUE' }, { type: 'PULL_REQUEST' }] } }
            }
          }
        })
      }
    })

    const metadata = await detectRepositoryMergeMetadata(repository, 'dev', {})

    expect(metadata).toEqual({
      mergeQueueRequired: true,
      autoMergeAllowed: false,
      mergeMethodSettings: {
        defaultMethod: 'merge',
        allowedMethods: { squash: true, merge: true, rebase: false }
      }
    })
  })
})
