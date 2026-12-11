import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readFile, stat } from 'node:fs/promises'
import { GITHUB_CLI_DRAFT_IMAGE_UPDATE_REQUIRED } from './client/create/stage-draft-images'

const {
  ghExecFileAsyncMock,
  getOwnerRepoMock,
  getOwnerRepoForRemoteMock,
  getEnterpriseGitHubRepoSlugMock,
  extractExecErrorMock,
  acquireMock,
  releaseMock
} = vi.hoisted(() => ({
  ghExecFileAsyncMock: vi.fn(),
  getOwnerRepoMock: vi.fn(),
  getOwnerRepoForRemoteMock: vi.fn(),
  getEnterpriseGitHubRepoSlugMock: vi.fn(),
  extractExecErrorMock: vi.fn((error: unknown) => {
    const value = error as { stderr?: string; stdout?: string; message?: string }
    return {
      stderr: value?.stderr ?? value?.message ?? '',
      stdout: value?.stdout ?? ''
    }
  }),
  acquireMock: vi.fn(),
  releaseMock: vi.fn()
}))

vi.mock('./gh-utils', () => ({
  execFileAsync: vi.fn(),
  ghExecFileAsync: ghExecFileAsyncMock,
  getOwnerRepo: getOwnerRepoMock,
  getIssueOwnerRepo: vi.fn(),
  getOwnerRepoForRemote: getOwnerRepoForRemoteMock,
  githubRepoContext: vi.fn((repoPath: string, connectionId?: string | null) => ({
    repoPath,
    connectionId: connectionId ?? null
  })),
  ghRepoExecOptions: vi.fn((context: { repoPath: string; connectionId?: string | null }) =>
    context.connectionId ? {} : { cwd: context.repoPath }
  ),
  gitExecFileAsync: vi.fn(),
  extractExecError: extractExecErrorMock,
  parseGitHubOwnerRepo: vi.fn(),
  acquire: acquireMock,
  release: releaseMock,
  _resetOwnerRepoCache: vi.fn()
}))

vi.mock('../git/runner', () => ({
  gitExecFileAsync: vi.fn()
}))

vi.mock('./github-enterprise-repository', () => ({
  getEnterpriseGitHubRepoSlug: getEnterpriseGitHubRepoSlugMock,
  isGitHubHostAuthenticated: vi.fn().mockResolvedValue(true)
}))

import { createGitHubPullRequest } from './client/create/create-github-pull-request'

import { _resetOriginGitHubApiRepositoryCache } from './github-api-repository'

// The origin-repository cache is module-level state; reset it so slugs
// resolved by one test cannot leak into the next.
beforeEach(() => {
  _resetOriginGitHubApiRepositoryCache()
})

const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const DRAFT_IMAGE = `![Screenshot](data:image/png;base64,${PNG})`

describe('createGitHubPullRequest', () => {
  beforeEach(() => {
    ghExecFileAsyncMock.mockReset()
    getOwnerRepoMock.mockReset()
    getOwnerRepoForRemoteMock.mockReset()
    // Why: createGitHubPullRequest resolves its target via the explicit origin
    // remote (getOwnerRepo became upstream-first in #7331). Delegate the origin
    // probe to getOwnerRepoMock so existing tests keep defining it there.
    getOwnerRepoForRemoteMock.mockImplementation(
      async (repoPath: string, remoteName: string, connectionId?: string | null, opts = {}) =>
        remoteName === 'origin' ? getOwnerRepoMock(repoPath, connectionId, opts) : null
    )
    getEnterpriseGitHubRepoSlugMock.mockReset()
    getEnterpriseGitHubRepoSlugMock.mockResolvedValue(null)
    extractExecErrorMock.mockClear()
    acquireMock.mockReset()
    releaseMock.mockReset()
    acquireMock.mockResolvedValue(undefined)
  })

  it('publishes only the staged pasted image and keeps fenced examples verbatim', async () => {
    getOwnerRepoMock.mockResolvedValueOnce({ owner: 'acme', repo: 'widgets' })
    const code = `\`\`\`md\n${DRAFT_IMAGE}\n\`\`\``
    let attachmentPath: string | undefined
    ghExecFileAsyncMock.mockImplementationOnce(async (args: string[]) => {
      attachmentPath = args[args.indexOf('--attach') + 1]
      const bodyPath = args[args.indexOf('--body-file') + 1]
      expect(args.filter((arg) => arg === '--attach')).toHaveLength(1)
      expect(args).not.toContain(PNG)
      expect(await readFile(attachmentPath)).toEqual(Buffer.from(PNG, 'base64'))
      expect(await readFile(bodyPath, 'utf8')).toBe(
        `Before\n\n![Screenshot](<${attachmentPath}>)\n\n${code}`
      )
      expect((await stat(attachmentPath)).mode & 0o077).toBe(0)
      return { stdout: 'https://github.com/acme/widgets/pull/42' }
    })
    await expect(
      createGitHubPullRequest(
        '/repo-root',
        {
          provider: 'github',
          base: 'main',
          head: 'topic',
          title: 'Screenshot',
          body: `Before\n\n${DRAFT_IMAGE}\n\n${code}`,
          draft: true
        },
        'local'
      )
    ).resolves.toMatchObject({ ok: true, number: 42 })
    expect(attachmentPath).toBeDefined()
    if (attachmentPath) {
      await expect(stat(attachmentPath)).rejects.toMatchObject({ code: 'ENOENT' })
    }
  })

  it('refuses old gh instead of retrying the publish without its images', async () => {
    getOwnerRepoMock.mockResolvedValueOnce({ owner: 'acme', repo: 'widgets' })
    ghExecFileAsyncMock.mockRejectedValueOnce(
      Object.assign(new Error('gh failed'), { stderr: 'unknown flag: --attach' })
    )
    await expect(
      createGitHubPullRequest(
        '/repo-root',
        {
          provider: 'github',
          base: 'main',
          head: 'topic',
          title: 'Screenshot',
          body: DRAFT_IMAGE,
          draft: true
        },
        'local'
      )
    ).resolves.toEqual({
      ok: false,
      code: 'validation',
      error: GITHUB_CLI_DRAFT_IMAGE_UPDATE_REQUIRED
    })
    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['non-image bytes', '![Screenshot](data:image/png;base64,Ym9keQ==)'],
    [
      'aggregate limit',
      Array.from(
        { length: 2 },
        () => `![Screenshot](data:image/png;base64,${'A'.repeat(380_000)})`
      ).join('\n\n')
    ],
    ['attachment count', Array.from({ length: 5 }, () => DRAFT_IMAGE).join('\n\n')]
  ])('refuses %s before invoking gh', async (_label, body) => {
    getOwnerRepoMock.mockResolvedValueOnce({ owner: 'acme', repo: 'widgets' })
    await expect(
      createGitHubPullRequest(
        '/repo-root',
        {
          provider: 'github',
          base: 'main',
          head: 'topic',
          title: 'Screenshot',
          body,
          draft: true
        },
        'local'
      )
    ).resolves.toMatchObject({ ok: false, code: 'validation' })
    expect(ghExecFileAsyncMock).not.toHaveBeenCalled()
  })

  it('creates a GitHub pull request with normalized refs and a body file', async () => {
    getOwnerRepoMock.mockResolvedValueOnce({ owner: 'acme', repo: 'widgets' })
    ghExecFileAsyncMock.mockResolvedValueOnce({
      stdout: JSON.stringify({
        number: 42,
        url: 'https://github.com/acme/widgets/pull/42'
      })
    })

    await expect(
      createGitHubPullRequest(
        '/repo-root',
        {
          provider: 'github',
          base: 'origin/main',
          head: 'refs/heads/feature/create-pr',
          title: '  Create PR UI  ',
          body: 'Body text',
          draft: true
        },
        'local'
      )
    ).resolves.toEqual({
      ok: true,
      number: 42,
      url: 'https://github.com/acme/widgets/pull/42'
    })

    const [args, options] = ghExecFileAsyncMock.mock.calls[0]
    expect(args).toEqual(
      expect.arrayContaining([
        'pr',
        'create',
        '--repo',
        'acme/widgets',
        '--base',
        'main',
        '--head',
        'feature/create-pr',
        '--title',
        'Create PR UI',
        '--draft'
      ])
    )
    expect(args[args.indexOf('--body-file') + 1]).toMatch(/body\.md$/)
    expect(options).toMatchObject({
      cwd: '/repo-root',
      timeout: 60_000,
      idempotent: false
    })
    expect(acquireMock).toHaveBeenCalledOnce()
    expect(releaseMock).toHaveBeenCalledOnce()
  })

  it('targets the origin fork (not the upstream parent) on a fork checkout (#7331)', async () => {
    // Fork checkout: origin is the personal fork, upstream is the parent. The
    // head branch is unqualified and lives on the fork, so `gh pr create` must
    // run with --repo <fork> even though PR reads prefer upstream since #7331.
    getOwnerRepoForRemoteMock.mockImplementation(async (_repoPath: string, remoteName: string) =>
      remoteName === 'origin'
        ? { owner: 'fsdwen', repo: 'quirky' }
        : { owner: 'stablyai', repo: 'quirky' }
    )
    ghExecFileAsyncMock.mockResolvedValueOnce({
      stdout: JSON.stringify({
        number: 5,
        url: 'https://github.com/fsdwen/quirky/pull/5'
      })
    })

    await expect(
      createGitHubPullRequest(
        '/repo-root',
        {
          provider: 'github',
          base: 'main',
          head: 'my-branch',
          title: 'Fork PR'
        },
        'local'
      )
    ).resolves.toEqual({
      ok: true,
      number: 5,
      url: 'https://github.com/fsdwen/quirky/pull/5'
    })

    const [args] = ghExecFileAsyncMock.mock.calls[0]
    expect(args[args.indexOf('--repo') + 1]).toBe('fsdwen/quirky')
    expect(args[args.indexOf('--head') + 1]).toBe('my-branch')
  })

  it('routes --repo to the Enterprise server via options.host for a GHES remote (#8312)', async () => {
    // github.com-only slug parsing misses GHES, so creation comes from the
    // enterprise resolver, which carries the host.
    getOwnerRepoMock.mockResolvedValueOnce(null)
    getEnterpriseGitHubRepoSlugMock.mockResolvedValueOnce({
      owner: 'team',
      repo: 'quirky',
      host: 'github.acme-corp.com'
    })
    // gh prints the PR URL (not JSON); the GHES host must still parse directly.
    ghExecFileAsyncMock.mockResolvedValueOnce({
      stdout: 'https://github.acme-corp.com/team/quirky/pull/7\n'
    })

    await expect(
      createGitHubPullRequest(
        '/repo-root',
        {
          provider: 'github',
          base: 'main',
          head: 'feature/create-pr',
          title: 'GHES PR'
        },
        'local'
      )
    ).resolves.toEqual({
      ok: true,
      number: 7,
      url: 'https://github.acme-corp.com/team/quirky/pull/7'
    })

    const [args, options] = ghExecFileAsyncMock.mock.calls[0]
    // The runner host-qualifies argv at spawn time from options.host, so the
    // mocked call sees a bare owner/repo plus the host in exec options.
    expect(args[args.indexOf('--repo') + 1]).toBe('team/quirky')
    expect(options).toMatchObject({ host: 'github.acme-corp.com' })
  })

  it('routes the GHES existing-PR fallback lookup through options.host (#8312)', async () => {
    getOwnerRepoMock.mockResolvedValue(null)
    getEnterpriseGitHubRepoSlugMock.mockResolvedValue({
      owner: 'team',
      repo: 'quirky',
      host: 'github.acme-corp.com'
    })
    // Create reports "already exists", forcing the pr-list fallback.
    ghExecFileAsyncMock
      .mockRejectedValueOnce(
        Object.assign(new Error('exists'), {
          stderr: 'a pull request for branch "feature/create-pr" already exists',
          stdout: ''
        })
      )
      .mockResolvedValueOnce({
        stdout: JSON.stringify([
          { number: 9, url: 'https://github.acme-corp.com/team/quirky/pull/9' }
        ])
      })

    await expect(
      createGitHubPullRequest(
        '/repo-root',
        {
          provider: 'github',
          base: 'main',
          head: 'feature/create-pr',
          title: 'GHES PR'
        },
        'local'
      )
    ).resolves.toMatchObject({
      ok: false,
      code: 'already_exists',
      existingReview: { number: 9, url: 'https://github.acme-corp.com/team/quirky/pull/9' }
    })

    const [listArgs, listOptions] = ghExecFileAsyncMock.mock.calls[1]
    expect(listArgs).toEqual(expect.arrayContaining(['pr', 'list']))
    expect(listArgs[listArgs.indexOf('--repo') + 1]).toBe('team/quirky')
    expect(listOptions).toMatchObject({ host: 'github.acme-corp.com' })
  })

  it('runs local WSL project pull request creation through the selected distro', async () => {
    getOwnerRepoMock.mockResolvedValueOnce({ owner: 'acme', repo: 'widgets' })
    ghExecFileAsyncMock.mockResolvedValueOnce({
      stdout: JSON.stringify({
        number: 43,
        url: 'https://github.com/acme/widgets/pull/43'
      })
    })

    await expect(
      createGitHubPullRequest(
        '/repo-root',
        {
          provider: 'github',
          base: 'main',
          head: 'feature/wsl-create-pr',
          title: 'WSL Create PR'
        },
        'local',
        { localGitExecOptions: { wslDistro: 'Ubuntu' } }
      )
    ).resolves.toEqual({
      ok: true,
      number: 43,
      url: 'https://github.com/acme/widgets/pull/43'
    })

    const [, options] = ghExecFileAsyncMock.mock.calls[0]
    expect(options).toMatchObject({
      cwd: '/repo-root',
      wslDistro: 'Ubuntu',
      timeout: 60_000,
      idempotent: false
    })
  })

  it('creates SSH-backed pull requests without using the remote path as a local cwd', async () => {
    getOwnerRepoMock.mockResolvedValueOnce({ owner: 'acme', repo: 'widgets' })
    ghExecFileAsyncMock.mockResolvedValueOnce({
      stdout: JSON.stringify({
        number: 45,
        url: 'https://github.com/acme/widgets/pull/45'
      })
    })

    await expect(
      createGitHubPullRequest(
        '/remote/repo-root',
        {
          provider: 'github',
          base: 'main',
          head: 'feature/ssh-create-pr',
          title: 'SSH Create PR'
        },
        'ssh:ssh-1'
      )
    ).resolves.toEqual({
      ok: true,
      number: 45,
      url: 'https://github.com/acme/widgets/pull/45'
    })

    expect(getOwnerRepoForRemoteMock).toHaveBeenCalledWith(
      '/remote/repo-root',
      'origin',
      'ssh-1',
      {}
    )
    const [args, options] = ghExecFileAsyncMock.mock.calls[0]
    expect(args).toEqual(
      expect.arrayContaining([
        'pr',
        'create',
        '--repo',
        'acme/widgets',
        '--base',
        'main',
        '--head',
        'feature/ssh-create-pr'
      ])
    )
    expect(options).toMatchObject({
      timeout: 60_000,
      idempotent: false
    })
    expect(options).not.toHaveProperty('cwd')
  })

  it('falls back to parsing the PR URL for older gh output', async () => {
    getOwnerRepoMock.mockResolvedValueOnce({ owner: 'acme', repo: 'widgets' })
    ghExecFileAsyncMock.mockResolvedValueOnce({
      stdout: 'https://github.com/acme/widgets/pull/43\n'
    })

    await expect(
      createGitHubPullRequest(
        '/repo-root',
        {
          provider: 'github',
          base: 'main',
          head: 'feature/url-output',
          title: 'URL output'
        },
        'local'
      )
    ).resolves.toEqual({
      ok: true,
      number: 43,
      url: 'https://github.com/acme/widgets/pull/43'
    })
  })

  it('returns the existing PR when gh reports an already-open pull request', async () => {
    getOwnerRepoMock.mockResolvedValueOnce({ owner: 'acme', repo: 'widgets' })
    ghExecFileAsyncMock
      .mockRejectedValueOnce({ stderr: 'a pull request already exists for feature/existing' })
      .mockResolvedValueOnce({
        stdout: JSON.stringify([
          {
            number: 44,
            url: 'https://github.com/acme/widgets/pull/44'
          }
        ])
      })

    await expect(
      createGitHubPullRequest(
        '/repo-root',
        {
          provider: 'github',
          base: 'main',
          head: 'refs/remotes/origin/feature/existing',
          title: 'Existing'
        },
        'local'
      )
    ).resolves.toEqual({
      ok: false,
      code: 'already_exists',
      error: 'A pull request already exists for this branch.',
      existingReview: {
        number: 44,
        url: 'https://github.com/acme/widgets/pull/44'
      }
    })

    expect(ghExecFileAsyncMock.mock.calls[1]).toEqual([
      [
        'pr',
        'list',
        '--repo',
        'acme/widgets',
        '--head',
        'feature/existing',
        '--base',
        'main',
        '--state',
        'open',
        '--limit',
        '2',
        '--json',
        'number,url'
      ],
      // Why: dotcom slugs resolve with host:'github.com' so creation stays
      // pinned against a process-level GH_HOST.
      { cwd: '/repo-root', host: 'github.com' }
    ])
  })

  it('validates base, head, and title before invoking gh', async () => {
    getOwnerRepoMock.mockResolvedValueOnce({ owner: 'acme', repo: 'widgets' })

    await expect(
      createGitHubPullRequest(
        '/repo-root',
        {
          provider: 'github',
          base: 'refs/heads/feature',
          head: 'feature',
          title: 'Feature'
        },
        'local'
      )
    ).resolves.toEqual({
      ok: false,
      code: 'validation',
      error: 'Create PR failed: choose a different base branch before creating a pull request.'
    })

    expect(ghExecFileAsyncMock).not.toHaveBeenCalled()
    expect(acquireMock).not.toHaveBeenCalled()
  })
})
