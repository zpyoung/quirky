import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readFile } from 'node:fs/promises'
import type * as GithubApiRepositoryModule from './github-api-repository'
import type * as GithubEnterpriseRepositoryModule from './github-enterprise-repository'
import type * as GhUtils from './gh-utils'

const {
  ghExecFileAsyncMock,
  getIssueOwnerRepoMock,
  resolveIssueSourceMock,
  acquireMock,
  releaseMock
} = vi.hoisted(() => ({
  ghExecFileAsyncMock: vi.fn(),
  getIssueOwnerRepoMock: vi.fn(),
  resolveIssueSourceMock: vi.fn(),
  acquireMock: vi.fn(),
  releaseMock: vi.fn()
}))

vi.mock('./gh-utils', async () => {
  const actual = await vi.importActual<typeof GhUtils>('./gh-utils')
  return {
    ...actual,
    ghExecFileAsync: ghExecFileAsyncMock,
    getIssueOwnerRepo: getIssueOwnerRepoMock,
    resolveIssueSource: resolveIssueSourceMock,
    acquire: acquireMock,
    release: releaseMock
  }
})

vi.mock('./github-enterprise-repository', async (importOriginal) => ({
  ...(await importOriginal<typeof GithubEnterpriseRepositoryModule>()),
  isGitHubHostAuthenticated: vi.fn().mockResolvedValue(true)
}))

vi.mock('./github-api-repository', async (importOriginal) => {
  const actual = await importOriginal<typeof GithubApiRepositoryModule>()
  const withDotComHost = <T extends { host?: string } | null | undefined>(repo: T) =>
    repo ? { host: 'github.com' as const, ...repo } : repo
  return {
    ...actual,
    // Why: these suites drive source resolution through the legacy gh-utils
    // mocks; bridge the hosted seams onto the same mocks and pin github.com so
    // host-less fixtures still pass resolveGitHubApiRepository's host gate.
    getIssueGitHubApiRepository: async (
      repoPath: string,
      connectionId?: string | null,
      localGitOptions?: unknown
    ) => withDotComHost(await getIssueOwnerRepoMock(repoPath, connectionId, localGitOptions)),
    resolveIssueGitHubApiRepositorySource: async (
      repoPath: string,
      preference: unknown,
      connectionId?: string | null,
      localGitOptions?: unknown
    ) => {
      const result = await resolveIssueSourceMock(
        repoPath,
        preference,
        connectionId,
        localGitOptions
      )
      return {
        ...result,
        source: withDotComHost(result?.source)
      }
    }
  }
})

import { getIssue, listIssues } from './issues'
import { createIssue } from './issue-create'
import { updateIssue } from './issue-update'
import { addIssueComment } from './issue-comment'

import { _resetOriginGitHubApiRepositoryCache } from './github-api-repository'

// The origin-repository cache is module-level state; reset it so slugs
// resolved by one test cannot leak into the next.
beforeEach(() => {
  _resetOriginGitHubApiRepositoryCache()
})

describe('issue source operations', () => {
  beforeEach(() => {
    ghExecFileAsyncMock.mockReset()
    getIssueOwnerRepoMock.mockReset()
    resolveIssueSourceMock.mockReset()
    acquireMock.mockReset()
    releaseMock.mockReset()
    acquireMock.mockResolvedValue(undefined)
    // Why: preference-aware paths call resolveIssueSource instead of
    // getIssueOwnerRepo. Route through the same mock so existing tests that
    // set up getIssueOwnerRepoMock continue to work.
    resolveIssueSourceMock.mockImplementation(async () => ({
      source: await getIssueOwnerRepoMock(),
      fellBack: false
    }))
  })

  it('gets a single issue from the issue owner/repo', async () => {
    getIssueOwnerRepoMock.mockResolvedValueOnce({ owner: 'stablyai', repo: 'quirky' })
    ghExecFileAsyncMock.mockResolvedValueOnce({
      stdout: JSON.stringify({
        number: 923,
        title: 'Use upstream issues',
        state: 'open',
        html_url: 'https://github.com/stablyai/quirky/issues/923',
        labels: [],
        body: 'The issue body'
      })
    })

    await expect(getIssue('/repo-root', 923)).resolves.toMatchObject({
      number: 923,
      description: 'The issue body'
    })
    expect(ghExecFileAsyncMock).toHaveBeenCalledWith(
      ['api', '--cache', '300s', 'repos/stablyai/quirky/issues/923'],
      { cwd: '/repo-root', host: 'github.com' }
    )
  })

  it('routes PR conversation comments to the supplied Enterprise host', async () => {
    ghExecFileAsyncMock.mockResolvedValueOnce({
      stdout: JSON.stringify({
        id: 9,
        node_id: 'IC_enterprise_9',
        user: { login: 'octo', avatar_url: '', type: 'User' },
        body: 'Enterprise comment',
        created_at: '2026-07-16T00:00:00.000Z',
        html_url: 'https://github.acme-corp.com/team/quirky/pull/7#issuecomment-9'
      })
    })

    await expect(
      addIssueComment('/remote/repo', 7, 'Enterprise comment', 'ssh-1', {
        owner: 'team',
        repo: 'quirky',
        host: 'github.acme-corp.com'
      })
    ).resolves.toMatchObject({
      ok: true,
      comment: { reactionSubjectId: 'IC_enterprise_9' }
    })

    expect(ghExecFileAsyncMock).toHaveBeenCalledWith(
      ['api', '-X', 'POST', 'repos/team/quirky/issues/7/comments', '--input', '-'],
      expect.objectContaining({
        host: 'github.acme-corp.com',
        stdin: JSON.stringify({ body: 'Enterprise comment' })
      })
    )
  })

  it('lists issues from the issue owner/repo', async () => {
    getIssueOwnerRepoMock.mockResolvedValueOnce({ owner: 'stablyai', repo: 'quirky' })
    ghExecFileAsyncMock.mockResolvedValueOnce({ stdout: '[]' })

    await expect(listIssues('/repo-root', 5)).resolves.toEqual({ items: [] })

    expect(ghExecFileAsyncMock).toHaveBeenCalledWith(
      [
        'api',
        '--cache',
        '120s',
        'repos/stablyai/quirky/issues?per_page=5&state=open&sort=updated&direction=desc'
      ],
      { cwd: '/repo-root', host: 'github.com' }
    )
  })

  it('surfaces a classified permission_denied error instead of collapsing to empty', async () => {
    // Why: parent design doc §3 — a 403 on a private upstream must not
    // masquerade as "No issues". The envelope carries an error the UI can
    // render as a banner with retry, not a silent empty list.
    getIssueOwnerRepoMock.mockResolvedValueOnce({ owner: 'stablyai', repo: 'quirky' })
    ghExecFileAsyncMock.mockRejectedValueOnce(
      new Error('HTTP 403: Resource not accessible by integration')
    )

    const result = await listIssues('/repo-root', 5)

    expect(result.items).toEqual([])
    expect(result.error?.type).toBe('permission_denied')
  })

  it('creates issues in the issue owner/repo', async () => {
    getIssueOwnerRepoMock.mockResolvedValueOnce({ owner: 'stablyai', repo: 'quirky' })
    ghExecFileAsyncMock.mockResolvedValueOnce({
      stdout: JSON.stringify({
        number: 924,
        html_url: 'https://github.com/stablyai/quirky/issues/924'
      })
    })

    await expect(createIssue('/repo-root', 'New issue', 'Body')).resolves.toEqual({
      ok: true,
      number: 924,
      url: 'https://github.com/stablyai/quirky/issues/924'
    })
    expect(ghExecFileAsyncMock).toHaveBeenCalledWith(
      ['api', '-X', 'POST', 'repos/stablyai/quirky/issues', '--input', '-'],
      {
        cwd: '/repo-root',
        host: 'github.com',
        stdin: JSON.stringify({ title: 'New issue', body: 'Body' })
      }
    )
  })

  it('creates issues with labels and assignees', async () => {
    getIssueOwnerRepoMock.mockResolvedValueOnce({ owner: 'stablyai', repo: 'quirky' })
    ghExecFileAsyncMock.mockResolvedValueOnce({
      stdout: JSON.stringify({
        number: 925,
        html_url: 'https://github.com/stablyai/quirky/issues/925'
      })
    })

    await expect(
      createIssue('/repo-root', 'New issue', 'Body', undefined, undefined, {
        labels: ['bug', 'frontend'],
        assignees: ['octo']
      })
    ).resolves.toEqual({
      ok: true,
      number: 925,
      url: 'https://github.com/stablyai/quirky/issues/925'
    })
    expect(ghExecFileAsyncMock).toHaveBeenCalledWith(
      ['api', '-X', 'POST', 'repos/stablyai/quirky/issues', '--input', '-'],
      {
        cwd: '/repo-root',
        host: 'github.com',
        stdin: JSON.stringify({
          title: 'New issue',
          body: 'Body',
          labels: ['bug', 'frontend'],
          assignees: ['octo']
        })
      }
    )
  })

  it('uploads pasted issue images with the selected repository and issue metadata intact', async () => {
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    getIssueOwnerRepoMock.mockResolvedValueOnce({ owner: 'fixture', repo: 'issues' })
    ghExecFileAsyncMock.mockImplementationOnce(async (args: string[]) => {
      const attachment = args[args.indexOf('--attach') + 1]
      expect(args.slice(0, 5)).toEqual([
        'issue',
        'create',
        '--repo',
        'github.com/fixture/issues',
        '--title=Pasted image'
      ])
      expect(args).toContain('--assignee=octo')
      expect(args).toContain('--label=images')
      expect(await readFile(attachment)).toEqual(Buffer.from(png, 'base64'))
      const body = await readFile(args[args.indexOf('--body-file') + 1], 'utf8')
      expect(body).toBe(`Context\n\n![Screenshot](<${attachment}>)`)
      return { stdout: 'https://github.com/fixture/issues/issues/17' }
    })
    await expect(
      createIssue(
        '/repo-root',
        'Pasted image',
        `Context\n\n![Screenshot](data:image/png;base64,${png})`,
        'origin',
        undefined,
        { labels: ['images'], assignees: ['octo'] }
      )
    ).resolves.toEqual({ ok: true, number: 17, url: 'https://github.com/fixture/issues/issues/17' })
    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(1)
  })

  it('recovers issue 7704 oversized inline-image creation', async () => {
    const imagePrefix = 'data:image/png;base64,'
    const body = imagePrefix + 'x'.repeat(133596 - imagePrefix.length)
    expect(body).toContain('data:image')
    expect(body).toHaveLength(133596)

    getIssueOwnerRepoMock.mockResolvedValueOnce({ owner: 'stablyai', repo: 'quirky' })
    ghExecFileAsyncMock
      .mockRejectedValueOnce(new Error('HTTP 422: body is too long (maximum is 65536 characters)'))
      .mockResolvedValueOnce({
        stdout: JSON.stringify({
          number: 926,
          html_url: 'https://github.com/stablyai/quirky/issues/926'
        })
      })
      .mockResolvedValueOnce({ stdout: '' })

    await expect(
      createIssue('/repo-root', 'Image issue', body, undefined, undefined, {
        labels: ['bug'],
        assignees: ['octo']
      })
    ).resolves.toEqual({
      ok: true,
      number: 926,
      url: 'https://github.com/stablyai/quirky/issues/926'
    })
    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      1,
      ['api', '-X', 'POST', 'repos/stablyai/quirky/issues', '--input', '-'],
      {
        cwd: '/repo-root',
        host: 'github.com',
        stdin: JSON.stringify({
          title: 'Image issue',
          body,
          labels: ['bug'],
          assignees: ['octo']
        })
      }
    )
    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      2,
      ['api', '-X', 'POST', 'repos/stablyai/quirky/issues', '--input', '-'],
      {
        cwd: '/repo-root',
        host: 'github.com',
        stdin: JSON.stringify({
          title: 'Image issue',
          body: '',
          labels: ['bug'],
          assignees: ['octo']
        })
      }
    )
    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      3,
      ['api', '-X', 'PATCH', 'repos/stablyai/quirky/issues/926', '--input', '-'],
      { cwd: '/repo-root', host: 'github.com', stdin: JSON.stringify({ body }) }
    )
  })

  it('recognizes the oversized-body response from structured gh stderr', async () => {
    getIssueOwnerRepoMock.mockResolvedValueOnce({ owner: 'stablyai', repo: 'quirky' })
    ghExecFileAsyncMock
      .mockRejectedValueOnce(
        Object.assign(new Error('Command failed: gh'), {
          stderr: 'gh: body is too long (maximum is 65536 characters) (HTTP 422)'
        })
      )
      .mockResolvedValueOnce({
        stdout: JSON.stringify({
          number: 929,
          html_url: 'https://github.com/stablyai/quirky/issues/929'
        })
      })
      .mockResolvedValueOnce({ stdout: '' })

    await expect(createIssue('/repo-root', 'Image issue', 'data:image')).resolves.toEqual({
      ok: true,
      number: 929,
      url: 'https://github.com/stablyai/quirky/issues/929'
    })
    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(3)
  })

  it('does not retry unrelated create failures', async () => {
    getIssueOwnerRepoMock.mockResolvedValueOnce({ owner: 'stablyai', repo: 'quirky' })
    ghExecFileAsyncMock.mockRejectedValueOnce(new Error('HTTP 422: assignees is invalid'))

    await expect(createIssue('/repo-root', 'Invalid issue', 'Body')).resolves.toEqual({
      ok: false,
      error: 'HTTP 422: assignees is invalid'
    })
    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(1)
  })

  it('stops when placeholder create fails during oversized-body recovery', async () => {
    const body = `data:image/png;base64,${'x'.repeat(100)}`
    getIssueOwnerRepoMock.mockResolvedValueOnce({ owner: 'stablyai', repo: 'quirky' })
    ghExecFileAsyncMock
      .mockRejectedValueOnce(new Error('body is too long (maximum is 65536 characters)'))
      .mockRejectedValueOnce(new Error('HTTP 500: create failed'))

    await expect(createIssue('/repo-root', 'Placeholder failure', body)).resolves.toEqual({
      ok: false,
      error: 'HTTP 500: create failed'
    })
    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(2)
  })

  it('preserves fields during oversized-body recovery', async () => {
    const localGitOptions = {}
    const body = `data:image/png;base64,${'x'.repeat(100)}`
    getIssueOwnerRepoMock.mockResolvedValueOnce({ owner: 'stablyai', repo: 'quirky' })
    ghExecFileAsyncMock
      .mockRejectedValueOnce(new Error('body is too long (maximum is 65536 characters)'))
      .mockResolvedValueOnce({ stdout: JSON.stringify({ number: 927, url: 'issue-url' }) })
      .mockResolvedValueOnce({ stdout: '' })

    await expect(
      createIssue(
        '/repo-root',
        'Fields issue',
        body,
        undefined,
        null,
        {
          labels: ['bug'],
          assignees: ['octo']
        },
        localGitOptions
      )
    ).resolves.toEqual({ ok: true, number: 927, url: 'issue-url' })
    const createArgs = ['api', '-X', 'POST', 'repos/stablyai/quirky/issues', '--input', '-']
    expect(ghExecFileAsyncMock.mock.calls[0][0]).toEqual(createArgs)
    expect(ghExecFileAsyncMock.mock.calls[0][1]?.stdin).toBe(
      JSON.stringify({ title: 'Fields issue', body, labels: ['bug'], assignees: ['octo'] })
    )
    expect(ghExecFileAsyncMock.mock.calls[1][0]).toEqual(createArgs)
    expect(ghExecFileAsyncMock.mock.calls[1][1]?.stdin).toBe(
      JSON.stringify({ title: 'Fields issue', body: '', labels: ['bug'], assignees: ['octo'] })
    )
    expect(ghExecFileAsyncMock.mock.calls.every((call) => call[1]?.cwd === '/repo-root')).toBe(true)
    expect(resolveIssueSourceMock).toHaveBeenCalledWith(
      '/repo-root',
      undefined,
      null,
      localGitOptions
    )
  })

  it('reports partial success when oversized-body patch fails', async () => {
    getIssueOwnerRepoMock.mockResolvedValueOnce({ owner: 'stablyai', repo: 'quirky' })
    ghExecFileAsyncMock
      .mockRejectedValueOnce(new Error('body is too long (maximum is 65536 characters)'))
      .mockResolvedValueOnce({
        stdout: JSON.stringify({
          number: 928,
          html_url: 'https://github.com/stablyai/quirky/issues/928'
        })
      })
      .mockRejectedValueOnce(new Error('HTTP 500: update failed'))

    await expect(createIssue('/repo-root', 'Partial issue', 'data:image')).resolves.toEqual({
      ok: true,
      number: 928,
      url: 'https://github.com/stablyai/quirky/issues/928',
      bodySaveWarning:
        'Issue https://github.com/stablyai/quirky/issues/928 was created, but saving its body failed: HTTP 500: update failed'
    })
  })

  it('updates issue body through the REST issue endpoint', async () => {
    getIssueOwnerRepoMock.mockResolvedValueOnce({ owner: 'stablyai', repo: 'quirky' })
    ghExecFileAsyncMock.mockResolvedValueOnce({ stdout: '' })

    await expect(updateIssue('/repo-root', 924, { body: 'Updated body' })).resolves.toEqual({
      ok: true
    })
    expect(ghExecFileAsyncMock).toHaveBeenCalledWith(
      ['api', '-X', 'PATCH', 'repos/stablyai/quirky/issues/924', '--input', '-'],
      { cwd: '/repo-root', host: 'github.com', stdin: JSON.stringify({ body: 'Updated body' }) }
    )
  })

  it.each([
    { stateReason: 'completed', sent: 'COMPLETED' },
    { stateReason: 'not_planned', sent: 'NOT_PLANNED' }
  ] as const)('sends the $stateReason close reason by mutation', async ({ stateReason, sent }) => {
    getIssueOwnerRepoMock.mockResolvedValue({ owner: 'stablyai', repo: 'quirky' })
    ghExecFileAsyncMock
      .mockResolvedValueOnce({
        stdout: JSON.stringify({ data: { repository: { issue: { id: 'I_924' } } } })
      })
      .mockResolvedValueOnce({
        stdout: JSON.stringify({ data: { closeIssue: { issue: { stateReason: sent } } } })
      })

    await expect(updateIssue('/repo-root', 924, { state: 'closed', stateReason })).resolves.toEqual(
      { ok: true }
    )

    const [lookup, close] = ghExecFileAsyncMock.mock.calls
    expect(lookup[0]).toEqual(
      expect.arrayContaining(['api', 'graphql', 'owner=stablyai', 'repo=quirky', 'number=924'])
    )
    expect(close[0]).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^query=mutation.*closeIssue\(/s),
        'issueId=I_924',
        `stateReason=${sent}`
      ])
    )
    expect(close[0].join(' ')).not.toContain('duplicate')
    expect(close[1]).toEqual({ cwd: '/repo-root', host: 'github.com' })
  })

  it('links the duplicate target when closing as duplicate', async () => {
    getIssueOwnerRepoMock.mockResolvedValue({ owner: 'stablyai', repo: 'quirky' })
    ghExecFileAsyncMock
      .mockResolvedValueOnce({
        stdout: JSON.stringify({
          data: { repository: { issue: { id: 'I_926' }, duplicate: { id: 'I_99' } } }
        })
      })
      .mockResolvedValueOnce({
        stdout: JSON.stringify({ data: { closeIssue: { issue: { duplicateOf: { id: 'I_99' } } } } })
      })

    await expect(
      updateIssue('/repo-root', 926, {
        state: 'closed',
        stateReason: 'duplicate',
        duplicateOf: 99
      })
    ).resolves.toEqual({ ok: true })

    const [lookup, close] = ghExecFileAsyncMock.mock.calls
    expect(lookup[0]).toEqual(expect.arrayContaining(['number=926', 'duplicateOf=99']))
    expect(close[0]).toEqual(
      expect.arrayContaining([
        expect.stringContaining('duplicateIssueId: $duplicateIssueId'),
        'issueId=I_926',
        'stateReason=DUPLICATE',
        'duplicateIssueId=I_99'
      ])
    )
  })

  it.each([
    {
      updates: { state: 'closed', stateReason: 'not_planned' },
      repository: { issue: { id: 'I_924' } },
      closed: { stateReason: 'COMPLETED' }
    },
    {
      updates: { state: 'closed', stateReason: 'duplicate', duplicateOf: 99 },
      repository: { issue: { id: 'I_924' }, duplicate: { id: 'I_99' } },
      closed: { duplicateOf: { id: 'I_older' } }
    }
  ] as const)(
    'fails when GitHub keeps the old reason after $updates.stateReason',
    async ({ updates, repository, closed }) => {
      getIssueOwnerRepoMock.mockResolvedValue({ owner: 'stablyai', repo: 'quirky' })
      ghExecFileAsyncMock
        .mockResolvedValueOnce({ stdout: JSON.stringify({ data: { repository } }) })
        .mockResolvedValueOnce({
          stdout: JSON.stringify({ data: { closeIssue: { issue: closed } } })
        })

      await expect(updateIssue('/repo-root', 924, updates)).resolves.toEqual({
        ok: false,
        error: 'Failed to update issue: GitHub did not apply the new close reason.'
      })
    }
  )

  it('surfaces the GraphQL error when the duplicate target does not exist', async () => {
    getIssueOwnerRepoMock.mockResolvedValue({ owner: 'stablyai', repo: 'quirky' })
    const stderr = 'gh: Could not resolve to an Issue with the number of 99.'
    ghExecFileAsyncMock.mockRejectedValueOnce(
      Object.assign(new Error(`Command failed: gh api graphql -f query=...\n${stderr}`), { stderr })
    )

    await expect(
      updateIssue('/repo-root', 926, { state: 'closed', stateReason: 'duplicate', duplicateOf: 99 })
    ).resolves.toEqual({ ok: false, error: `Failed to update issue: ${stderr}` })
    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(1)
  })

  it('reopens issues through gh issue reopen', async () => {
    getIssueOwnerRepoMock.mockResolvedValueOnce({ owner: 'stablyai', repo: 'quirky' })
    ghExecFileAsyncMock.mockResolvedValueOnce({ stdout: '' })

    await expect(updateIssue('/repo-root', 924, { state: 'open' })).resolves.toEqual({
      ok: true
    })
    expect(ghExecFileAsyncMock).toHaveBeenCalledWith(
      ['issue', 'reopen', '924', '--repo', 'stablyai/quirky'],
      { cwd: '/repo-root', host: 'github.com' }
    )
  })
})
