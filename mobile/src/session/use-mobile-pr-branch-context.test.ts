import { describe, expect, it, vi } from 'vitest'
import type { MobileGitBranchCompareResult } from '../source-control/mobile-branch-compare'
import type { MobileGitStatusResult } from '../source-control/mobile-git-status'
import {
  deriveMobilePrBranchContext,
  loadMobilePrBranchContext,
  loadMobilePrRepoContext
} from './use-mobile-pr-branch-context'

function status(overrides: Partial<MobileGitStatusResult>): MobileGitStatusResult {
  return {
    entries: [],
    conflictOperation: 'unknown',
    branch: undefined,
    head: undefined,
    ...overrides
  }
}

function branchCompare(headOid: string | null): MobileGitBranchCompareResult {
  return {
    summary: {
      baseRef: 'main',
      baseOid: null,
      compareRef: 'feature',
      headOid,
      mergeBase: null,
      changedFiles: 0,
      commitsAhead: undefined,
      status: 'ready',
      errorMessage: undefined
    },
    entries: []
  }
}

describe('deriveMobilePrBranchContext', () => {
  it.each([
    [
      'uses status.head when present',
      status({ branch: 'feature', head: 'sha-status' }),
      branchCompare('sha-compare'),
      { branch: 'feature', headSha: 'sha-status' }
    ],
    [
      'falls back to branchCompare headOid when status.head is absent',
      status({ branch: 'feature' }),
      branchCompare('sha-compare'),
      { headSha: 'sha-compare' }
    ],
    [
      'returns null headSha when both status.head and headOid are absent',
      status({ branch: 'feature' }),
      branchCompare(null),
      { headSha: null }
    ],
    [
      'returns null headSha when branchCompare is missing entirely',
      status({ branch: 'feature' }),
      null,
      { headSha: null }
    ],
    ['derives branch from status.branch', status({ branch: 'topic' }), null, { branch: 'topic' }],
    ['returns null branch when status.branch is absent', status({}), null, { branch: null }]
  ])('%s', (_name, gitStatus, compare, expected) => {
    expect(deriveMobilePrBranchContext(gitStatus, compare)).toMatchObject(expected)
  })

  it('does not throw on null status and null branchCompare', () => {
    expect(() => deriveMobilePrBranchContext(null, null)).not.toThrow()
    const result = deriveMobilePrBranchContext(null, null)
    expect(result).toEqual({ branch: null, headSha: null, status: null })
  })
})

describe('loadMobilePrBranchContext', () => {
  it('keeps status and repo eligibility when branchCompare fails', async () => {
    const sendRequest = vi.fn(async (method: string) => {
      if (method === 'git.status') {
        return {
          ok: true,
          result: { entries: [], conflictOperation: 'unknown', branch: 'feat', head: 'sha-status' }
        }
      }
      if (method === 'repo.list') {
        return {
          ok: true,
          result: { repos: [{ id: 'repo', worktreeBaseRef: 'main' }] }
        }
      }
      if (method === 'git.branchCompare') {
        return { ok: false, error: { message: 'compare failed' } }
      }
      if (method === 'github.repoSlug') {
        return { ok: true, result: { owner: 'stablyai', repo: 'quirky' } }
      }
      return { ok: false, error: { message: `unexpected ${method}` } }
    })
    const out = await loadMobilePrBranchContext({ sendRequest } as never, 'repo::/wt')
    expect(sendRequest).toHaveBeenCalledWith('git.branchCompare', {
      worktree: 'id:repo::/wt',
      baseRef: 'main'
    })
    expect(out).toEqual({
      branch: 'feat',
      headSha: 'sha-status',
      status: expect.objectContaining({ branch: 'feat', head: 'sha-status' }),
      isGithubRepo: true,
      repoLoaded: true,
      loaded: true
    })
  })

  it('loads repo eligibility without waiting for git status or branch compare', async () => {
    const sendRequest = vi.fn(async (method: string) => {
      if (method === 'github.repoSlug') {
        return { ok: true, result: { owner: 'stablyai', repo: 'quirky' } }
      }
      return { ok: false, error: { message: `unexpected ${method}` } }
    })
    const out = await loadMobilePrRepoContext({ sendRequest } as never, 'repo::/wt')
    expect(out).toEqual({ isGithubRepo: true })
    expect(sendRequest).toHaveBeenCalledTimes(1)
    expect(sendRequest).toHaveBeenCalledWith(
      'github.repoSlug',
      expect.objectContaining({ repo: expect.any(String) })
    )
  })
})
