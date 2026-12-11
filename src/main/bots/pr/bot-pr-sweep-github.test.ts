import { describe, expect, it } from 'vitest'
import { BOT_PR_SWEEP_MAX_PAGES, BOT_PR_SWEEP_PAGE_SIZE } from '../../../shared/bots/bot-limits'
import type { BotPRSnapshot } from '../../../shared/bots/bot-pr-events'
import type { PRRefreshOutcome } from '../../../shared/github/pull-request-refresh-types'
import type { PRInfo } from '../../../shared/github/pull-request-types'
import { BotPRSweep } from './bot-pr-sweep'
import { botPRSweepGitHub, type BotPRSweepGitHubClient } from './bot-pr-sweep-github'
import type { BotPRRepo } from './bot-pr-worktrees'

const NOW = 1_765_000_000_000
const APP: BotPRRepo = { id: 'repo-app', path: '/work/app', kind: 'git', connectionId: null }
const API: BotPRRepo = { id: 'repo-api', path: '/work/api', kind: 'git', connectionId: null }

function slug(repo: BotPRRepo): string {
  return repo.id === APP.id ? 'app' : 'api'
}

function item(repo: BotPRRepo, number: number) {
  return {
    type: 'pr',
    number,
    url: `https://github.com/acme/${slug(repo)}/pull/${number}`,
    branchName: `branch-${number}`
  }
}

function found(repo: BotPRRepo, number: number): PRRefreshOutcome {
  const pr: PRInfo = {
    number,
    title: `PR ${number}`,
    state: 'open',
    url: `https://github.com/acme/${slug(repo)}/pull/${number}`,
    checksStatus: 'failure',
    updatedAt: '',
    mergeable: 'MERGEABLE',
    headSha: 'a'.repeat(40),
    headRefName: `branch-${number}`,
    authorLogin: 'me'
  }
  return { kind: 'found', pr, fetchedAt: NOW }
}

const RATE_LIMITED: PRRefreshOutcome = {
  kind: 'upstream-error',
  errorType: 'rate_limited',
  message: 'API rate limit exceeded',
  fetchedAt: NOW
}

type ListPRs = BotPRSweepGitHubClient['listPRs']

// drives the real sweep through the production adapter, with only the GitHub client stubbed
function sweepThroughAdapter(client: {
  listPRs: ListPRs
  readPR?: BotPRSweepGitHubClient['readPR']
  worktreeBranches?: string[]
}) {
  const calls = { list: [] as string[], read: [] as string[] }
  const ingested: BotPRSnapshot[] = []
  const warnings: string[] = []
  const settings = new Map<string, unknown>()
  const adapter = botPRSweepGitHub(
    {
      listPRs: async (repo, query, page, limit) => {
        calls.list.push(`${repo.id}:${page}`)
        return client.listPRs(repo, query, page, limit)
      },
      readPR: async (repo, number) => {
        calls.read.push(`${repo.id}#${number}`)
        return client.readPR === undefined ? found(repo, number) : client.readPR(repo, number)
      }
    },
    (message) => warnings.push(message)
  )
  const runner = new BotPRSweep({
    repos: () => [APP, API],
    allWorktrees: async () =>
      (client.worktreeBranches ?? []).map((branch) => ({
        repoId: APP.id,
        branch,
        linkedPRNumber: null
      })),
    viewerLogin: async () => 'me',
    ...adapter,
    ingest: async (snapshot) => {
      ingested.push(snapshot)
    },
    getSetting: (key) => settings.get(key),
    setSetting: (key, value) => settings.set(key, value),
    isGitHubRepo: async () => true
  })
  return { runner, calls, ingested, warnings, settings }
}

describe('the sweep over the GitHub client (SC-4)', () => {
  it('stops at the first PR read GitHub rate-limits, without throwing', async () => {
    const { runner, calls, ingested, settings } = sweepThroughAdapter({
      listPRs: async (repo) => ({ items: [item(repo, 1), item(repo, 2)] }),
      readPR: async () => RATE_LIMITED
    })
    await expect(runner.runIfDue(NOW)).resolves.toEqual({ ran: true, found: 0 })
    expect(calls.read).toEqual(['repo-app#1'])
    expect(calls.list).toEqual(['repo-app:1'])
    expect(ingested).toEqual([])
    expect(settings.get('pr-sweep-last-run')).toBe(NOW)
  })

  it('stops when the listing reports a rate limit in its result rather than throwing', async () => {
    const { runner, calls } = sweepThroughAdapter({
      listPRs: async () => ({
        items: [],
        errors: { prs: { type: 'rate_limited', message: 'API rate limit exceeded' } }
      })
    })
    await expect(runner.runIfDue(NOW)).resolves.toEqual({ ran: true, found: 0 })
    expect(calls.list).toEqual(['repo-app:1'])
    expect(calls.read).toEqual([])
  })

  it('stops when the listing throws a rate limit', async () => {
    const { runner, calls } = sweepThroughAdapter({
      listPRs: async () => {
        throw new Error('gh: API rate limit exceeded for user')
      }
    })
    await expect(runner.runIfDue(NOW)).resolves.toEqual({ ran: true, found: 0 })
    expect(calls.list).toEqual(['repo-app:1'])
  })

  it('skips a repo whose listing fails for another reason and goes on to the next', async () => {
    const { runner, calls, ingested, warnings } = sweepThroughAdapter({
      listPRs: async (repo) =>
        repo.id === APP.id
          ? { items: [], errors: { prs: { type: 'network_error', message: 'offline' } } }
          : { items: [item(repo, 7)] }
    })
    await expect(runner.runIfDue(NOW)).resolves.toEqual({ ran: true, found: 1 })
    expect(calls.list).toEqual(['repo-app:1', 'repo-api:1'])
    expect(ingested.map(({ prKey }) => prKey)).toEqual(['https://github.com/acme/api/pull/7'])
    expect(warnings).toEqual(['the PR sweep could not list a repo'])
  })

  it('finds a worktree-less PR past the first page of your open PRs', async () => {
    const firstPage = Array.from({ length: BOT_PR_SWEEP_PAGE_SIZE }, (_, index) => index + 1)
    const { runner, calls, ingested } = sweepThroughAdapter({
      // every PR on page 1 already has a worktree, like a busy author's newest PRs
      worktreeBranches: firstPage.map((number) => `branch-${number}`),
      listPRs: async (repo, _query, page) =>
        repo.id !== APP.id
          ? { items: [] }
          : page === 1
            ? { items: firstPage.map((number) => item(repo, number)) }
            : page === 2
              ? { items: [item(repo, 4000)] }
              : { items: [] }
    })
    await expect(runner.runIfDue(NOW)).resolves.toEqual({ ran: true, found: 1 })
    expect(calls.list).toEqual(['repo-app:1', 'repo-app:2', 'repo-api:1'])
    expect(calls.read).toEqual(['repo-app#4000'])
    expect(ingested.map(({ prKey, hasWorktree }) => [prKey, hasWorktree])).toEqual([
      ['https://github.com/acme/app/pull/4000', false]
    ])
  })

  it('reads at most the page cap per repo, whatever the listing holds', async () => {
    let next = 0
    const { runner, calls } = sweepThroughAdapter({
      listPRs: async (repo) => ({
        items: Array.from({ length: BOT_PR_SWEEP_PAGE_SIZE }, () => item(repo, ++next))
      }),
      readPR: async () => ({ kind: 'no-pr', fetchedAt: NOW })
    })
    await runner.runIfDue(NOW)
    expect(calls.list.filter((call) => call.startsWith('repo-app:'))).toHaveLength(
      BOT_PR_SWEEP_MAX_PAGES
    )
  })

  it('asks GitHub for your open PRs, one full page at a time', async () => {
    const queries: [string, number, number][] = []
    const { runner } = sweepThroughAdapter({
      listPRs: async (_repo, query, page, limit) => {
        queries.push([query, page, limit])
        return { items: [] }
      }
    })
    await runner.runIfDue(NOW)
    expect(queries[0]).toEqual(['is:pr is:open author:me', 1, BOT_PR_SWEEP_PAGE_SIZE])
  })
})
