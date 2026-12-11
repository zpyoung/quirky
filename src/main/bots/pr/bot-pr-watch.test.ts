import { describe, expect, it } from 'vitest'
import {
  BOT_PR_WATCH_MAX_PER_TICK,
  BOT_PR_WATCH_RECENT_ACTIVITY_MS
} from '../../../shared/bots/bot-limits'
import type { GitHubPRRefreshCandidate } from '../../../shared/github/pull-request-refresh-types'
import { BotPRWatchFeeder, planWatchedRefreshes } from './bot-pr-watch'
import type { BotPRRepo, BotPRWorktree } from './bot-pr-worktrees'

const NOW = 1_765_000_000_000
const REPO: BotPRRepo = { id: 'repo-app', path: '/work/app', kind: 'git', connectionId: null }

function worktree(id: string, overrides: Partial<BotPRWorktree> = {}): BotPRWorktree {
  return {
    id,
    repoId: REPO.id,
    path: `/work/app-${id}`,
    branch: `feature/${id}`,
    isMainWorktree: false,
    lastActivityAt: NOW - 24 * 60 * 60_000,
    linkedPRNumber: null,
    cachedPR: null,
    cacheKey: `repo-app::feature/${id}`,
    ...overrides
  }
}

function minePR(number: number): NonNullable<BotPRWorktree['cachedPR']> {
  return {
    number,
    state: 'open',
    url: `https://github.com/acme/app/pull/${number}`,
    authorLogin: 'me'
  }
}

function feeder(worktrees: BotPRWorktree[], watching = true) {
  const queued: GitHubPRRefreshCandidate[] = []
  let now = NOW
  const feed = new BotPRWatchFeeder({
    hasWatchingBot: () => watching,
    worktrees: async () => worktrees,
    repos: () => [REPO],
    viewerLogin: async () => 'me',
    enqueue: (candidate) => queued.push(candidate),
    now: () => now
  })
  return {
    queued,
    tick: async () => {
      now += 2 * 60_000
      return feed.tick()
    }
  }
}

describe('the watch feeder (SC-3)', () => {
  it('feeds an unlinked branch with the cached PR as its fallback number', async () => {
    const world = feeder([worktree('a', { cachedPR: minePR(812) })])
    expect(await world.tick()).toBe(1)
    expect(world.queued[0]).toMatchObject({
      repoKind: 'git',
      repoId: REPO.id,
      repoPath: REPO.path,
      branch: 'feature/a',
      worktreeId: 'a',
      linkedPRNumber: null,
      fallbackPRNumber: 812,
      fallbackPRSource: 'pr-cache'
    })
    expect(world.queued[0]).not.toHaveProperty('cachedFetchedAt')
  })

  it('queues nothing while no bot has the Pull requests channel', async () => {
    const world = feeder([worktree('a', { cachedPR: minePR(812) })], false)
    expect(await world.tick()).toBe(0)
    expect(world.queued).toEqual([])
  })
})

describe('the watch feed stays inside the shared refresh budget', () => {
  it('skips main worktrees, closed or merged PRs and PRs you did not author', () => {
    const plan = planWatchedRefreshes({
      worktrees: [
        worktree('main', { isMainWorktree: true }),
        worktree('merged', { cachedPR: { ...minePR(1), state: 'merged' } }),
        worktree('closed', { cachedPR: { ...minePR(2), state: 'closed' } }),
        worktree('theirs', { cachedPR: { ...minePR(3), authorLogin: 'someone-else' } }),
        worktree('mine', { cachedPR: minePR(4) })
      ],
      viewer: 'me',
      lastFedAt: new Map(),
      now: NOW
    })
    expect(plan.map(({ id }) => id)).toEqual(['mine'])
  })

  it('refreshes up to five open PRs of yours every tick among 56 worktrees, about every 2 minutes', async () => {
    const worktrees = [
      ...Array.from({ length: 5 }, (_, index) =>
        worktree(`mine-${index}`, { cachedPR: minePR(800 + index) })
      ),
      ...Array.from({ length: 51 }, (_, index) => worktree(`other-${index}`))
    ]
    const world = feeder(worktrees)
    for (let tick = 0; tick < 4; tick++) {
      const before = world.queued.length
      expect(await world.tick()).toBe(BOT_PR_WATCH_MAX_PER_TICK)
      const fed = world.queued.slice(before).map(({ worktreeId }) => worktreeId)
      for (let index = 0; index < 5; index++) {
        expect(fed).toContain(`mine-${index}`)
      }
    }
  })

  it('rotates more open PRs than a tick holds, so each is fed at least every ceil(N / 5) ticks', async () => {
    const worktrees = Array.from({ length: 12 }, (_, index) =>
      worktree(`mine-${index}`, { cachedPR: minePR(900 + index) })
    )
    worktrees.push(worktree('unknown'))
    const world = feeder(worktrees)
    const ticks = Math.ceil(12 / (BOT_PR_WATCH_MAX_PER_TICK - 1))
    for (let tick = 0; tick < ticks; tick++) {
      await world.tick()
    }
    const fed = new Set(world.queued.map(({ worktreeId }) => worktreeId))
    for (let index = 0; index < 12; index++) {
      expect(fed.has(`mine-${index}`), `mine-${index}`).toBe(true)
    }
    expect(world.queued.length).toBeLessThanOrEqual(ticks * BOT_PR_WATCH_MAX_PER_TICK)
  })

  it('keeps a slot for a branch with no known PR, recently active ones first', () => {
    const plan = planWatchedRefreshes({
      worktrees: [
        ...Array.from({ length: 8 }, (_, index) =>
          worktree(`mine-${index}`, { cachedPR: minePR(index + 1) })
        ),
        worktree('stale-branch'),
        worktree('fresh-branch', { lastActivityAt: NOW - BOT_PR_WATCH_RECENT_ACTIVITY_MS / 2 })
      ],
      viewer: 'me',
      lastFedAt: new Map(),
      now: NOW
    })
    expect(plan).toHaveLength(BOT_PR_WATCH_MAX_PER_TICK)
    expect(plan.at(-1)?.id).toBe('fresh-branch')
  })
})
