import { describe, expect, it } from 'vitest'
import type { BotPRSnapshot } from '../../../shared/bots/bot-pr-events'
import type { PRInfo } from '../../../shared/github/pull-request-types'
import { BotPRSweep, BotPRSweepRateLimited, type BotSweptPR } from './bot-pr-sweep'
import type { BotPRRepo } from './bot-pr-worktrees'

const NOW = 1_765_000_000_000
const APP: BotPRRepo = { id: 'repo-app', path: '/work/app', kind: 'git', connectionId: null }
const API: BotPRRepo = { id: 'repo-api', path: '/work/api', kind: 'git', connectionId: null }

function listed(repo: string, number: number, branch: string): BotSweptPR {
  return { number, url: `https://github.com/acme/${repo}/pull/${number}`, headRefName: branch }
}

function info(repo: string, number: number, branch: string): PRInfo {
  return {
    number,
    title: `PR ${number}`,
    state: 'open',
    url: `https://github.com/acme/${repo}/pull/${number}`,
    checksStatus: 'success',
    updatedAt: '',
    mergeable: 'MERGEABLE',
    headSha: 'a'.repeat(40),
    headRefName: branch,
    authorLogin: 'me'
  }
}

function sweep(options: { rateLimitAt?: string } = {}) {
  const settings = new Map<string, unknown>()
  const ingested: BotPRSnapshot[] = []
  const listings: Record<string, BotSweptPR[]> = {
    [APP.id]: [listed('app', 812, 'fix-login'), listed('app', 813, 'docs-only')],
    [API.id]: [listed('api', 7, 'rate-limits')]
  }
  const runner = new BotPRSweep({
    repos: () => [APP, API],
    allWorktrees: async () => [{ repoId: APP.id, branch: 'fix-login', linkedPRNumber: null }],
    viewerLogin: async () => 'me',
    listAuthoredOpenPRs: async (repo) => {
      if (repo.id === options.rateLimitAt) {
        throw new BotPRSweepRateLimited('API rate limit exceeded')
      }
      return listings[repo.id] ?? []
    },
    readPR: async (repo, number) =>
      repo.id === APP.id ? info('app', number, 'docs-only') : info('api', number, 'rate-limits'),
    ingest: async (snapshot) => {
      ingested.push(snapshot)
    },
    getSetting: (key) => settings.get(key),
    setSetting: (key, value) => settings.set(key, value),
    isGitHubRepo: async () => true
  })
  return { runner, ingested }
}

describe('the hourly sweep (SC-4)', () => {
  it('finds your open PRs that have no worktree and skips those that have one', async () => {
    const { runner, ingested } = sweep()
    expect(await runner.runIfDue(NOW)).toEqual({ ran: true, found: 2 })
    expect(ingested.map(({ prKey, hasWorktree }) => [prKey, hasWorktree])).toEqual([
      ['https://github.com/acme/app/pull/813', false],
      ['https://github.com/acme/api/pull/7', false]
    ])
  })

  it('runs at most once in 55 minutes, whichever bot asks', async () => {
    const { runner, ingested } = sweep()
    await runner.runIfDue(NOW)
    expect(await runner.runIfDue(NOW + 54 * 60_000)).toEqual({ ran: false, found: 0 })
    expect(ingested).toHaveLength(2)
    expect((await runner.runIfDue(NOW + 56 * 60_000)).ran).toBe(true)
  })

  it('stops at a rate limit without throwing, so the schedule wake still goes out', async () => {
    const { runner, ingested } = sweep({ rateLimitAt: API.id })
    await expect(runner.runIfDue(NOW)).resolves.toEqual({ ran: true, found: 1 })
    expect(ingested.map(({ number }) => number)).toEqual([813])
  })
})
