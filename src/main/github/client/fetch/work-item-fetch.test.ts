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
vi.mock('../check/complete-pr-check-observation', () => ({
  readCompletePRCheckObservation: vi.fn(async () => undefined)
}))

import { fetchPullRequestWorkItem } from './work-item-fetch'
import { _resetMergeQueueCacheForTests } from '../detect/repository-merge-metadata-cache'
import { _resetPRStackSummaryCacheForTests } from '../lookup/pr-stack-summary-cache'

const repository = { owner: 'acme', repo: 'widgets', host: 'github.com' }
const allowedMergeMethods: Record<string, string[]> = { main: ['SQUASH'], 'feature/a': ['MERGE'] }

describe('fetchPullRequestWorkItem', () => {
  beforeEach(() => {
    exec.mockReset()
    _resetMergeQueueCacheForTests()
    _resetPRStackSummaryCacheForTests()
  })

  it('finds Pando #38’s parent in the existing base-branch metadata request', async () => {
    const pando = { owner: 'zpyoung', repo: 'workday-pando', host: 'github.com' }
    exec.mockImplementation(async (args: string[]) => {
      if (args[0] === 'pr') {
        return {
          stdout: JSON.stringify({
            number: 38,
            title: 'docs(list): give listing by size its own README section',
            state: 'OPEN',
            url: 'https://github.com/zpyoung/workday-pando/pull/38',
            baseRefName: 'wrk4-19-show-how-much-disk-space',
            headRefName: 'docs/list-by-size'
          })
        }
      }
      if (args.includes('graphql')) {
        return {
          stdout: JSON.stringify({
            data: {
              repository: {
                defaultBranchRef: { name: 'main' },
                pullRequests: {
                  nodes: [
                    {
                      number: 37,
                      headRefName: 'wrk4-19-show-how-much-disk-space',
                      isCrossRepository: false
                    }
                  ]
                }
              }
            }
          })
        }
      }
      return { stdout: `HTTP/2.0 200 OK\n\n${JSON.stringify({ number: 38, stack: null })}` }
    })

    const item = await fetchPullRequestWorkItem('/pando', pando, 38)

    expect(item?.mergeDependency).toEqual({
      number: 37,
      headRefName: 'wrk4-19-show-how-much-disk-space'
    })
    const graphqlCalls = exec.mock.calls.filter(([args]) => args.includes('graphql'))
    expect(graphqlCalls).toHaveLength(1)
    expect(graphqlCalls[0][0]).toContain('branch=wrk4-19-show-how-much-disk-space')
    expect(graphqlCalls[0][0].join(' ')).toContain('defaultBranchRef { name }')
    expect(graphqlCalls[0][0].join(' ')).toContain('pullRequests(first: 100, states: OPEN')
  })

  // Stack queue routing lives only in the sidebar, so the queue flag must not come from the stack base.
  it('offers the stack base merge methods but keeps the immediate base queue flag', async () => {
    exec.mockImplementation(async (args: string[]) => {
      if (args[0] === 'pr') {
        return {
          stdout: JSON.stringify({
            number: 42,
            title: 'Upper stack entry',
            state: 'OPEN',
            url: 'https://github.com/acme/widgets/pull/42',
            isDraft: false,
            baseRefName: 'feature/a',
            headRefName: 'feature/b',
            headRefOid: 'b'.repeat(40)
          })
        }
      }
      if (args.includes('repos/acme/widgets/pulls/42')) {
        const body = {
          number: 42,
          state: 'open',
          base: { ref: 'feature/a', sha: 'a'.repeat(40) },
          head: { ref: 'feature/b', sha: 'b'.repeat(40) },
          stack: { number: 7, position: 2, size: 2, base: { ref: 'main', sha: 'c'.repeat(40) } }
        }
        // REST PR reads revalidate with `gh api --include`, so the reply carries HTTP headers.
        return { stdout: `HTTP/2.0 200 OK\n\n${JSON.stringify(body)}` }
      }
      const branch = args.find((arg) => arg.startsWith('branch='))?.slice('branch='.length) ?? ''
      return {
        stdout: JSON.stringify({
          data: {
            repository: {
              viewerDefaultMergeMethod: 'MERGE',
              mergeCommitAllowed: true,
              rebaseMergeAllowed: false,
              squashMergeAllowed: true,
              autoMergeAllowed: true,
              defaultBranchRef: { name: 'main' },
              pullRequests: {
                nodes: [{ number: 41, headRefName: 'feature/a', isCrossRepository: false }]
              },
              mergeQueue: branch === 'main' ? { id: 'queue' } : null,
              ref: {
                rules: {
                  nodes: [
                    {
                      type: 'PULL_REQUEST',
                      parameters: { allowedMergeMethods: allowedMergeMethods[branch] }
                    }
                  ]
                }
              }
            }
          }
        })
      }
    })

    const item = await fetchPullRequestWorkItem('/repo', repository, 42)

    expect(item?.mergeDependency).toBeUndefined()
    expect(item?.mergeQueueRequired).toBe(false)
    expect(item?.mergeMethodSettings).toEqual({
      defaultMethod: 'squash',
      allowedMethods: { squash: true, merge: false, rebase: false }
    })
  })
})
