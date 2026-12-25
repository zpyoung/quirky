import { describe, expect, it } from 'vitest'
import type { PRInfo } from '../../../shared/github/pull-request-types'
import type { GitHubPRRefreshCandidate } from '../../../shared/github/pull-request-refresh-types'
import {
  PullRequestSource,
  type PullRequestCache,
  type PullRequestSourceDeps
} from './pull-request'
import { sourceTestLedger } from './source-test-ledger.test-fixture'

const BILLING_REASON =
  "The job was not started because recent account payments have failed or your spending limit needs to be increased. Please check the 'Billing & plans' section in your settings"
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

const CANDIDATE: GitHubPRRefreshCandidate = {
  repoId: REPO.id,
  repoPath: REPO.path,
  repoKind: 'git',
  branch: 'feature/picker',
  cacheKey: 'repo-1::feature/picker',
  worktreeId: WORKTREE.id,
  executionHostId: 'local'
}

function setup(
  worktrees: readonly TestWorktree[] = [WORKTREE],
  repos: ReturnType<PullRequestSourceDeps['readRepos']> = [REPO]
) {
  const { ledger, dispose } = sourceTestLedger(() => 9_000)
  const state = { worktrees, now: 9_000 }
  const make = () =>
    new PullRequestSource({
      ledger: () => ledger,
      listWorktrees: async () => state.worktrees,
      readRepos: () => repos,
      now: () => state.now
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

  it('promotes a failed-check update in place when GitHub reveals a billing blocker, including after restart', async () => {
    const { source, make, ledger, open, dispose } = setup()
    await source.observe(cacheOf(pr({ checksStatus: 'failure' })))
    const id = open()[0]?.id
    const restarted = make()

    await restarted.observe(
      cacheOf(pr({ checksStatus: 'failure', checksAccountBlocker: BILLING_REASON }))
    )

    expect(open()).toEqual([
      expect.objectContaining({
        id,
        kind: 'ci-failing',
        blocked: true,
        informational: false,
        group: 'blocking',
        counted: true,
        answerShape: 'none',
        title: 'GitHub payment or spending limit blocks #812',
        context: `${BILLING_REASON}\nNative picker\nhttps://github.com/acme/quirky/pull/812`
      })
    ])
    expect(ledger.clearUpdates({ all: true }, 'you', 'desktop')).toBe(0)
    expect(open()).toHaveLength(1)

    await restarted.observe(cacheOf(pr({ checksStatus: 'failure', checksAccountBlocker: null })))
    expect(open()).toEqual([
      expect.objectContaining({ id, group: 'update', counted: false, blocked: false })
    ])
    dispose()
  })

  it('retains a confirmed same-head blocker through degraded or older-client refreshes', async () => {
    const { source, open, dispose } = setup()
    await source.observe(
      cacheOf(pr({ checksStatus: 'failure', checksAccountBlocker: BILLING_REASON }))
    )

    await source.observe(cacheOf(pr({ checksStatus: 'neutral' })))
    await source.observe(cacheOf(pr({ checksStatus: 'failure' })))
    expect(open()).toEqual([
      expect.objectContaining({ counted: true, context: expect.stringContaining(BILLING_REASON) })
    ])

    await source.observe(cacheOf(pr({ checksStatus: 'failure', headSha: 'new-head' })))
    expect(open()).toEqual([expect.objectContaining({ counted: false, group: 'update' })])
    dispose()
  })

  it('retains blockers across cache aliases until a newer authoritative result clears them', async () => {
    const { source, open, dispose } = setup()
    await source.observe({
      [CANDIDATE.cacheKey]: {
        data: pr({ checksStatus: 'failure', checksAccountBlocker: BILLING_REASON }),
        fetchedAt: 20
      }
    })
    await source.observe({
      [`${REPO.path}::feature/picker`]: {
        data: pr({ checksStatus: 'failure' }),
        fetchedAt: 30
      }
    })
    expect(open()).toEqual([expect.objectContaining({ counted: true })])

    await source.observe({
      [`${REPO.path}::feature/picker`]: {
        data: pr({ checksStatus: 'failure', checksAccountBlocker: null }),
        fetchedAt: 40
      }
    })
    await source.observe({
      [CANDIDATE.cacheKey]: { data: pr({ checksStatus: 'failure' }), fetchedAt: 50 }
    })
    expect(open()).toEqual([expect.objectContaining({ counted: false, group: 'update' })])
    dispose()
  })

  it('raises a newly discovered account blocker even if its ordinary failure update was cleared', async () => {
    const { source, ledger, open, dispose } = setup()
    await source.observe(cacheOf(pr({ checksStatus: 'failure' })))
    ledger.clearUpdates({ all: true }, 'you', 'desktop')

    await source.observe(
      cacheOf(pr({ checksStatus: 'failure', checksAccountBlocker: BILLING_REASON }))
    )

    expect(open()).toEqual([expect.objectContaining({ counted: true })])
    dispose()
  })

  it.each(['pending', 'success', 'closed', 'merged'] as const)(
    'ends the billing wait when checks resume or the PR ends: %s',
    async (next) => {
      const { source, open, ended, dispose } = setup()
      await source.observe(
        cacheOf(pr({ checksStatus: 'failure', checksAccountBlocker: BILLING_REASON }))
      )
      await source.observe(
        cacheOf(
          pr({
            ...(next === 'closed' || next === 'merged'
              ? { state: next, checksStatus: 'failure' }
              : { checksStatus: next }),
            checksAccountBlocker: BILLING_REASON
          })
        )
      )
      expect(open().filter((item) => item.counted)).toEqual([])
      expect(ended()).toContainEqual(expect.objectContaining({ kind: 'ci-failing' }))
      dispose()
    }
  )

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

  it('reports passing checks without claiming the agent review is done, and withdraws on requested changes', async () => {
    const { source, open, ended, dispose } = setup()
    await source.observe(cacheOf(pr({ checksStatus: 'pending' })))
    expect(open()).toEqual([])

    await source.observe(cacheOf(pr({ checksStatus: 'success' })))
    expect(open()).toEqual([
      expect.objectContaining({
        kind: 'pr-ready',
        title: 'Checks passed on #812',
        originalText:
          "Checks passed on #812: Native picker\nAgent reviews aren't checked here. Read the review before merging.",
        context:
          "Native picker\nAgent reviews aren't checked here. Read the review before merging.\nhttps://github.com/acme/quirky/pull/812"
      })
    ])

    await source.observe(
      cacheOf(pr({ checksStatus: 'success', reviewDecision: 'CHANGES_REQUESTED' }))
    )
    expect(open()).toEqual([])
    expect(ended()[0]?.resolution).toMatchObject({ by: 'source', reason: 'withdrawn' })
    dispose()
  })

  it('repairs an outstanding merge recommendation in place after restart without repeating it', async () => {
    const { source, make, ledger, open, dispose } = setup()
    await source.observe(cacheOf(pr({ checksStatus: 'success' })))
    const existing = open()[0]
    if (!existing) {
      throw new Error('Expected an outstanding PR update')
    }
    ledger.record({
      ...existing,
      title: '#812 is ready to merge',
      originalText: '#812 is ready to merge: Native picker',
      context: 'Native picker\nhttps://github.com/acme/quirky/pull/812'
    })
    let changes = 0
    const unsubscribe = ledger.onChange(() => {
      changes++
    })
    const restarted = make()

    await restarted.observe(cacheOf(pr({ checksStatus: 'success' })))
    await restarted.observe(cacheOf(pr({ checksStatus: 'success' })))

    expect(open()).toEqual([
      expect.objectContaining({
        id: existing.id,
        holdKey: existing.holdKey,
        waitStartAt: existing.waitStartAt,
        title: 'Checks passed on #812',
        originalText: expect.stringContaining("Agent reviews aren't checked here."),
        context: expect.stringContaining("Agent reviews aren't checked here.")
      })
    ])
    expect(changes).toBe(1)
    unsubscribe()
    dispose()
  })

  it('does not revive a cleared passing-checks update after restart', async () => {
    const { source, make, ledger, open, dispose } = setup()
    await source.observe(cacheOf(pr({ checksStatus: 'success' })))
    ledger.clearUpdates({ all: true }, 'you', 'desktop')

    await make().observe(cacheOf(pr({ checksStatus: 'success' })))

    expect(open()).toEqual([])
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

  it('replaces ready with merged from the host even if no window saves another cache', async () => {
    const { source, open, ended, dispose } = setup()
    await source.observe(cacheOf(pr({ checksStatus: 'success' })))

    await source.observeOutcome(CANDIDATE, {
      kind: 'found',
      pr: pr({ state: 'merged' }),
      fetchedAt: 20
    })

    expect(open().map((item) => item.kind)).toEqual(['pr-merged'])
    expect(ended()[0]).toMatchObject({ kind: 'pr-ready' })
    await source.observe(cacheOf(pr({ checksStatus: 'success' })))
    await source.observe({
      [CANDIDATE.cacheKey]: { data: pr({ checksStatus: 'success' }), fetchedAt: 30 }
    })
    expect(open().map((item) => item.kind)).toEqual(['pr-merged'])
    dispose()
  })

  it('prefers fresh legacy entries but never revives a merged PR through another cache alias', async () => {
    const { source, open, dispose } = setup()
    const legacyKey = `${REPO.path}::feature/picker`
    await source.observe({
      [CANDIDATE.cacheKey]: { data: pr(), fetchedAt: 1 },
      [legacyKey]: { data: pr({ checksStatus: 'success' }), fetchedAt: 10 }
    })
    expect(open().map((item) => item.kind)).toEqual(['pr-ready'])
    await source.observeOutcome(CANDIDATE, {
      kind: 'found',
      pr: pr({ state: 'merged' }),
      fetchedAt: 20
    })
    await source.observe({
      [legacyKey]: { data: pr({ checksStatus: 'success' }), fetchedAt: 30 }
    })
    expect(open().map((item) => item.kind)).toEqual(['pr-merged'])

    await source.observeOutcome(CANDIDATE, {
      kind: 'found',
      pr: pr({
        number: 813,
        url: 'https://github.com/acme/quirky/pull/813',
        checksStatus: 'success'
      }),
      fetchedAt: 40
    })
    expect(open()).toEqual([
      expect.objectContaining({ kind: 'pr-ready', title: 'Checks passed on #813' })
    ])
    dispose()
  })

  it('announces a merge after restart when its ready update is still outstanding', async () => {
    const { source, make, open, dispose } = setup()
    await source.observe(cacheOf(pr({ checksStatus: 'success' })))

    await make().observeOutcome(CANDIDATE, {
      kind: 'found',
      pr: pr({ state: 'merged' }),
      fetchedAt: 20
    })

    expect(open().map((item) => item.kind)).toEqual(['pr-merged'])
    dispose()
  })

  it('does not flap ready status when an older window cache arrives out of order', async () => {
    const { source, open, ended, dispose } = setup()
    await source.observe({
      [CANDIDATE.cacheKey]: { data: pr({ checksStatus: 'success' }), fetchedAt: 20 }
    })
    const id = open()[0]?.id

    await source.observe({
      [CANDIDATE.cacheKey]: { data: pr({ mergeable: 'UNKNOWN' }), fetchedAt: 10 }
    })

    expect(open()).toEqual([expect.objectContaining({ id, kind: 'pr-ready' })])
    expect(ended()).toEqual([])
    dispose()
  })

  it('keeps other PR updates when one host result arrives, and keeps facts on upstream errors', async () => {
    const other = { ...WORKTREE, id: 'other', branch: 'other' }
    const { source, open, dispose } = setup([WORKTREE, other])
    await source.observe({
      ...cacheOf(pr({ checksStatus: 'success' })),
      'repo-1::other': { data: pr({ number: 813, checksStatus: 'failure' }), fetchedAt: 1 }
    })
    await source.observeOutcome(CANDIDATE, {
      kind: 'upstream-error',
      errorType: 'network',
      message: 'offline',
      fetchedAt: 20
    })
    expect(
      open()
        .map((item) => item.kind)
        .sort()
    ).toEqual(['ci-failing', 'pr-ready'])

    await source.observeOutcome(CANDIDATE, {
      kind: 'found',
      pr: pr({ state: 'merged' }),
      fetchedAt: 30
    })
    expect(
      open()
        .map((item) => item.kind)
        .sort()
    ).toEqual(['ci-failing', 'pr-merged'])
    dispose()
  })

  it('rechecks outstanding PRs off screen in bounded rotating batches and stops after merge or clear', async () => {
    const worktrees = Array.from({ length: 5 }, (_, index) => ({
      ...WORKTREE,
      id: `tree-${index}`,
      branch: `branch-${index}`
    }))
    const { source, state, ledger, open, dispose } = setup(worktrees)
    await source.observe(
      Object.fromEntries(
        worktrees.map((tree, index) => [
          `repo-1::${tree.branch}`,
          {
            data: pr({ number: 812 + index, checksStatus: 'success', url: `${pr().url}${index}` }),
            fetchedAt: 1
          }
        ])
      )
    )
    const queued: GitHubPRRefreshCandidate[] = []
    source.refresh((candidate) => queued.push(candidate))
    expect(queued.map((candidate) => candidate.worktreeId)).toEqual(['tree-0', 'tree-1', 'tree-2'])
    expect(queued[0]).toMatchObject({ linkedPRNumber: 812, linkedPRUrl: `${pr().url}0` })
    state.now++
    source.refresh((candidate) => queued.push(candidate))
    expect(queued.slice(3, 5).map((candidate) => candidate.worktreeId)).toEqual([
      'tree-3',
      'tree-4'
    ])

    const candidate = queued[0]
    expect(candidate).toBeDefined()
    if (!candidate) {
      throw new Error('Expected the outstanding PR to be queued')
    }
    await source.observeOutcome(candidate, {
      kind: 'found',
      pr: pr({ state: 'merged', url: `${pr().url}0` }),
      fetchedAt: 20
    })
    queued.length = 0
    source.refresh((entry) => queued.push(entry))
    expect(queued.every((entry) => entry.worktreeId !== 'tree-0')).toBe(true)
    expect(open().some((item) => item.kind === 'pr-merged')).toBe(true)
    ledger.clearUpdates({ all: true }, 'you', 'desktop')
    queued.length = 0
    source.refresh((entry) => queued.push(entry))
    expect(queued).toEqual([])
    dispose()
  })

  it('rejects host results from another execution host', async () => {
    const { source, open, dispose } = setup()
    await source.observe(cacheOf(pr({ checksStatus: 'success' })))
    await source.observeOutcome(
      { ...CANDIDATE, connectionId: 'other', executionHostId: 'ssh:other' },
      {
        kind: 'found',
        pr: pr({ state: 'merged' }),
        fetchedAt: 20
      }
    )
    expect(open().map((item) => item.kind)).toEqual(['pr-ready'])
    dispose()
  })

  it('accepts remote host refreshes without reading an unscoped local cache', async () => {
    const remote = { ...REPO, connectionId: 'remote', executionHostId: 'ssh:remote' as const }
    const { source, open, dispose } = setup([WORKTREE], [remote])
    await source.observe(cacheOf(pr({ state: 'merged' })))
    await source.observeOutcome(
      { ...CANDIDATE, connectionId: 'remote', executionHostId: 'ssh:remote' },
      {
        kind: 'found',
        pr: pr({ checksStatus: 'success' }),
        fetchedAt: 20
      }
    )
    expect(open().map((item) => item.kind)).toEqual(['pr-ready'])
    await source.observeOutcome(
      { ...CANDIDATE, connectionId: 'remote', executionHostId: 'ssh:remote' },
      {
        kind: 'found',
        pr: pr({ state: 'merged' }),
        fetchedAt: 30
      }
    )
    expect(open().map((item) => item.kind)).toEqual(['pr-merged'])
    dispose()
  })

  it('counts an account blocker returned by its owning remote host', async () => {
    const remote = { ...REPO, connectionId: 'remote', executionHostId: 'ssh:remote' as const }
    const { source, open, dispose } = setup([WORKTREE], [remote])
    await source.observeOutcome(
      { ...CANDIDATE, connectionId: 'remote', executionHostId: 'ssh:remote' },
      {
        kind: 'found',
        pr: pr({ checksStatus: 'failure', checksAccountBlocker: BILLING_REASON }),
        fetchedAt: 20
      }
    )
    expect(open()).toEqual([expect.objectContaining({ group: 'blocking', counted: true })])
    dispose()
  })

  it('ends outstanding updates when a refresh confirms no PR', async () => {
    const { source, open, ended, dispose } = setup()
    await source.observe(cacheOf(pr({ checksStatus: 'success' })))
    await source.observeOutcome(CANDIDATE, { kind: 'no-pr', fetchedAt: 20 })
    expect(open()).toEqual([])
    expect(ended()[0]?.resolution).toMatchObject({ by: 'source', reason: 'source-gone' })
    dispose()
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

  it.each([
    {
      kind: 'ci-failing',
      facts: { checksStatus: 'failure', checksAccountBlocker: BILLING_REASON },
      counted: true,
      away: 'refs/heads/main'
    },
    { kind: 'pr-ready', facts: { checksStatus: 'success' }, counted: false, away: '' }
  ] as const)(
    'raises an uncleared $kind again when its branch returns after "$away" was checked out',
    async ({ kind, facts, counted, away }) => {
      const { source, state, open, dispose } = setup()
      await source.observe(cacheOf(pr(facts)))
      state.worktrees = [{ ...WORKTREE, branch: away }]
      await source.observe(cacheOf(pr(facts)))
      expect(open()).toEqual([])

      state.worktrees = [WORKTREE]
      await source.observe(cacheOf(pr(facts)))

      expect(open()).toEqual([expect.objectContaining({ kind, counted })])
      dispose()
    }
  )

  it('keeps a cleared update hidden when its branch leaves and returns', async () => {
    const { source, state, ledger, open, dispose } = setup()
    const cache = cacheOf(pr({ checksStatus: 'failure' }))
    await source.observe(cache)
    ledger.clearUpdates({ all: true }, 'you', 'desktop')

    state.worktrees = [{ ...WORKTREE, branch: 'refs/heads/main' }]
    await source.observe(cache)
    state.worktrees = [WORKTREE]
    await source.observe(cache)

    expect(open()).toEqual([])
    dispose()
  })

  it('announces a merge that happened while the branch was away', async () => {
    const { source, state, open, dispose } = setup()
    await source.observe(cacheOf(pr({ checksStatus: 'success' })))
    state.worktrees = [{ ...WORKTREE, branch: 'refs/heads/main' }]
    await source.observe(cacheOf(pr({ checksStatus: 'success' })))

    state.worktrees = [WORKTREE]
    await source.observe(cacheOf(pr({ state: 'merged', checksStatus: 'success' })))

    expect(open().map((item) => item.kind)).toEqual(['pr-merged'])
    dispose()
  })

  it('ignores a PR the worktree has unlinked', async () => {
    const { source, open, dispose } = setup([{ ...WORKTREE, suppressedGitHubPR: 812 }])
    await source.observe(cacheOf(pr({ checksStatus: 'failure' })))
    expect(open()).toEqual([])
    const queued: GitHubPRRefreshCandidate[] = []
    source.refresh((candidate) => queued.push(candidate))
    expect(queued).toEqual([])
    dispose()
  })

  it('does not create PR updates or refreshes for a folder project', async () => {
    const { source, open, dispose } = setup([WORKTREE], [{ ...REPO, kind: 'folder' }])
    await source.observe(cacheOf(pr({ checksStatus: 'success' })))
    const queued: GitHubPRRefreshCandidate[] = []
    source.refresh((candidate) => queued.push(candidate))
    expect(open()).toEqual([])
    expect(queued).toEqual([])
    dispose()
  })
})
