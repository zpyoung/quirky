import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as GithubApiRepositoryModule from '../../github/github-api-repository'
import type * as GitHubEnterpriseRepositoryModule from '../../github/github-enterprise-repository'

const { clientMocks, moduleMocks } = await vi.hoisted(async () => {
  const moduleMocks = await import('../../github/client-test-mocks')
  return { clientMocks: moduleMocks.createGitHubClientMocks(), moduleMocks }
})

vi.mock('../../github/gh-utils', () => moduleMocks.ghUtilsModuleMock(clientMocks))
vi.mock('../../git/runner', () => moduleMocks.gitRunnerModuleMock(clientMocks))
vi.mock('../../github/local-git-config-signature', () =>
  moduleMocks.localGitConfigSignatureModuleMock(clientMocks)
)
vi.mock('../../github/github-enterprise-repository', async (importOriginal) =>
  moduleMocks.githubEnterpriseRepositoryModuleMock(
    await importOriginal<typeof GitHubEnterpriseRepositoryModule>()
  )
)
vi.mock('../../github/rate-limit', () => moduleMocks.rateLimitModuleMock(clientMocks))
vi.mock('../../github/github-api-repository', async (importOriginal) =>
  moduleMocks.githubApiRepositoryModuleMock(
    clientMocks,
    await importOriginal<typeof GithubApiRepositoryModule>()
  )
)

import type { BotPRSnapshot } from '../../../shared/bots/bot-pr-events'
import { resetPRForBranchMocks } from '../../github/client-test-harness'
import { botPRGitHubClient } from './bot-pr-github-client'
import { BotPRSweep } from './bot-pr-sweep'
import { botPRSweepGitHub } from './bot-pr-sweep-github'
import type { BotPRRepo } from './bot-pr-worktrees'

const { ghExecFileAsyncMock, getOwnerRepoMock, gitExecFileAsyncMock } = clientMocks

const REPO: BotPRRepo = { id: 'repo-widgets', path: '/repo-root', kind: 'git', connectionId: null }
const PR_URL = (number: number) => `https://github.com/acme/widgets/pull/${number}`

function restPR(number: number): string {
  return JSON.stringify({
    number,
    title: `REST PR ${number}`,
    state: 'closed',
    merged_at: '2026-03-28T00:00:00Z',
    html_url: PR_URL(number),
    updated_at: '2026-03-28T00:00:00Z',
    draft: false,
    mergeable_state: 'clean',
    user: { login: 'me' },
    head: { ref: `fix-${number}`, sha: 'linked-head-oid' },
    base: { ref: 'main', sha: 'linked-base-oid' }
  })
}

let ghCalls: string[]

beforeEach(() => {
  resetPRForBranchMocks(clientMocks)
  getOwnerRepoMock.mockResolvedValue({ owner: 'acme', repo: 'widgets' })
  gitExecFileAsyncMock.mockResolvedValue({ stdout: 'linked-head-oid\n', stderr: '' })
  ghCalls = []
  // GraphQL is out of quota; the cheaper REST exact read still answers
  ghExecFileAsyncMock.mockImplementation(async (args: string[]) => {
    ghCalls.push(
      args
        .filter((arg) => !arg.startsWith('--'))
        .slice(0, 3)
        .join(' ')
    )
    const rest = /^repos\/acme\/widgets\/pulls\/(\d+)$/.exec(args[1] ?? '')
    if (args[0] === 'api' && rest !== null) {
      return { stdout: restPR(Number(rest[1])) }
    }
    if ((args[0] === 'pr' && args[1] === 'view') || (args[0] === 'api' && args[1] === 'graphql')) {
      throw new Error('GraphQL: API rate limit already exceeded')
    }
    throw new Error(`unexpected gh call: ${args.join(' ')}`)
  })
})

describe('the sweep on the real PR read path (SC-4)', () => {
  it('reads a PR as found when REST recovers from a GraphQL rate limit', async () => {
    const outcome = await botPRGitHubClient.readPR(REPO, 99)
    expect(outcome).toMatchObject({ kind: 'found', pr: { number: 99 } })
    expect(ghCalls[0]).toMatch(/^(pr view 99|api graphql)/)
    expect(ghCalls.at(-1)).toBe('api repos/acme/widgets/pulls/99')
  })

  it('stops at that first GraphQL rate limit even though REST answered', async () => {
    const ingested: BotPRSnapshot[] = []
    const settings = new Map<string, unknown>()
    const sweep = new BotPRSweep({
      repos: () => [REPO],
      allWorktrees: async () => [],
      viewerLogin: async () => 'me',
      ...botPRSweepGitHub(
        {
          ...botPRGitHubClient,
          listPRs: async () => ({
            items: [99, 100].map((number) => ({ type: 'pr', number, url: PR_URL(number) }))
          })
        },
        () => {}
      ),
      ingest: async (snapshot) => {
        ingested.push(snapshot)
      },
      getSetting: (key) => settings.get(key),
      setSetting: (key, value) => settings.set(key, value),
      isGitHubRepo: async () => true
    })

    await expect(sweep.runIfDue(1_765_000_000_000)).resolves.toEqual({ ran: true, found: 0 })
    expect(ingested).toEqual([])
    expect(ghCalls).toContain('api repos/acme/widgets/pulls/99')
    expect(ghCalls.filter((call) => call.includes('100'))).toEqual([])
  })
})
