import { describe, expect, it } from 'vitest'
import { WorkItemsList } from '../rpc-contract/github-repo-work-item-params'
import { MergeRequestsList } from '../rpc-contract/gitlab-params'
import { parseTaskQuery } from '../task-query'
import { buildAvatarSeed } from './avatar-seed'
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
      { state: 'closed' },
      { worktree: 'main' }
    ]) {
      expect(() => prepare({ provider: 'github', repo: 'pando', ...args })).toThrow()
    }
  })

  // "what had changed across my projects since 9": the avatar guessed merges from PRs gone from the open list
  it('lists merged GitHub PRs since a time as a merged-only search that reaches GitHub intact', () => {
    const call = prepare({
      provider: 'github',
      repo: 'workday-pando',
      state: 'merged',
      mergedSince: '2026-12-23T09:00:00-06:00'
    })
    const params = WorkItemsList.parse(call.params)
    expect(params.query).toBe('is:pr is:merged merged:>=2026-12-23T09:00:00-06:00')
    expect(parseTaskQuery(params.query ?? '')).toMatchObject({
      scope: 'pr',
      state: 'merged',
      freeText: 'merged:>=2026-12-23T09:00:00-06:00'
    })
    expect(
      WorkItemsList.parse(prepare({ provider: 'github', repo: 'pando', state: 'merged' }).params)
        .query
    ).toBe('is:pr is:merged')
  })

  it('lists merged GitLab MRs, and refuses a merge-time filter GitLab cannot apply', () => {
    expect(
      MergeRequestsList.parse(
        prepare({ provider: 'gitlab', repo: 'pando', state: 'merged' }).params
      )
    ).toMatchObject({ state: 'merged', page: 1, perPage: 20 })
    expect(() =>
      prepare({ provider: 'gitlab', repo: 'pando', state: 'merged', mergedSince: '2026-12-23' })
    ).toThrow(/GitLab cannot filter by merge time/)
  })

  it('keeps open as the default and refuses a merge time that is not one or would widen the search', () => {
    expect(WorkItemsList.parse(prepare({ provider: 'github', repo: 'pando' }).params).query).toBe(
      'is:pr is:open'
    )
    expect(() => prepare({ provider: 'github', repo: 'pando', mergedSince: '2026-12-23' })).toThrow(
      /needs state merged/
    )
    for (const mergedSince of ['since 9', '2026-12-23 is:open', '2026-12-23T09:00', '9am']) {
      expect(() =>
        prepare({ provider: 'github', repo: 'pando', state: 'merged', mergedSince })
      ).toThrow()
    }
  })

  it('tells the avatar to read merges for every project rather than infer them from the open list', () => {
    const seed = buildAvatarSeed({
      mode: 'fresh',
      rules: [],
      directives: [],
      openItems: [],
      recentLog: [],
      now: 1_800_000_000_000
    })
    expect(seed).toMatch(/list each project's merged reviews with `hostedReview.list` state merged/)
    expect(seed).toMatch(/whoever merged them, agents included, and give mergedAt/)
    expect(seed).toMatch(/A review missing from the open list is not proof it merged/)
  })
})
