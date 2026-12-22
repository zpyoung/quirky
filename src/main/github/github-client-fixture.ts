import { expect, vi } from 'vitest'
import type * as GithubApiRepositoryModule from './github-api-repository'
import type * as GitHubEnterpriseRepositoryModule from './github-enterprise-repository'

const { clientMocks, moduleMocks } = await vi.hoisted(async () => {
  const moduleMocks = await import('./client-test-mocks')
  return { clientMocks: moduleMocks.createGitHubClientMocks(), moduleMocks }
})

vi.mock('./gh-utils', () => moduleMocks.ghUtilsModuleMock(clientMocks))
vi.mock('../git/runner', () => moduleMocks.gitRunnerModuleMock(clientMocks))
vi.mock('../git/local-git-object-quarantine', () =>
  moduleMocks.localGitObjectQuarantineModuleMock()
)
vi.mock('./local-git-config-signature', () =>
  moduleMocks.localGitConfigSignatureModuleMock(clientMocks)
)
vi.mock('./github-enterprise-repository', async (importOriginal) =>
  moduleMocks.githubEnterpriseRepositoryModuleMock(
    await importOriginal<typeof GitHubEnterpriseRepositoryModule>()
  )
)
vi.mock('./rate-limit', () => moduleMocks.rateLimitModuleMock(clientMocks))
vi.mock('./github-api-repository', async (importOriginal) =>
  moduleMocks.githubApiRepositoryModuleMock(
    clientMocks,
    await importOriginal<typeof GithubApiRepositoryModule>()
  )
)

/** Boundary mocks behind the GitHub client; import this module before any code under test. */
export const githubMocks = clientMocks

export const ACME = { owner: 'acme', repo: 'widgets' }
export const QUIRKY = { owner: 'stablyai', repo: 'quirky' }
export const QUIRKY_DOTCOM = { ...QUIRKY, host: 'github.com' }
export const IN_REPO = { cwd: '/repo-root' }

/** Exec options for a gh mutation: the given ones plus prompting turned off. */
export function promptDisabled(options: Record<string, unknown> = {}): unknown {
  const env = expect.objectContaining({ GH_PROMPT_DISABLED: '1' })
  return expect.objectContaining({ ...options, env })
}

export function reply(body: unknown): { stdout: string } {
  return { stdout: JSON.stringify(body) }
}

/** A `gh pr view`/`gh pr list` payload: an open, mergeable PR on acme/widgets. */
export function viewPR(number: number, overrides: Record<string, unknown> = {}) {
  return {
    number,
    title: 'PR',
    state: 'OPEN',
    url: `https://github.com/acme/widgets/pull/${number}`,
    statusCheckRollup: [],
    updatedAt: '2026-03-28T00:00:00Z',
    isDraft: false,
    mergeable: 'MERGEABLE',
    baseRefName: 'main',
    headRefName: 'feature/test',
    baseRefOid: 'base-oid',
    headRefOid: 'head-oid',
    ...overrides
  }
}

/** A REST `/pulls` payload: an open PR on acme/widgets with mergeability not yet computed. */
export function restPull(number: number, overrides: Record<string, unknown> = {}) {
  return {
    number,
    title: 'PR',
    state: 'open',
    html_url: `https://github.com/acme/widgets/pull/${number}`,
    updated_at: '2026-03-28T00:00:00Z',
    draft: false,
    base: { ref: 'main', sha: 'base-oid' },
    head: { ref: 'feature/test', sha: 'head-oid' },
    ...overrides
  }
}

const VIEW_FIELDS =
  'number,title,state,url,statusCheckRollup,updatedAt,isDraft,mergeable,reviewDecision,mergeStateStatus,autoMergeRequest,baseRefName,headRefName,baseRefOid,headRefOid,headRepositoryOwner,headRepository,isCrossRepository,author'
const LIST_FIELDS =
  'number,title,state,url,statusCheckRollup,updatedAt,isDraft,mergeable,baseRefName,headRefName,baseRefOid,headRefOid,headRepositoryOwner,headRepository,isCrossRepository,author'

export function prViewArgs(selector: number | string, repo?: string): string[] {
  const repoArgs = repo ? ['--repo', repo] : []
  return ['pr', 'view', String(selector), ...repoArgs, '--json', VIEW_FIELDS]
}

export function prListArgs(repo: string, head: string): string[] {
  const filters = ['--head', head, '--state', 'all', '--limit', '10']
  return ['pr', 'list', '--repo', repo, ...filters, '--json', LIST_FIELDS]
}

export function branchPullsArgs(repo: string, head: string): string[] {
  const query = `head=${encodeURIComponent(head)}&state=all&per_page=10`
  return ['api', `repos/${repo}/pulls?${query}`, '--include']
}
