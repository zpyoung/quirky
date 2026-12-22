import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { githubMocks, reply, viewPR, QUIRKY_DOTCOM, promptDisabled } from './github-client-fixture'

import { getPRForBranch } from './client/lookup/get-pr-for-branch'
import { mergePR } from './client/merge/merge-pr'
import { resetGraphQLRateLimitGuardMocks } from './client-test-harness'

const { ghExecFileAsyncMock, getOwnerRepoMock, acquireMock, releaseMock } = githubMocks

describe('GitHub GraphQL rate-limit guard', () => {
  beforeEach(() => {
    resetGraphQLRateLimitGuardMocks(githubMocks)
  })

  afterEach(() => vi.restoreAllMocks())

  it('hydrates GitHub-registered stack metadata for exact linked PRs', async () => {
    getOwnerRepoMock.mockResolvedValue(QUIRKY_DOTCOM)
    ghExecFileAsyncMock
      .mockResolvedValueOnce(
        reply({
          data: {
            repository: {
              pullRequest: {
                number: 202,
                title: 'Stack API',
                state: 'OPEN',
                url: 'https://github.com/stablyai/quirky/pull/202',
                updatedAt: '2026-08-10T00:00:00Z',
                isDraft: false,
                mergeable: 'MERGEABLE',
                reviewDecision: null,
                mergeStateStatus: 'CLEAN',
                autoMergeRequest: null,
                baseRefName: 'stack/models',
                headRefName: 'stack/api',
                baseRefOid: 'b'.repeat(40),
                headRefOid: 'a'.repeat(40),
                headRepositoryOwner: { login: 'stablyai' },
                headRepository: { name: 'quirky' },
                commits: { nodes: [{ commit: { oid: 'a'.repeat(40), statusCheckRollup: null } }] },
                stack: { number: 51, size: 2, baseRefName: 'main' },
                stackEntry: { position: 2 }
              }
            }
          }
        })
      )
      .mockResolvedValueOnce(
        reply({
          data: {
            repository: {
              autoMergeAllowed: true,
              mergeQueue: null,
              ref: { rules: { nodes: [{ type: 'MERGE_QUEUE' }] } }
            }
          }
        })
      )
      .mockResolvedValueOnce(
        reply({
          data: {
            repository: {
              pullRequest: {
                stack: {
                  number: 51,
                  size: 2,
                  baseRefName: 'main',
                  entries: {
                    nodes: [
                      {
                        position: 1,
                        pullRequest: {
                          number: 201,
                          title: 'Stack models',
                          url: 'https://github.com/stablyai/quirky/pull/201',
                          state: 'OPEN',
                          isDraft: false,
                          mergeable: 'MERGEABLE',
                          statusCheckRollup: { state: 'SUCCESS' }
                        }
                      },
                      {
                        position: 2,
                        pullRequest: {
                          number: 202,
                          title: 'Stack API',
                          url: 'https://github.com/stablyai/quirky/pull/202',
                          state: 'OPEN',
                          isDraft: false,
                          mergeable: 'MERGEABLE',
                          statusCheckRollup: { state: 'SUCCESS' }
                        }
                      }
                    ]
                  }
                }
              }
            }
          }
        })
      )

    const pr = await getPRForBranch('/repo-root', 'stack/api', 202)

    expect(pr?.stack).toMatchObject({
      number: 51,
      position: 2,
      size: 2,
      baseRefName: 'main',
      entries: [
        { number: 201, position: 1 },
        { number: 202, position: 2 }
      ]
    })
    expect(pr?.mergeQueueRequired).toBe(true)
    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(3)
    expect(ghExecFileAsyncMock.mock.calls[0][0]).toContain('number=202')
    expect(ghExecFileAsyncMock.mock.calls[1][0]).toContain('branch=main')
  })

  const validStackHeadSha = 'a'.repeat(40)
  const validStackBaseSha = 'b'.repeat(40)
  const validSha256HeadSha = 'c'.repeat(64)

  it.each([
    {
      objectFormat: 'SHA-1 with a base SHA',
      headSha: validStackHeadSha,
      baseSha: validStackBaseSha
    },
    {
      objectFormat: 'SHA-256 without a base SHA',
      headSha: validSha256HeadSha,
      baseSha: undefined
    }
  ])('uses async merge only for GitHub-registered stacks using $objectFormat', async (scenario) => {
    ghExecFileAsyncMock
      .mockResolvedValueOnce(
        reply({
          number: 202,
          title: 'Stack API',
          state: 'open',
          head: { ref: 'stack/api', sha: scenario.headSha },
          base: { ref: 'stack/models', sha: 'models-sha' },
          stack: {
            number: 51,
            position: 2,
            size: 2,
            base: { ref: 'main', ...(scenario.baseSha ? { sha: scenario.baseSha } : {}) }
          }
        })
      )
      .mockResolvedValueOnce(reply({ data: { repository: { mergeQueue: { id: 'MQ_kw' } } } }))
      .mockResolvedValueOnce(reply({ status: 'enqueued', details: { message: 'Queued' } }))

    await expect(mergePR('/repo-root', 202, 'squash', undefined, QUIRKY_DOTCOM)).resolves.toEqual({
      ok: true
    })

    const mergeCall = ghExecFileAsyncMock.mock.calls.find(([args]) =>
      args.includes('repos/stablyai/quirky/pulls/202/merge-async')
    )
    expect(mergeCall?.[0]).toEqual(
      expect.arrayContaining([
        'PUT',
        'repos/stablyai/quirky/pulls/202/merge-async',
        'merge_action=merge_queue',
        `sha=${scenario.headSha}`
      ])
    )
    expect(mergeCall?.[0]).not.toContain('merge_method=squash')
    expect(acquireMock).toHaveBeenCalledTimes(2)
    expect(releaseMock).toHaveBeenCalledTimes(2)
    expect(
      ghExecFileAsyncMock.mock.calls.some(([args]) => args[0] === 'pr' && args[1] === 'merge')
    ).toBe(false)
  })

  it('never falls back to legacy merge after an async stack merge transport failure', async () => {
    ghExecFileAsyncMock
      .mockResolvedValueOnce(
        reply({
          number: 202,
          state: 'open',
          head: { ref: 'stack/api', sha: validStackHeadSha },
          base: { ref: 'stack/models', sha: 'models-sha' },
          stack: { number: 51, position: 2, size: 2, base: { ref: 'main', sha: validStackBaseSha } }
        })
      )
      .mockResolvedValueOnce(reply({ data: { repository: { mergeQueue: null } } }))
      .mockRejectedValueOnce(new Error('socket closed after request submission'))

    await expect(mergePR('/repo-root', 202, 'squash', undefined, QUIRKY_DOTCOM)).resolves.toEqual({
      ok: false,
      error: 'socket closed after request submission'
    })
    expect(
      ghExecFileAsyncMock.mock.calls.some(([args]) => args[0] === 'pr' && args[1] === 'merge')
    ).toBe(false)
  })

  const probe = (stack: unknown, head: unknown = { sha: validStackHeadSha }) =>
    reply({ number: 202, head, stack })
  const stack = (overrides: Record<string, unknown> = {}) => ({
    number: 51,
    position: 2,
    size: 2,
    base: { ref: 'main', sha: validStackBaseSha },
    ...overrides
  })
  const row = (
    failure: string,
    probeResponse: unknown,
    expectedDiagnostic = 'malformed stack'
  ) => ({
    failure,
    probeResponse,
    expectedDiagnostic,
    repoPath: '/repo-root',
    connectionId: undefined as string | undefined,
    expectedOptions: { cwd: '/repo-root', host: 'github.com' } as { cwd?: string; host: string }
  })

  it.each([
    row(
      'local transport failure',
      new Error('stack metadata unavailable'),
      'stack metadata unavailable'
    ),
    {
      ...row(
        'GitHub Enterprise transport failure',
        new Error('enterprise stack metadata unavailable'),
        'enterprise stack metadata unavailable'
      ),
      expectedOptions: { cwd: '/repo-root', host: 'github.enterprise.test' }
    },
    {
      ...row('unparsable probe response over SSH', { stdout: '' }, 'invalid JSON response'),
      repoPath: '/remote/repo-root',
      connectionId: 'ssh-1',
      expectedOptions: { host: 'github.com' }
    },
    row('valid JSON with a non-object payload', { stdout: 'null' }, 'invalid response shape'),
    row('valid JSON with an array payload', { stdout: '[]' }, 'invalid response shape'),
    row('present primitive stack metadata', probe(true)),
    row('malformed stack response', probe(stack({ size: '2' }))),
    row('incoherent stack position', probe(stack({ position: 3 }))),
    row('non-positive stack number', probe(stack({ number: 0, position: 1 }))),
    row('fractional stack size', probe(stack({ position: 1, size: 1.5 }))),
    row('unsafe stack number', probe(stack({ number: Number.MAX_SAFE_INTEGER + 1, position: 1 }))),
    row('blank stack base ref', probe(stack({ base: { ref: '  ', sha: validStackBaseSha } }))),
    row('invalid stack base SHA', probe(stack({ base: { ref: 'main', sha: 123 } }))),
    row(
      'invalid string stack base SHA',
      probe(stack({ base: { ref: 'main', sha: 'not-a-git-object-id' } }))
    ),
    row(
      'registered stack response without a head SHA',
      probe(stack(), { ref: 'stack/api' }),
      'missing head SHA'
    ),
    row(
      'registered stack response with an invalid head SHA',
      probe(stack(), { ref: 'stack/api', sha: {} }),
      'missing head SHA'
    ),
    row(
      'registered stack response with an invalid string head SHA',
      probe(stack(), { ref: 'stack/api', sha: 'not-a-git-object-id' }),
      'missing head SHA'
    )
  ])('fails closed on $failure', async (scenario) => {
    const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    if (scenario.probeResponse instanceof Error) {
      ghExecFileAsyncMock.mockRejectedValueOnce(scenario.probeResponse)
    } else {
      ghExecFileAsyncMock.mockResolvedValueOnce(scenario.probeResponse)
    }
    // Why: disabling the guard must expose the legacy merge fallthrough, not fail on an unstubbed call.
    ghExecFileAsyncMock
      .mockResolvedValueOnce(
        reply(
          viewPR(202, {
            title: 'Stack API',
            url: 'https://github.com/stablyai/quirky/pull/202',
            baseRefName: 'stack/models',
            headRefName: 'stack/api',
            headRefOid: 'api-sha'
          })
        )
      )
      .mockResolvedValueOnce({ stdout: '', stderr: '' })

    const result = await mergePR(scenario.repoPath, 202, 'squash', scenario.connectionId, {
      owner: 'stablyai',
      repo: 'quirky',
      host: scenario.expectedOptions.host
    })

    expect.soft(result).toEqual({
      ok: false,
      error: 'Could not verify GitHub pull request stack metadata. Refresh and try again.'
    })
    expect
      .soft(ghExecFileAsyncMock.mock.calls.map(([args]) => args))
      .toEqual([['api', 'repos/stablyai/quirky/pulls/202', '--include']])
    expect.soft(ghExecFileAsyncMock.mock.calls[0]?.[1]).toEqual(scenario.expectedOptions)
    expect
      .soft(
        ghExecFileAsyncMock.mock.calls.some(([args]) =>
          args.includes('repos/stablyai/quirky/pulls/202/merge-async')
        )
      )
      .toBe(false)
    expect
      .soft(
        ghExecFileAsyncMock.mock.calls.some(([args]) => args[0] === 'pr' && args[1] === 'merge')
      )
      .toBe(false)
    expect.soft(acquireMock).toHaveBeenCalledTimes(1)
    expect.soft(releaseMock).toHaveBeenCalledTimes(1)
    expect
      .soft(consoleWarnSpy)
      .toHaveBeenCalledWith(
        'mergePR stack metadata probe failed for stablyai/quirky#202:',
        scenario.expectedDiagnostic
      )
    expect.soft(consoleWarnSpy).toHaveBeenCalledTimes(1)
  })

  it.each([
    { stackVariant: 'omits stack', stackField: {} },
    { stackVariant: 'sets stack to null', stackField: { stack: null } }
  ])('keeps legacy merge when an ordinary GitHub response $stackVariant', async (scenario) => {
    ghExecFileAsyncMock
      .mockResolvedValueOnce(
        reply({
          number: 13866,
          title: 'Fail closed on unavailable stack metadata',
          state: 'open',
          head: { ref: 'sta-3924-stack-merge-fail-closed', sha: validStackHeadSha },
          base: { ref: 'main', sha: validStackBaseSha },
          ...scenario.stackField
        })
      )
      .mockResolvedValueOnce(
        reply(
          viewPR(13866, {
            title: 'Fail closed on unavailable stack metadata',
            url: 'https://github.com/stablyai/quirky/pull/13866',
            baseRefOid: validStackBaseSha,
            headRefName: 'sta-3924-stack-merge-fail-closed',
            headRefOid: validStackHeadSha
          })
        )
      )
      .mockResolvedValueOnce({ stdout: '', stderr: '' })

    await expect(mergePR('/repo-root', 13866, 'squash', undefined, QUIRKY_DOTCOM)).resolves.toEqual(
      { ok: true }
    )

    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      3,
      ['pr', 'merge', '13866', '--squash', '--repo', 'stablyai/quirky'],
      promptDisabled()
    )
    expect(acquireMock).toHaveBeenCalledTimes(1)
    expect(releaseMock).toHaveBeenCalledTimes(1)
  })

  it('keeps legacy merge for unregistered dependent PR chains', async () => {
    ghExecFileAsyncMock
      .mockResolvedValueOnce(
        reply({
          number: 202,
          title: 'Dependent API',
          state: 'open',
          head: { ref: 'feature/api', sha: 'api-sha' },
          base: { ref: 'feature/models', sha: 'models-sha' },
          stack: null
        })
      )
      .mockResolvedValueOnce(
        reply(
          viewPR(202, {
            title: 'Dependent API',
            url: 'https://github.com/stablyai/quirky/pull/202',
            baseRefName: 'feature/models',
            headRefOid: 'api-sha'
          })
        )
      )
      .mockResolvedValueOnce({ stdout: '', stderr: '' })

    await expect(mergePR('/repo-root', 202, 'squash', undefined, QUIRKY_DOTCOM)).resolves.toEqual({
      ok: true
    })

    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      3,
      ['pr', 'merge', '202', '--squash', '--repo', 'stablyai/quirky'],
      promptDisabled()
    )
  })
})
