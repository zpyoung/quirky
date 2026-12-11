import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PRRefreshOutcome } from '../../shared/github/pull-request-refresh-types'
import type { PRInfo } from '../../shared/github/pull-request-types'
import type { Worktree } from '../../shared/worktree/types'
import type * as GitHubClientModule from '../github/client'
import { getPRForBranchOutcome } from '../github/client'
import type * as GitHubApiRepositoryModule from '../github/github-api-repository'
import {
  resolveGitHubApiRepository,
  resolveGitHubApiRepositoryCandidates
} from '../github/github-api-repository'
import { getPRBody } from '../github/pr-body'
import { prRefreshRateLimitPausedUntil } from '../github/pr-refresh-rate-limit-gate'
import { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import type { RuntimeStore } from '../runtime/runtime-store-contract'
import type { ResolvedWorktree } from '../runtime/runtime-worktree-path-identity'
import type * as IssueStoreModule from './issue-store'
import {
  fixtureCatalog,
  fixtureRepo,
  fixtureWorktree,
  HUMAN,
  QUIRKY_TARGET
} from './issues-fixtures'
import type { IssuesService } from './issues-service'

vi.mock('../github/client', async (importOriginal) => ({
  ...(await importOriginal<typeof GitHubClientModule>()),
  getPRForBranchOutcome: vi.fn()
}))
vi.mock('../github/github-api-repository', async (importOriginal) => ({
  ...(await importOriginal<typeof GitHubApiRepositoryModule>()),
  resolveGitHubApiRepository: vi.fn(),
  resolveGitHubApiRepositoryCandidates: vi.fn()
}))
vi.mock('../github/pr-body', () => ({ getPRBody: vi.fn() }))
vi.mock('../github/pr-refresh-rate-limit-gate', () => ({ prRefreshRateLimitPausedUntil: vi.fn() }))

const openedStores: IssueStoreModule.IssueStore[] = []
vi.mock('./issue-store', async (importOriginal) => {
  const actual = await importOriginal<typeof IssueStoreModule>()
  return {
    ...actual,
    IssueStore: class extends actual.IssueStore {
      constructor(...args: ConstructorParameters<typeof actual.IssueStore>) {
        super(...args)
        openedStores.push(this)
      }
    }
  }
})

const NUMBER = 812
const HEAD = 'a'.repeat(40)
const STALE_HEAD = 'b'.repeat(40)
const PROVIDER_REPO = { owner: 'fixture', repo: 'quirky', host: 'reviews.example' }
const URL = `https://${PROVIDER_REPO.host}/${PROVIDER_REPO.owner}/${PROVIDER_REPO.repo}/pull/${NUMBER}`
const RIGHTFUL_REPO = {
  ...fixtureRepo('repo-quirky', 'quirky', 'g-platform'),
  connectionId: 'owner-a'
}
const FOREIGN_REPO = { ...RIGHTFUL_REPO, connectionId: 'owner-b' }
const FOLDER = { workspace: 'folder:f-notes' }
const OUTSIDE = { workspace: 'repo-mobile::/work/mobile' }
const FIRST_POLL_MS = 30_000
const NEXT_POLL_MS = 120_000

const scratchDirectories: string[] = []
const pollStops: (() => void)[] = []

function scratchProfile(): string {
  const directory = mkdtempSync(join(tmpdir(), 'quirky-dormant-issues-'))
  scratchDirectories.push(directory)
  return directory
}

function resolved(worktree: Worktree): ResolvedWorktree {
  return {
    ...worktree,
    parentWorktreeId: null,
    childWorktreeIds: [],
    lineage: null,
    git: worktree
  }
}

function openOwner(directory: string, ownsCheckout = true) {
  const catalog = fixtureCatalog()
  const dormant = resolved({
    ...fixtureWorktree(QUIRKY_TARGET.workspace, RIGHTFUL_REPO.id, 'p-quirky'),
    path: RIGHTFUL_REPO.path,
    hostId: 'ssh:owner-a',
    head: HEAD,
    branch: '',
    isMainWorktree: false,
    isArchived: true,
    linkedPR: NUMBER,
    linkedWorkItem: { provider: 'github', type: 'pr', number: NUMBER, title: 'Fix', url: URL }
  })
  const detachedWithoutLink = resolved({
    ...dormant,
    id: 'repo-quirky::/work/unlinked',
    path: '/work/unlinked',
    linkedPR: null,
    linkedWorkItem: null
  })
  const outside = resolved({
    ...fixtureWorktree(OUTSIDE.workspace, 'repo-mobile', 'p-mobile'),
    path: '/work/mobile',
    head: HEAD,
    hostId: 'ssh:owner-a',
    branch: ''
  })
  const outsideRepo = {
    ...fixtureRepo('repo-mobile', 'mobile', 'g-notes'),
    connectionId: RIGHTFUL_REPO.connectionId
  }
  // The same id/path from another execution host is last, so a bare-id lookup picks the wrong row.
  const repos = [...(ownsCheckout ? [RIGHTFUL_REPO] : []), FOREIGN_REPO, outsideRepo]
  const unexpectedWrite = (): never => {
    throw new Error('The Issues poll must not write to the workspace catalog')
  }
  const store: RuntimeStore = {
    getDataFile: () => join(directory, 'state.json'),
    getProfileStorageDirectory: () => directory,
    getRepos: () => repos,
    getRepo: (id) => repos.find((repo) => repo.id === id),
    getProjects: () => catalog.projects,
    getProjectGroups: () => catalog.groups,
    getFolderWorkspaces: () => catalog.folders,
    addRepo: unexpectedWrite,
    updateRepo: unexpectedWrite,
    getAllWorktreeMeta: () => ({}),
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: unexpectedWrite,
    removeWorktreeMeta: unexpectedWrite,
    getGitHubCache: () => ({ pr: {}, issue: {} }),
    getSettings: () => ({
      workspaceDir: directory,
      nestWorkspaces: false,
      refreshLocalBaseRefOnWorktreeCreate: false,
      branchPrefix: 'none',
      branchPrefixCustom: ''
    })
  }
  class DormantRuntime extends QuirkyRuntimeService {
    override async listResolvedWorktrees(): Promise<ResolvedWorktree[]> {
      return [dormant, detachedWithoutLink, outside]
    }
  }
  const runtime = new DormantRuntime(store)
  const db = openedStores.at(-1)
  if (!db) {
    throw new Error('Expected the runtime to allocate an IssueStore for its own profile')
  }
  return {
    service: runtime.requireIssuesService(),
    db,
    start() {
      const stop = runtime.startIssuePullRequestPolling()
      pollStops.push(stop)
      return stop
    }
  }
}

function found(patch: Partial<PRInfo> = {}): PRRefreshOutcome {
  return {
    kind: 'found',
    fetchedAt: Date.now(),
    pr: {
      number: NUMBER,
      title: 'Fix without issue references in the title',
      state: 'merged',
      url: URL,
      checksStatus: 'success',
      updatedAt: '2026-12-11T00:00:00.000Z',
      mergeable: 'MERGEABLE',
      headSha: HEAD,
      headRefName: 'feature/no-issue-id',
      prRepo: PROVIDER_REPO,
      ...patch
    }
  }
}

function provider(body: string) {
  const lookup = vi.mocked(getPRForBranchOutcome)
  const bodyRead = vi.mocked(getPRBody)
  let outcome = found({ state: 'open' })
  const ownsProvider = (path: string, connectionId?: string | null) =>
    path === RIGHTFUL_REPO.path && connectionId === RIGHTFUL_REPO.connectionId
  vi.mocked(resolveGitHubApiRepository).mockImplementation(async (path, repo, connectionId) =>
    ownsProvider(path, connectionId) &&
    repo?.host === PROVIDER_REPO.host &&
    repo.owner === PROVIDER_REPO.owner &&
    repo.repo === PROVIDER_REPO.repo
      ? PROVIDER_REPO
      : null
  )
  vi.mocked(resolveGitHubApiRepositoryCandidates).mockImplementation(async (path, connectionId) =>
    ownsProvider(path, connectionId)
      ? { candidates: [PROVIDER_REPO], headRepo: PROVIDER_REPO }
      : { candidates: [], headRepo: null }
  )
  lookup.mockImplementation(async (path, branch, number, connectionId, fallback, options) => {
    if (
      !ownsProvider(path, connectionId) ||
      branch !== '' ||
      number !== NUMBER ||
      fallback !== null ||
      options?.linkedPRUrl !== URL
    ) {
      throw new Error('Fixture received a PR lookup outside the saved owner and repository scope')
    }
    return outcome
  })
  bodyRead.mockImplementation(async (path, number, repo, connectionId) =>
    ownsProvider(path, connectionId) &&
    number === NUMBER &&
    repo?.host === PROVIDER_REPO.host &&
    repo.owner === PROVIDER_REPO.owner &&
    repo.repo === PROVIDER_REPO.repo
      ? body
      : null
  )
  return {
    lookup,
    bodyRead,
    reply(next: PRRefreshOutcome) {
      outcome = next
    }
  }
}

async function file(service: IssuesService, title: string, target = QUIRKY_TARGET) {
  const result = await service.create({ target, kind: 'task', title }, HUMAN)
  if (result.kind !== 'created') {
    throw new Error('Expected a new fixture issue')
  }
  return { id: result.issue.id, target }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date('2026-12-11T12:00:00Z'))
  vi.mocked(prRefreshRateLimitPausedUntil).mockResolvedValue(null)
})

afterEach(() => {
  for (const stop of pollStops.splice(0)) {
    stop()
  }
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const db of openedStores.splice(0)) {
    db.close()
  }
  for (const directory of scratchDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('dormant Issues reconciliation on the execution host', () => {
  it('closes only the rightful owner’s linked issue after a confirmed merge without a renderer', async () => {
    const owner = openOwner(scratchProfile())
    const foreign = openOwner(scratchProfile(), false)
    const issue = await file(owner.service, 'Dormant work in progress')
    const twin = await file(foreign.service, 'Independent issue with the same display ID')
    const unlinked = await file(owner.service, 'No reference or work link to this PR')
    const outside = await file(owner.service, 'Named by the PR but outside the workstream', OUTSIDE)
    const folder = await file(owner.service, 'Named by the PR but in a folder workspace', FOLDER)
    expect(twin.id).toBe(issue.id)
    await owner.service.update({ ...issue, status: 'in_progress' }, HUMAN)
    const unaffected = [
      [foreign, twin],
      [owner, unlinked],
      [owner, outside],
      [owner, folder]
    ] as const
    const original = await Promise.all(unaffected.map(([host, ref]) => host.service.get(ref)))
    const foreignRevision = foreign.db.revision()
    const pr = provider(`Fixes ${issue.id}\n\nFixes ${outside.id}\n\nFixes ${folder.id}`)

    owner.start()
    foreign.start()
    await vi.advanceTimersByTimeAsync(FIRST_POLL_MS)
    expect(prRefreshRateLimitPausedUntil).toHaveBeenCalledTimes(1)
    const linked = await owner.service.get(issue)
    expect(linked.issue).toMatchObject({
      status: 'in_progress',
      linkedWork: [{ kind: 'pr', url: URL, state: 'open', via: 'body' }]
    })
    expect(pr.lookup).toHaveBeenCalledExactlyOnceWith(
      RIGHTFUL_REPO.path,
      '',
      NUMBER,
      RIGHTFUL_REPO.connectionId,
      null,
      expect.objectContaining({ linkedPRUrl: URL, currentHeadOid: HEAD })
    )
    expect(pr.bodyRead).toHaveBeenCalledExactlyOnceWith(
      RIGHTFUL_REPO.path,
      NUMBER,
      PROVIDER_REPO,
      RIGHTFUL_REPO.connectionId,
      expect.anything()
    )

    const linkedRevision = owner.db.revision()
    const blocked: [string, PRRefreshOutcome][] = [
      [
        'same number, different review host',
        found({ url: 'https://other.example/fixture/quirky/pull/812' })
      ],
      [
        'same number, different repository',
        found({ url: 'https://reviews.example/fixture/other/pull/812' })
      ],
      ['no resolved PR', { kind: 'no-pr', fetchedAt: Date.now() }],
      [
        'upstream unavailable',
        {
          kind: 'upstream-error',
          errorType: 'network',
          message: 'Fixture offline',
          fetchedAt: Date.now()
        }
      ],
      ['stale head with no containment proof', found({ headSha: STALE_HEAD })],
      ['proven divergence', found({ headSha: STALE_HEAD, headDivergedFromMergedPRAtOid: HEAD })]
    ]
    for (const [reason, outcome] of blocked) {
      pr.reply(outcome)
      const calls = pr.lookup.mock.calls.length
      await vi.advanceTimersByTimeAsync(NEXT_POLL_MS)
      expect(pr.lookup, reason).toHaveBeenCalledTimes(calls + 1)
      expect(await owner.service.get(issue), reason).toEqual(linked)
      expect(owner.db.revision(), reason).toBe(linkedRevision)
    }
    expect(pr.bodyRead).toHaveBeenCalledTimes(1)

    pr.reply(found({ state: 'closed' }))
    await vi.advanceTimersByTimeAsync(NEXT_POLL_MS)
    const closed = await owner.service.get(issue)
    expect(closed.issue).toMatchObject({
      status: 'in_progress',
      projectKey: linked.issue.projectKey,
      linkedWork: [{ url: URL, state: 'closed' }]
    })
    expect(closed.activity.filter((event) => event.type === 'status')).toEqual(
      linked.activity.filter((event) => event.type === 'status')
    )

    pr.reply(found())
    await vi.advanceTimersByTimeAsync(NEXT_POLL_MS)
    const merged = await owner.service.get(issue)
    expect(merged.issue).toMatchObject({
      status: 'done',
      projectKey: linked.issue.projectKey,
      linkedWork: [{ url: URL, state: 'merged', via: 'body' }]
    })
    expect(
      merged.activity.filter((event) => event.type === 'status' && event.to?.status === 'done')
    ).toHaveLength(1)
    expect(await Promise.all(unaffected.map(([host, ref]) => host.service.get(ref)))).toEqual(
      original
    )
    expect(foreign.db.revision()).toBe(foreignRevision)
    expect(prRefreshRateLimitPausedUntil).toHaveBeenCalledTimes(1 + blocked.length + 2)
    expect(pr.lookup).toHaveBeenCalledTimes(1 + blocked.length + 2)
    expect(pr.bodyRead).toHaveBeenCalledTimes(2)
  })

  it('finishes a persisted close after reopening the store and never closes it twice', async () => {
    const directory = scratchProfile()
    const owner = openOwner(directory)
    const issue = await file(owner.service, 'Finish the merge after an interrupted link write')
    const pr = provider(`Fixes ${issue.id}`)
    const stop = owner.start()
    await vi.advanceTimersByTimeAsync(FIRST_POLL_MS)

    pr.reply(found())
    // Status and link are separate transactions: interrupt only the second one.
    const link = vi
      .spyOn(owner.service, 'link')
      .mockRejectedValueOnce(new Error('Fixture interruption'))
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    await vi.advanceTimersByTimeAsync(NEXT_POLL_MS)
    expect(errors).toHaveBeenCalledExactlyOnceWith(
      '[issues] pull request linking failed',
      expect.objectContaining({
        errors: [expect.objectContaining({ message: 'Fixture interruption' })]
      })
    )
    errors.mockRestore()
    link.mockRestore()
    const interrupted = await owner.service.get(issue)
    expect(interrupted.issue).toMatchObject({
      status: 'done',
      linkedWork: [{ url: URL, state: 'open' }]
    })
    const closes = interrupted.activity.filter(
      (event) => event.type === 'status' && event.to?.status === 'done'
    )
    expect(closes).toHaveLength(1)
    const interruptedRevision = owner.db.revision()
    stop()
    owner.db.close()

    const restarted = openOwner(directory)
    expect(await restarted.service.get(issue)).toEqual(interrupted)
    restarted.start()
    await vi.advanceTimersByTimeAsync(FIRST_POLL_MS)
    const recovered = await restarted.service.get(issue)
    expect(recovered.issue).toMatchObject({
      status: 'done',
      projectKey: interrupted.issue.projectKey,
      revision: interrupted.issue.revision,
      linkedWork: [{ url: URL, state: 'merged' }]
    })
    expect(
      recovered.activity.filter((event) => event.type === 'status' && event.to?.status === 'done')
    ).toEqual(closes)
    const recoveredRevision = restarted.db.revision()
    expect(recoveredRevision).toBe(interruptedRevision + 1)
    await vi.advanceTimersByTimeAsync(NEXT_POLL_MS)
    expect(await restarted.service.get(issue)).toEqual(recovered)
    expect(restarted.db.revision()).toBe(recoveredRevision)
  })
})
