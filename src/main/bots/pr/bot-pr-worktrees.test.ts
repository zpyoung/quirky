import { describe, expect, it } from 'vitest'
import { getGitHubPRCacheKeyCandidates } from '../../../shared/github/github-cache-key'
import type { GitHubPRRefreshCandidate } from '../../../shared/github/pull-request-refresh-types'
import type { PRInfo } from '../../../shared/github/pull-request-types'
import type { Worktree } from '../../../shared/worktree/types'
import { BotPRWatchFeeder } from './bot-pr-watch'
import { botPRWorktrees, type BotPRRepo } from './bot-pr-worktrees'

const NOW = 1_765_000_000_000
const APP: BotPRRepo = { id: 'repo-app', path: '/work/app', kind: 'git', connectionId: null }
const FOLDER: BotPRRepo = { id: 'repo-notes', path: '/work/notes', kind: 'folder' }
const SSH: BotPRRepo = { id: 'repo-ssh', path: '/srv/app', kind: 'git', connectionId: 'conn-1' }
const RUNTIME: BotPRRepo = {
  id: 'repo-runtime',
  path: '/srv/api',
  kind: 'git',
  executionHostId: 'runtime:box'
}
const GROUP: BotPRRepo = { id: 'folder-workspace:group-1', path: '/work/group', kind: 'git' }
const REPOS = [APP, FOLDER, SSH, RUNTIME, GROUP]

function worktree(id: string, overrides: Partial<Worktree> = {}): Worktree {
  return {
    id,
    repoId: APP.id,
    path: `/work/app-${id}`,
    head: 'a'.repeat(40),
    branch: `refs/heads/${id}`,
    isBare: false,
    isMainWorktree: false,
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    comment: '',
    isUnread: false,
    isPinned: false,
    displayName: id,
    sortOrder: 0,
    lastActivityAt: NOW,
    ...overrides
  }
}

function cachedPR(number: number): PRInfo {
  return {
    number,
    title: `PR ${number}`,
    state: 'open',
    url: `https://github.com/acme/app/pull/${number}`,
    checksStatus: 'failure',
    updatedAt: '',
    mergeable: 'MERGEABLE',
    authorLogin: 'me'
  }
}

const KEPT = worktree('fix-login')
const EXCLUDED: Worktree[] = [
  worktree('archived', { isArchived: true }),
  worktree('bare', { isBare: true }),
  worktree('detached', { branch: '' }),
  worktree('remote-host', { hostId: 'ssh:box' }),
  worktree('folder', { repoId: FOLDER.id }),
  worktree('ssh-repo', { repoId: SSH.id }),
  worktree('runtime-repo', { repoId: RUNTIME.id }),
  worktree('project-group', { repoId: GROUP.id }),
  worktree('unregistered', { repoId: 'repo-gone' })
]

describe('the worktrees the PR channel watches (SC-3)', () => {
  it('keeps a local git worktree with a branch, with its cached PR and cache key', () => {
    const cacheKey = getGitHubPRCacheKeyCandidates(APP, 'fix-login')[0]
    const [kept] = botPRWorktrees([KEPT], REPOS, { [cacheKey]: { data: cachedPR(812) } })
    expect(kept).toEqual({
      id: 'fix-login',
      repoId: APP.id,
      path: '/work/app-fix-login',
      branch: 'fix-login',
      isMainWorktree: false,
      lastActivityAt: NOW,
      linkedPRNumber: null,
      cachedPR: {
        number: 812,
        state: 'open',
        url: 'https://github.com/acme/app/pull/812',
        authorLogin: 'me'
      },
      cacheKey
    })
  })

  it.each(EXCLUDED.map((excluded) => [excluded.id, excluded] as const))(
    'leaves out the %s worktree',
    (_id, excluded) => {
      expect(botPRWorktrees([excluded], REPOS, null)).toEqual([])
    }
  )

  it('feeds only the local git worktree when every kind is on the host', async () => {
    const queued: GitHubPRRefreshCandidate[] = []
    const feeder = new BotPRWatchFeeder({
      hasWatchingBot: () => true,
      worktrees: async () => botPRWorktrees([KEPT, ...EXCLUDED], REPOS, null),
      repos: () => REPOS,
      viewerLogin: async () => 'me',
      enqueue: (candidate) => queued.push(candidate),
      now: () => NOW
    })
    expect(await feeder.tick()).toBe(1)
    expect(queued.map(({ worktreeId }) => worktreeId)).toEqual(['fix-login'])
  })
})
