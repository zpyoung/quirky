import { describe, expect, it } from 'vitest'
import type { PRInfo } from '../../../shared/github/pull-request-types'
import { PullRequestSource, type PullRequestCache } from './pull-request'
import { sourceTestLedger } from './source-test-ledger.test-fixture'

const REPO = { id: 'repo-1', path: '/work/quirky', displayName: 'quirky' }
type TestWorktree = {
  id: string
  repoId: string
  branch: string
  linkedPR: number | null
  suppressedGitHubPR?: number | null
}

const WORKTREE: TestWorktree = {
  id: 'repo-1::/work/native-picker',
  repoId: 'repo-1',
  branch: 'refs/heads/feature/picker',
  linkedPR: null
}
const HOLD_KEY = (kind: string): string =>
  `${kind}:repo-1::${encodeURIComponent('feature/picker')}:812`

function pr(overrides: Partial<PRInfo> = {}): PRInfo {
  return {
    number: 812,
    title: 'Native picker',
    state: 'open',
    url: 'https://github.com/acme/quirky/pull/812',
    checksStatus: 'pending',
    updatedAt: '2026-12-07T10:00:00Z',
    mergeable: 'MERGEABLE',
    headSha: 'sha-1',
    ...overrides
  }
}

function cacheOf(data: PRInfo | null): PullRequestCache {
  return { 'repo-1::feature/picker': { data, fetchedAt: 1 } }
}

function setup(worktrees: readonly TestWorktree[] = [WORKTREE]) {
  const { ledger, dispose } = sourceTestLedger(() => 9_000)
  const state = { worktrees }
  const make = () =>
    new PullRequestSource({
      ledger: () => ledger,
      listWorktrees: async () => state.worktrees,
      readRepos: () => [REPO],
      now: () => 9_000
    })
  const open = () =>
    ledger.snapshot().filter((item) => ['ci-failing', 'pr-ready', 'pr-merged'].includes(item.kind))
  const ended = () =>
    ledger
      .recent(9_000)
      .filter((item) => ['ci-failing', 'pr-ready', 'pr-merged'].includes(item.kind))
  return { source: make(), make, ledger, state, open, ended, dispose }
}

describe('PullRequestSource', () => {
  it('raises one failing-checks update that counts for nothing', async () => {
    const { source, open, dispose } = setup()

    await source.observe(cacheOf(pr({ checksStatus: 'failure' })))

    expect(open()).toEqual([
      expect.objectContaining({
        kind: 'ci-failing',
        holdKey: HOLD_KEY('ci'),
        group: 'update',
        counted: false,
        title: 'Checks failing on #812',
        context: 'Native picker\nhttps://github.com/acme/quirky/pull/812',
        origin: expect.objectContaining({ worktreeId: WORKTREE.id })
      })
    ])
    dispose()
  })

  it('keeps that one item across a new push that is still red, and ends it when checks pass', async () => {
    const { source, open, ended, dispose } = setup()
    await source.observe(cacheOf(pr({ checksStatus: 'failure' })))
    await source.observe(cacheOf(pr({ checksStatus: 'failure', headSha: 'sha-2' })))
    expect(open()).toHaveLength(1)

    await source.observe(cacheOf(pr({ checksStatus: 'pending', headSha: 'sha-3' })))
    expect(open()).toHaveLength(1)

    await source.observe(cacheOf(pr({ checksStatus: 'success', headSha: 'sha-3' })))

    expect(open().map((item) => item.kind)).toEqual(['pr-ready'])
    expect(ended()[0]?.resolution).toEqual({ by: 'source', reason: 'checks-green', at: 9_000 })
    dispose()
  })

  it('raises ready to merge when an open PR is green and mergeable, and withdraws it when it is not', async () => {
    const { source, open, ended, dispose } = setup()
    await source.observe(cacheOf(pr({ checksStatus: 'pending' })))
    expect(open()).toEqual([])

    await source.observe(cacheOf(pr({ checksStatus: 'success' })))
    expect(open()).toEqual([
      expect.objectContaining({ kind: 'pr-ready', title: '#812 is ready to merge' })
    ])

    await source.observe(
      cacheOf(pr({ checksStatus: 'success', reviewDecision: 'CHANGES_REQUESTED' }))
    )
    expect(open()).toEqual([])
    expect(ended()[0]?.resolution).toMatchObject({ by: 'source', reason: 'withdrawn' })
    dispose()
  })

  it('announces a merge it sees happen, and not one already in the cache at startup', async () => {
    const seen = setup()
    await seen.source.observe(cacheOf(pr({ checksStatus: 'success' })))
    await seen.source.observe(cacheOf(pr({ state: 'merged', checksStatus: 'success' })))
    expect(seen.open().map((item) => item.kind)).toEqual(['pr-merged'])
    expect(seen.ended()[0]).toMatchObject({ kind: 'pr-ready' })

    const startup = setup()
    await startup.source.observe(cacheOf(pr({ state: 'merged', checksStatus: 'success' })))
    expect(startup.open()).toEqual([])
    seen.dispose()
    startup.dispose()
  })

  it('does not raise again a failing PR you cleared before a restart', async () => {
    const { source, make, ledger, open, dispose } = setup()
    await source.observe(cacheOf(pr({ checksStatus: 'failure' })))
    ledger.clearUpdates({ all: true }, 'you', 'desktop')

    await make().observe(cacheOf(pr({ checksStatus: 'failure' })))

    expect(open()).toEqual([])
    dispose()
  })

  it('raises it again when the PR turns green and then red', async () => {
    const { source, ledger, open, dispose } = setup()
    await source.observe(cacheOf(pr({ checksStatus: 'failure' })))
    ledger.clearUpdates({ all: true }, 'you', 'desktop')
    await source.observe(cacheOf(pr({ checksStatus: 'success' })))
    ledger.clearUpdates({ all: true }, 'you', 'desktop')

    await source.observe(cacheOf(pr({ checksStatus: 'failure', headSha: 'sha-9' })))

    expect(open().map((item) => item.kind)).toEqual(['ci-failing'])
    dispose()
  })

  it('ends an update whose worktree or PR left the cache', async () => {
    const { source, state, open, ended, dispose } = setup()
    await source.observe(cacheOf(pr({ checksStatus: 'failure' })))

    state.worktrees = []
    await source.observe(cacheOf(pr({ checksStatus: 'failure' })))

    expect(open()).toEqual([])
    expect(ended()[0]?.resolution).toMatchObject({ by: 'source', reason: 'source-gone' })
    dispose()
  })

  it('ignores a PR the worktree has unlinked', async () => {
    const { source, open, dispose } = setup([{ ...WORKTREE, suppressedGitHubPR: 812 }])
    await source.observe(cacheOf(pr({ checksStatus: 'failure' })))
    expect(open()).toEqual([])
    dispose()
  })
})
