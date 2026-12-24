import { describe, expect, it } from 'vitest'
import { WorkItemsList } from '../rpc-contract/github-repo-work-item-params'
import { MergeRequestsList } from '../rpc-contract/gitlab-params'
import { findAvatarVerb } from './avatar-verbs'

function prepare(args: unknown) {
  const verb = findAvatarVerb('hostedReview.list')
  if (verb?.binding !== 'rpc') {
    throw new Error('hostedReview.list must be an RPC verb')
  }
  const result = verb.prepare(args, 'runtime:work')
  if (!result.ok) {
    throw result.error
  }
  return result.call
}

describe('the avatar open-review listing', () => {
  it('reads open GitHub PRs without requiring a linked worktree, using a bounded fresh provider query', () => {
    const call = prepare({
      provider: 'github',
      repo: 'pando',
      page: 2,
      limit: 5,
      repoHostId: 'local'
    })
    expect(call.method).toBe('github.listWorkItems')
    expect(WorkItemsList.parse(call.params)).toEqual({
      repo: 'pando',
      repoHostId: 'local',
      query: 'is:pr is:open',
      limit: 5,
      page: 2,
      noCache: true
    })
    expect(call.target).toMatchObject({ kind: 'repo', id: 'pando', hostId: 'runtime:work' })
  })

  it('uses the GitLab MR-only endpoint and its own pagination contract', () => {
    const call = prepare({ provider: 'gitlab', repo: 'pando', page: 3, limit: 10 })
    expect(call.method).toBe('gitlab.listMRs')
    expect(MergeRequestsList.parse(call.params)).toEqual({
      repo: 'pando',
      state: 'opened',
      page: 3,
      perPage: 10
    })
  })

  it('refuses pages beyond GitHub search coverage rather than reporting false exhaustion', () => {
    expect(() => prepare({ provider: 'github', repo: 'pando', page: 51 })).toThrow(/first 1000/)
    expect(() => prepare({ provider: 'github', repo: 'pando', page: 21, limit: 50 })).toThrow(
      /first 1000/
    )
    expect(() => prepare({ provider: 'github', repo: 'pando', page: 100, limit: 10 })).not.toThrow()
    expect(() => prepare({ provider: 'gitlab', repo: 'pando', page: 51 })).not.toThrow()
  })

  it('defaults to a small page on either provider and rejects unbounded or non-open queries', () => {
    expect(
      WorkItemsList.parse(prepare({ provider: 'github', repo: 'pando' }).params)
    ).toMatchObject({ limit: 20, page: 1 })
    expect(
      MergeRequestsList.parse(prepare({ provider: 'gitlab', repo: 'pando' }).params)
    ).toMatchObject({ perPage: 20, page: 1 })
    for (const args of [
      { limit: 1000 },
      { page: 0 },
      { query: 'is:closed' },
      { worktree: 'main' }
    ]) {
      expect(() => prepare({ provider: 'github', repo: 'pando', ...args })).toThrow()
    }
  })
})
